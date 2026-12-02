// MyGo Music 的百度网盘插件：把网盘里的音频当作曲目，扫码登录后按目录浏览。
//
// 只读：列目录、取直链、播放。不上传、不删除、不分享、不改动网盘里的任何文件。
// 登录走百度 Passport 的扫码通道，二维码内容由 host.signInPrompt 显示；换到的
// BDUSS/STOKEN 只保存在本机插件存储里，不会发给任何第三方。

const API = "https://pan.baidu.com";
const PASSPORT = "https://passport.baidu.com";
// 11 套葫芦配色，作为没有封面的专辑的图床。每张专辑随机选一套并记住，
// 同一张专辑的曲目始终显示同一张封面。
const COVERS = [
  "https://aka.doubaocdn.com/s/4oFpfdeuDe", // 电光玫红
  "https://aka.doubaocdn.com/s/gvP5uwe1KX", // 番茄红靛蓝
  "https://aka.doubaocdn.com/s/32t683VFOv", // 酒红米白
  "https://aka.doubaocdn.com/s/mpIDZsziXl", // 克莱因蓝柑橘黄
  "https://aka.doubaocdn.com/s/hVWR2dxemV", // 墨绿黄铜
  "https://aka.doubaocdn.com/s/l4ncOOVWhT", // 暖褐复古
  "https://aka.doubaocdn.com/s/p7U1ptKu5O", // 深紫霓虹
  "https://aka.doubaocdn.com/s/nUFf9UMczH", // 鼠尾草绿
  "https://aka.doubaocdn.com/s/VEkqYVLkuE", // 午夜青橙
  "https://aka.doubaocdn.com/s/n8eW62SfsG", // 雾蓝岩灰
  "https://aka.doubaocdn.com/s/duYcDiIL9k", // 燕麦米杏
];

function coverFor(albumID) {
  const map = read("covers", {});
  const key = String(albumID || "");
  let idx = Number(map[key]);
  if (!Number.isInteger(idx) || idx < 0 || idx >= COVERS.length) {
    idx = Math.floor(Math.random() * COVERS.length);
    map[key] = idx;
    write("covers", map);
  }
  return COVERS[idx];
}
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 100;
const AUDIO_TYPES = {
  mp3: "mp3",
  flac: "flac",
  ogg: "ogg",
  oga: "ogg",
  opus: "ogg",
  wav: "wav",
  m4a: "m4a",
  m4b: "m4a",
  aac: "aac",
};

const t = (key) => {
  try {
    const s = host.t(key);
    return s && s !== key ? s : key;
  } catch {
    return key;
  }
};

function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const read = (key, fallback) => {
  const v = host.storage.get(key);
  return v === undefined || v === null ? fallback : v;
};
const write = (key, value) => host.storage.set(key, value);

function jsonFrom(text) {
  if (!text) return null;
  let s = String(text).trim();
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  s = s.slice(a, b + 1);
  // Passport 的部分响应用单引号包键，个别响应还带尾逗号。
  s = s
    .replace(/'([^']+)'(\s*:)/g, '"$1"$2')
    .replace(/:\s*'([^']*)'/g, ':"$1"')
    .replace(/,\s*([}\]])/g, "$1");
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function strField(text, name) {
  const patterns = [
    new RegExp('"' + name + '"\\s*:\\s*"([^"]*)"'),
    new RegExp("'" + name + "'\\s*:\\s*'([^']*)'"),
  ];
  for (const re of patterns) {
    const m = String(text).match(re);
    if (m) return m[1];
  }
  return "";
}

function baseHeaders(cookie) {
  const h = {
    "User-Agent": UA,
    Referer: "https://pan.baidu.com/",
    Accept: "application/json, text/plain, */*",
  };
  if (cookie) h.Cookie = cookie;
  return h;
}

function session() {
  const s = read("session", null);
  return s && s.cookie ? s : null;
}

function saveSession(s) {
  write("session", s);
}

function clearSession() {
  host.storage.remove("session");
  audioCache = null;
  durationCache = null;
}

function clearDriveData() {
  host.storage.remove("seen");
  host.storage.remove("recent");
  host.storage.remove("liked");
  host.storage.remove("durations");
  host.storage.remove("covers");
  audioCache = null;
  durationCache = null;
}

function rememberAccount(id) {
  const previous = String(read("accountID", "") || "");
  if (previous && id && previous !== String(id)) clearDriveData();
  if (id) write("accountID", String(id));
}

function normPath(p) {
  let s = String(p || "/").replace(/\\/g, "/");
  if (!s.startsWith("/")) s = "/" + s;
  s = s.replace(/\/+/g, "/");
  if (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  return s;
}

function fsidJson(id) {
  const n = Number(id);
  return JSON.stringify([Number.isSafeInteger(n) ? n : String(id)]);
}

function baseName(p) {
  const s = String(p || "");
  const i = s.lastIndexOf("/");
  return i < 0 ? s : s.slice(i + 1);
}

function folderLabel(p) {
  if (normPath(p) === "/") return t("My files");
  return baseName(p) || t("My files");
}

function parentOf(p) {
  const s = normPath(p);
  const i = s.lastIndexOf("/");
  return i <= 0 ? "/" : s.slice(0, i);
}

function categoryLabel(id) {
  const names = {
    1: "Videos",
    2: "Audio files",
    3: "Images",
    4: "Documents",
    6: "Others",
    7: "Torrents",
  };
  return t(names[id] || "Others");
}

function fileLink(item, cat) {
  const path = String(item.path || "/");
  const label = categoryLabel(Number(cat) || Number(item.category) || 0);
  const size = fmtSize(item.size);
  return {
    title: String(item.server_filename || baseName(path)),
    subtitle: [label, size, t("Open containing folder")].filter(Boolean).join(" · "),
    page: folderPageOf(Number(item.isdir) ? path : parentOf(path), 1),
  };
}

function audioType(filename) {
  const m = String(filename || "").match(/\.([a-z0-9]+)$/i);
  if (!m) return "";
  return AUDIO_TYPES[m[1].toLowerCase()] || "";
}

function isAudio(item) {
  return !Number(item.isdir) && !!audioType(item.server_filename || item.path);
}

function fmtSize(n) {
  const x = Number(n) || 0;
  if (x <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = x;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return (i === 0 ? String(v) : v.toFixed(v >= 10 ? 1 : 2)) + " " + units[i];
}

async function apiGet(path, params, cookie) {
  const qs = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null)
    .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(String(params[k])))
    .join("&");
  const res = await fetch(API + path + (qs ? "?" + qs : ""), {
    headers: baseHeaders(cookie),
  });
  const text = await res.text();
  const body = jsonFrom(text);
  if (!body) throw fail("unavailable", t("The drive returned something unreadable"));
  const errno = Number(body.errno);
  if (errno === -6) {
    clearSession();
    throw fail("signIn", t("Sign in again to Baidu Netdisk"));
  }
  if (errno !== 0) {
    throw fail("unavailable", body.errmsg || body.show_msg || t("The drive refused the request"));
  }
  return body;
}

function templateObject(result) {
  if (!result) return {};
  if (Array.isArray(result)) {
    const out = {};
    for (const part of result) if (part && typeof part === "object") Object.assign(out, part);
    return out;
  }
  return typeof result === "object" ? result : {};
}

async function tokenInfo(cookie) {
  const body = await apiGet(
    "/api/gettemplatevariable",
    {
      clienttype: 0,
      app_id: 250528,
      web: 1,
      fields: JSON.stringify(["bdstoken", "username", "uk"]),
    },
    cookie,
  );
  const r = templateObject(body.result);
  return {
    token: String(r.bdstoken || ""),
    name: String(r.username || ""),
    uk: String(r.uk || ""),
  };
}

async function ensureSession() {
  const s = session();
  if (!s) throw fail("signIn", t("Sign in to Baidu Netdisk first"));
  if (!s.bdstoken) {
    const info = await tokenInfo(s.cookie);
    if (!info.token) throw fail("signIn", t("The sign-in did not finish"));
    s.bdstoken = info.token;
    saveSession(s);
  }
  return s;
}

async function apiData(path, params) {
  const s = await ensureSession();
  return apiGet(
    path,
    Object.assign(
      {
        clienttype: 0,
        app_id: 250528,
        web: 1,
        channel: "chunlei",
        bdstoken: s.bdstoken,
      },
      params,
    ),
    s.cookie,
  );
}

async function listDir(dir, page) {
  const body = await apiData("/api/list", {
    dir: normPath(dir),
    order: "time",
    desc: 1,
    showempty: 0,
    page: page || 1,
    num: PAGE_SIZE,
  });
  const items = Array.isArray(body.list) ? body.list : [];
  return {
    items,
    hasMore: Number(body.has_more) === 1 || items.length >= PAGE_SIZE,
  };
}

function trackOf(item, parent) {
  const type = audioType(item.server_filename || item.path);
  if (!type) return null;
  const filename = String(item.server_filename || baseName(item.path));
  const name = filename.replace(/\.([a-z0-9]+)$/i, "") || filename;
  const rawDuration = Number(item.media_duration || 0);
  const cachedDuration = Number(durationOf(item.fs_id) || 0);
  const duration =
    rawDuration > 0
      ? rawDuration < 100000
        ? Math.round(rawDuration * 1000)
        : rawDuration
      : cachedDuration;
  const albumID = "pan:" + normPath(parent);
  const cover = coverFor(albumID);
  return {
    id: String(item.fs_id),
    name,
    artists: [{ id: "baidupan", name: t("Baidu Netdisk"), imageUrl: cover }],
    album: { id: albumID, name: folderLabel(parent), imageUrl: cover },
    duration,
    description: String(item.path || ""),
  };
}

// 网盘的列表接口不带时长，直链响应也不带。这里用直链的 Range 读音频文件头
// （必要时再读尾部），解析容器里的总时长；结果按 fs_id 缓存在本机。
let durationCache = null;

function durationOf(id) {
  if (!durationCache) {
    durationCache = read("durations", {});
    if (!durationCache || typeof durationCache !== "object") durationCache = {};
  }
  return Number(durationCache[String(id)] || 0);
}

function saveDuration(id, ms) {
  if (!(ms > 0)) return;
  if (!durationCache) durationOf("");
  durationCache[String(id)] = Math.round(ms);
  const keys = Object.keys(durationCache);
  if (keys.length > 4000) {
    const keep = {};
    for (const k of keys.slice(-3000)) keep[k] = durationCache[k];
    durationCache = keep;
  }
  write("durations", durationCache);
}

function u16be(b, o) {
  return (b[o] << 8) | b[o + 1];
}
function u32be(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function u64be(b, o) {
  return (BigInt(u32be(b, o)) << 32n) | BigInt(u32be(b, o + 4));
}
function u64le(b, o) {
  return (BigInt(u32be(b, o + 4)) << 32n) | BigInt(u32be(b, o));
}
function asciiAt(b, o, s) {
  if (o < 0 || o + s.length > b.length) return false;
  for (let i = 0; i < s.length; i += 1) if (b[o + i] !== s.charCodeAt(i)) return false;
  return true;
}
function findAscii(b, s, from) {
  const start = Math.max(0, from || 0);
  for (let i = start; i + s.length <= b.length; i += 1) {
    if (asciiAt(b, i, s)) return i;
  }
  return -1;
}

const MP3_BITRATES = {
  "3-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "3-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "3-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  "2-3": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12000, 8000],
};

function id3Offset(b) {
  if (b.length >= 10 && asciiAt(b, 0, "ID3")) {
    const size =
      ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
    return 10 + size;
  }
  return 0;
}

function mp3Duration(b, size) {
  let off = id3Offset(b);
  let frame = -1;
  for (let i = off; i + 4 < b.length && i < off + 65536; i += 1) {
    if (b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0) {
      const layer = (b[i + 1] >> 1) & 3;
      const brIdx = (b[i + 2] >> 4) & 15;
      const srIdx = (b[i + 2] >> 2) & 3;
      if (layer !== 0 && brIdx !== 0 && brIdx !== 15 && srIdx !== 3) {
        frame = i;
        break;
      }
    }
  }
  if (frame < 0) return 0;
  const version = (b[frame + 1] >> 3) & 3;
  const layer = (b[frame + 1] >> 1) & 3;
  const brIdx = (b[frame + 2] >> 4) & 15;
  const srIdx = (b[frame + 2] >> 2) & 3;
  const pad = (b[frame + 2] >> 1) & 1;
  const mono = (b[frame + 3] >> 6) === 3;
  const rate = MP3_RATES[version] && MP3_RATES[version][srIdx];
  if (!rate) return 0;
  const table = MP3_BITRATES[version === 3 ? "3-" + layer : "2-" + layer];
  const kbps = table && table[brIdx];
  if (!kbps) return 0;

  const side = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const xing = findAscii(b, "Xing", frame + 4 + side) >= 0 ? "Xing" : "Info";
  const at = findAscii(b, xing, frame + 4 + side);
  if (at >= 0 && at + 12 <= b.length) {
    const flags = u32be(b, at + 4);
    if (flags & 1) {
      const frames = u32be(b, at + 8);
      const samples = version === 3 ? 1152 : 576;
      if (frames > 0) return (frames * samples) / rate; // 秒
    }
  }
  const bytes = Number(size || 0) > 0 ? Number(size) - id3Offset(b) : 0;
  if (bytes > 0) return (bytes * 8) / (kbps * 1000); // 秒
  return 0;
}

function mp4Duration(b) {
  for (let i = 0; i + 32 < b.length; i += 1) {
    if (!asciiAt(b, i, "mvhd")) continue;
    const v = b[i + 4];
    let timescale;
    let units;
    if (v === 0) {
      timescale = u32be(b, i + 16);
      units = u32be(b, i + 20);
    } else if (v === 1) {
      timescale = u32be(b, i + 20);
      units = Number(u64be(b, i + 24));
    } else {
      continue;
    }
    if (timescale > 0 && units > 0 && units / timescale < 86400) {
      return units / timescale; // 秒
    }
  }
  return 0;
}

function flacDuration(b) {
  if (!asciiAt(b, 0, "fLaC") || b.length < 42) return 0;
  let pos = 4;
  while (pos + 4 <= b.length) {
    const type = b[pos] & 0x7f;
    const len = ((b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3]) >>> 0;
    if (type === 0 && len >= 34 && pos + 4 + 18 <= b.length) {
      const data = pos + 4;
      const hi = u32be(b, data + 10);
      const sampleRate = hi >>> 12;
      const total = (BigInt(hi & 0xf) << 32n) | BigInt(u32be(b, data + 14));
      if (sampleRate > 0 && total > 0n) return Number(total) / sampleRate; // 秒
      return 0;
    }
    if (b[pos] & 0x80) break;
    pos += 4 + len;
  }
  return 0;
}

function wavDuration(b) {
  const fmt = findAscii(b, "fmt ", 0);
  if (fmt < 0 || fmt + 24 > b.length) return 0;
  const rate = u32be(b, fmt + 16);
  if (!rate) return 0;
  const data = findAscii(b, "data", fmt + 24);
  if (data < 0 || data + 8 > b.length) return 0;
  const bytes = u32be(b, data + 4);
  if (!bytes) return 0;
  return (bytes * 8) / rate;
}

function oggDuration(head, tail) {
  const rate = findAscii(head, "OpusHead", 0) >= 0 ? 48000 : 0;
  let vorbisRate = rate;
  if (!vorbisRate) {
    const v = findAscii(head, "vorbis", 0);
    if (v >= 0) vorbisRate = u32be(head, v + 11);
  }
  if (!vorbisRate) vorbisRate = 44100;
  let at = -1;
  for (let i = tail.length - 4; i >= 0; i -= 1) if (asciiAt(tail, i, "OggS")) { at = i; break; }
  if (at < 0 || at + 14 > tail.length) return 0;
  const granule = u64le(tail, at + 6);
  if (granule <= 0n) return 0;
  return Number(granule) / vorbisRate; // 秒
}

function parseDuration(b, type, size, head, tail) {
  let sec = 0;
  if (type === "mp3") sec = mp3Duration(b, size);
  else if (type === "m4a") sec = mp4Duration(b) || (tail ? mp4Duration(tail) : 0);
  else if (type === "flac") sec = flacDuration(b);
  else if (type === "wav") sec = wavDuration(b);
  else if (type === "ogg") sec = oggDuration(head || b, tail || b);
  if (sec > 1 && sec < 86400) return Math.round(sec * 1000);
  return 0;
}

async function rangeBytes(url, cookie, start, end) {
  const headers = {
    "User-Agent": "pan.baidu.com",
    Referer: "https://pan.baidu.com/",
    Cookie: cookie,
    Range: "bytes=" + Math.max(0, start) + "-" + Math.max(0, end),
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const opts = { headers };
      if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) {
        opts.signal = AbortSignal.timeout(10000);
      }
      const res = await fetch(url, opts);
      if (res.status !== 206 && res.status !== 200) continue;
      const ab = await res.arrayBuffer();
      return new Uint8Array(ab);
    } catch {
      // 冷缓存或网络抖动时再试一次。
    }
  }
  return null;
}

async function fileDuration(url, cookie, type, size) {
  const total = Number(size || 0);
  if (type === "mp3") {
    const head = await rangeBytes(url, cookie, 0, 8191);
    if (!head || !head.length) return 0;
    const tag = id3Offset(head);
    let ms = parseDuration(head, type, total, head, null);
    if (ms > 0) return ms;
    if (tag > 0 && (!total || tag < total)) {
      const audio = await rangeBytes(
        url,
        cookie,
        tag,
        total > 0 ? Math.min(total - 1, tag + 8191) : tag + 16383,
      );
      if (audio && audio.length) {
        ms = parseDuration(audio, type, total > 0 ? total - tag : 0, audio, null);
        if (ms > 0) return ms;
      }
    }
    return 0;
  }
  const headEnd = total > 0 ? Math.min(total - 1, 65535) : 131071;
  const head = await rangeBytes(url, cookie, 0, headEnd);
  if (!head || !head.length) return 0;
  let ms = parseDuration(head, type, total, head, null);
  if (ms > 0) return ms;
  if (type === "m4a" || type === "ogg") {
    let end = 65535;
    if (total > 0) end = total - 1;
    const start = total > 0 ? Math.max(0, total - 131072) : Math.max(0, end - 131071);
    const tail = await rangeBytes(url, cookie, start, end);
    if (tail && tail.length) ms = parseDuration(head, type, total, head, tail);
  }
  return ms > 0 ? ms : 0;
}

function fsidsJson(ids) {
  const out = [];
  for (const id of ids) {
    const n = Number(id);
    out.push(Number.isSafeInteger(n) ? n : String(id));
  }
  return JSON.stringify(out);
}

async function dlinksFor(ids) {
  if (!ids.length) return {};
  const sig = await downloadSign();
  const body = await apiData("/api/download", {
    fidlist: fsidsJson(ids),
    type: "dlink",
    vip: 0,
    sign: sig.sign,
    timestamp: sig.timestamp,
  });
  const list = Array.isArray(body.dlink) ? body.dlink : [];
  const map = {};
  for (const x of list) {
    if (x && x.fs_id && x.dlink) {
      const url = String(x.dlink).startsWith("//") ? "https:" + x.dlink : String(x.dlink);
      map[String(x.fs_id)] = url;
    }
  }
  return map;
}

async function attachDurations(tracks, items) {
  if (!tracks.length) return tracks;
  const byid = {};
  for (const item of items) if (item && item.fs_id !== undefined) byid[String(item.fs_id)] = item;
  const todo = [];
  for (const tr of tracks) {
    if (tr.duration > 0) continue;
    const item = byid[tr.id];
    if (!item || !item.path) continue;
    todo.push({ tr, item });
  }
  if (!todo.length) return tracks;

  const paths = todo.map((x) => String(x.item.path));
  const meta = {};
  for (let i = 0; i < paths.length; i += 30) {
    const chunk = paths.slice(i, i + 30);
    try {
      // 按路径批量取元信息；这个接口会带 duration（秒），比逐个读音频头快得多。
      const body = await apiData("/api/filemetas", {
        target: JSON.stringify(chunk),
        dlink: 0,
        needmedia: 1,
      });
      const list = Array.isArray(body.info) ? body.info : [];
      for (const x of list) {
        if (!x || !x.fs_id) continue;
        const raw = Number(x.duration || x.media_duration || 0);
        if (raw > 0) {
          meta[String(x.fs_id)] = raw > 100000 ? raw : Math.round(raw * 1000);
        }
      }
    } catch (e) {
      if (e && e.code === "signIn") throw e;
      // 取不到时长不影响浏览和播放。
    }
  }
  for (const job of todo) {
    const ms = meta[String(job.item.fs_id)] || 0;
    if (ms > 0) {
      job.tr.duration = ms;
      saveDuration(job.tr.id, ms);
    }
  }
  return tracks;
}

function remember(tracks) {
  if (!tracks || !tracks.length) return;
  const old = read("seen", []);
  const map = new Map();
  for (const x of old) if (x && x.id) map.set(String(x.id), x);
  for (const x of tracks) if (x && x.id) map.set(String(x.id), x);
  const all = [...map.values()].slice(-300);
  write("seen", all);
}

function findSeen(id) {
  return read("seen", []).find((x) => x && String(x.id) === String(id)) || null;
}

function recentTracks() {
  const list = read("recent", []);
  return Array.isArray(list) ? list : [];
}

function saveRecent(list) {
  write("recent", list.slice(0, 50));
}

function folderPageOf(dir, page) {
  const p = normPath(dir);
  const map = read("dirs", {});
  let id = Object.keys(map).find((k) => map[k] === p);
  if (!id) {
    id = String(read("nextDirID", 1));
    write("nextDirID", Number(id) + 1);
    map[id] = p;
    write("dirs", map);
  }
  return "dir/" + id + "/" + (page || 1);
}

function pageOf(folder, item) {
  return {
    title: baseName(item.path) || item.server_filename,
    subtitle: t("Folder"),
    page: folderPageOf(String(item.path || folder), 1),
  };
}

function linkOf(label, subtitle, page) {
  return { title: label, subtitle, page };
}

function categoryPageOf(cat, page) {
  return "category/" + Number(cat) + "/" + (page || 1);
}

async function categoryPage(cat, pageNo) {
  const body = await apiData("/api/categorylist", {
    category: Number(cat),
    start: (pageNo - 1) * PAGE_SIZE,
    limit: PAGE_SIZE,
  });
  const raw = Array.isArray(body.info)
    ? body.info
    : Array.isArray(body.list)
      ? body.list
      : [];
  const items = raw.slice(0, 300);
  const tracks = [];
  const files = [];
  for (const item of items) {
    if (Number(item.isdir)) {
      files.push(pageOf(String(item.path || "/"), item));
      continue;
    }
    if (isAudio(item)) {
      const tr = trackOf(item, parentOf(item.path));
      if (tr) tracks.push(tr);
      continue;
    }
    files.push(fileLink(item, cat));
  }
  await attachDurations(tracks, items);
  remember(tracks);

  const more =
    Number(body.has_more) === 1
      ? linkOf(t("Next page"), t("More files"), categoryPageOf(cat, pageNo + 1))
      : null;
  const sections = [];
  if (tracks.length) {
    sections.push({
      title: t("Audio"),
      tracks,
      links: !files.length && more ? [more] : undefined,
    });
  }
  if (files.length) {
    sections.push({
      title: t("Files"),
      links: more ? files.concat([more]) : files,
    });
  }
  if (!tracks.length && !files.length) {
    sections.push({
      title: categoryLabel(cat),
      empty: more ? t("More files on the next page") : t("Nothing here"),
      links: more ? [more] : undefined,
    });
  }
  return {
    title: categoryLabel(cat),
    subtitle: t("Files in this category"),
    sections,
  };
}

async function folderPage(dir, pageNo) {
  const got = await listDir(dir, pageNo);
  const folders = got.items.filter((x) => Number(x.isdir));
  const audio = got.items.filter(isAudio);
  const tracks = audio.map((x) => trackOf(x, dir)).filter(Boolean);
  await attachDurations(tracks, audio);
  remember(tracks);

  const sections = [];
  if (folders.length) {
    sections.push({
      title: t("Folders"),
      links: folders.map((x) => pageOf(dir, x)),
    });
  }
  const more = got.hasMore
    ? linkOf(t("Next page"), t("More files"), folderPageOf(dir, pageNo + 1))
    : null;
  sections.push({
    title: t("Audio"),
    tracks,
    links: more ? [more] : undefined,
    empty: t("No audio files in this folder"),
  });
  if (!folders.length && !tracks.length && !more) {
    return {
      title: folderLabel(dir),
      subtitle: normPath(dir),
      sections: [{ title: t("This folder is empty"), empty: t("Nothing here") }],
    };
  }
  return {
    title: folderLabel(dir),
    subtitle: normPath(dir),
    sections,
  };
}

function nameCompare(a, b) {
  const an = String(a.name || "");
  const bn = String(b.name || "");
  try {
    const n = an.localeCompare(bn, "zh-CN", { numeric: true, sensitivity: "base" });
    if (n !== 0) return n;
  } catch {
    // Older runtimes may not know Intl options.
  }
  if (an < bn) return -1;
  if (an > bn) return 1;
  return String(a.id).localeCompare(String(b.id));
}

function sortedTracks(tracks, order) {
  const copy = tracks.slice();
  copy.sort(nameCompare);
  if (order === "desc") copy.reverse();
  return copy;
}

let audioCache = null;

async function audioLibrary() {
  if (audioCache && Date.now() - audioCache.at < 5 * 60 * 1000) return audioCache.tracks;
  const root = await listDir("/", 1);
  const allItems = root.items.slice();
  const tracks = root.items
    .filter(isAudio)
    .map((x) => trackOf(x, "/"))
    .filter(Boolean);
  const dirs = root.items.filter((x) => Number(x.isdir)).slice(0, 16);
  for (let i = 0; i < dirs.length; i += 4) {
    const batch = dirs.slice(i, i + 4);
    const pages = await Promise.all(
      batch.map(async (d) => {
        try {
          return await listDir(d.path, 1);
        } catch (e) {
          if (e && e.code === "signIn") throw e;
          return { items: [] };
        }
      }),
    );
    for (let j = 0; j < pages.length; j += 1) {
      const parent = batch[j].path;
      for (const item of pages[j].items) {
        allItems.push(item);
        if (!isAudio(item)) continue;
        const tr = trackOf(item, parent);
        if (tr) tracks.push(tr);
      }
    }
    if (tracks.length >= 220) break;
  }
  const unique = [];
  const seen = new Set();
  for (const tr of tracks) {
    if (seen.has(tr.id)) continue;
    seen.add(tr.id);
    unique.push(tr);
    if (unique.length >= 220) break;
  }
  await attachDurations(unique, allItems);
  remember(unique);
  audioCache = { at: Date.now(), tracks: unique };
  return unique;
}

function recentPage() {
  const tracks = recentTracks();
  return {
    title: t("Recently played"),
    subtitle: t("Kept on this computer"),
    sections: [
      {
        title: t("Recently played"),
        tracks,
        empty: t("Nothing played yet"),
      },
    ],
  };
}

// ---------------------------------------------------------------- signing in

async function getQRCode() {
  const res = await fetch(PASSPORT + "/v2/api/getqrcode?lp=pc&tpl=netdisk", {
    headers: baseHeaders(""),
  });
  const text = await res.text();
  const body = jsonFrom(text);
  if (!body || Number(body.errno) !== 0 || !body.sign) {
    throw fail("signIn", t("Couldn't get a sign-in code"));
  }
  const sign = String(body.sign);
  return {
    sign,
    // 百度 App 扫的是这个授权页；host.signInPrompt 会把它画成二维码。
    text: "https://wappass.baidu.com/wp/?qrlogin=&sign=" + encodeURIComponent(sign),
  };
}

function channelValue(v) {
  if (v && typeof v === "object") return v;
  let s = v;
  if (typeof s === "string") {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a >= 0 && b > a) s = s.slice(a, b + 1);
  }
  const o = jsonFrom(s);
  return o || {};
}

async function pollScan(sign) {
  const url =
    PASSPORT +
    "/channel/unicast?channel_id=" +
    encodeURIComponent(sign) +
    "&callback=mygo" +
    "&tpl=netdisk&apiver=v3&tt=" +
    Date.now();
  try {
    const res = await fetch(url, { headers: baseHeaders("") });
    const text = await res.text();
    const body = jsonFrom(text);
    if (!body || Number(body.errno) !== 0) return null;
    return body;
  } catch {
    return null;
  }
}

async function waitForScan(qr) {
  const deadline = Date.now() + 4 * 60 * 1000;
  let scanned = false;
  while (Date.now() < deadline) {
    const body = await pollScan(qr.sign);
    if (!body) {
      await sleep(1500);
      continue;
    }
    const cv = channelValue(body.channel_v);
    if (cv && cv.v) return String(cv.v);
    if ((Number(cv.status) === 1 || Number(cv.status) === 2) && !scanned) {
      scanned = true;
      host.signInPrompt({ qr: qr.text, text: t("Scanned — confirm it on your phone") });
    }
  }
  throw fail("signIn", t("The code has expired. Try again."));
}

async function loginWithToken(v) {
  const url =
    PASSPORT +
    "/v3/login/main/qrbdusslogin?bduss=" +
    encodeURIComponent(v) +
    "&u=" +
    encodeURIComponent("https://pan.baidu.com/disk/home");
  const res = await fetch(url, { headers: baseHeaders("") });
  const text = await res.text();
  const body = jsonFrom(text) || {};
  const data = body.data || {};
  const sess = data.session || {};
  const user = data.user || {};

  const bduss = String(sess.bduss || strField(text, "bduss") || "");
  if (!bduss) {
    const msg =
      String(body.message || (body.errInfo && body.errInfo.msg) || "") ||
      t("Baidu did not finish the sign-in");
    throw fail("signIn", msg);
  }

  let stoken = String(sess.stoken || strField(text, "stoken") || "");
  let listRaw = String(sess.stokenList || strField(text, "stokenList") || "");
  listRaw = listRaw.replace(/&quot;/g, '"').replace(/\\&/g, "&");
  const netdisk = listRaw.match(/netdisk#([^"'&\\]+)/);
  if (netdisk) stoken = netdisk[1];

  const ptoken = String(sess.ptoken || strField(text, "ptoken") || "");
  const ubi = String(sess.ubi || strField(text, "ubi") || "");
  const parts = ["BDUSS=" + bduss];
  if (stoken) parts.push("STOKEN=" + stoken);
  if (ptoken) parts.push("PTOKEN=" + ptoken);
  if (ubi) parts.push("UBI=" + ubi);

  const setCookie = (res.headers && res.headers.get && res.headers.get("set-cookie")) || "";
  const baiduid = setCookie.match(/BAIDUID=([^;,\s]+)/);
  if (baiduid) parts.push("BAIDUID=" + baiduid[1]);

  const account = {
    id: String(user.userId || user.username || "baidu"),
    name: String(user.displayName || user.username || t("Baidu Netdisk account")),
  };
  if (user.portraitUrl) account.imageUrl = String(user.portraitUrl);
  return { cookie: parts.join("; "), account };
}

async function browserSignIn() {
  if (typeof host.webSignIn !== "function") {
    throw fail("unsupported", t("This version can't open a browser to sign in"));
  }
  const login = await host.webSignIn({
    url:
      "https://passport.baidu.com/v2/?login&tpl=netdisk&u=" +
      encodeURIComponent("https://pan.baidu.com/disk/home"),
    cookiesOf: "https://pan.baidu.com/",
    until: ["BDUSS"],
    userAgent: UA,
  });
  const cookie = login && login.cookie ? String(login.cookie) : "";
  if (!cookie || !/BDUSS=/.test(cookie)) throw fail("signIn", t("The sign-in did not finish"));
  const info = await tokenInfo(cookie);
  if (!info.token) throw fail("signIn", t("The sign-in did not finish"));
  const account = {
    id: info.uk || "baidu",
    name: info.name || t("Baidu Netdisk account"),
    page: "root",
  };
  rememberAccount(account.id);
  saveSession({ cookie, bdstoken: info.token, account, at: Date.now() });
  return account;
}

export async function signIn() {
  if (typeof host.signInPrompt !== "function") return browserSignIn();
  let qr;
  try {
    qr = await getQRCode();
  } catch (e) {
    if (e && e.code === "unsupported") return browserSignIn();
    throw e;
  }
  host.signInPrompt({ qr: qr.text, text: t("Scan with the Baidu Netdisk app") });
  const v = await waitForScan(qr);
  const login = await loginWithToken(v);
  const info = await tokenInfo(login.cookie);
  if (!info.token) throw fail("signIn", t("The sign-in did not finish"));
  if (!login.account.name && info.name) login.account.name = info.name;
  login.account.page = "root";
  rememberAccount(login.account.id);
  saveSession({
    cookie: login.cookie,
    bdstoken: info.token,
    account: login.account,
    at: Date.now(),
  });
  return login.account;
}

export function signOut() {
  clearSession();
  audioCache = null;
}

export function account() {
  const s = session();
  return s ? s.account || { id: "baidu", name: t("Baidu Netdisk account"), page: "root" } : null;
}

// ---------------------------------------------------------------- browsing

export async function home() {
  const s = await ensureSession();
  const root = await listDir("/", 1);
  const folders = root.items.filter((x) => Number(x.isdir)).slice(0, 12);
  const tracks = root.items
    .filter(isAudio)
    .map((x) => trackOf(x, "/"))
    .filter(Boolean)
    .slice(0, 8);
  await attachDurations(tracks, root.items);
  remember(tracks);
  const recent = recentTracks();
  const sections = [];
  if (recent.length) {
    sections.push({
      title: t("Recently played"),
      tracks: recent.slice(0, 6),
      morePage: "recent",
    });
  }
  sections.push({
    title: t("My drive"),
    links: [
      linkOf(t("All files"), t("Browse folders"), "root"),
      linkOf(t("Audio library"), t("Audio in the root and first-level folders"), "audio"),
      linkOf(t("Recently played"), t("Kept on this computer"), "recent"),
    ],
  });
  sections.push({
    title: t("Root folder"),
    tracks,
    links: folders.map((x) => pageOf("/", x)),
    empty: t("No audio files in the root"),
  });
  return {
    title: t("Baidu Netdisk"),
    subtitle: s.account && s.account.name ? s.account.name : "",
    sections,
  };
}

export async function browse({ page }) {
  await ensureSession();
  const p = String(page || "root");
  if (p === "root") return folderPage("/", 1);
  if (p === "audio" || p === "audio/asc" || p === "audio/desc") {
    let order = p === "audio/asc" ? "asc" : p === "audio/desc" ? "desc" : read("audioSort", "asc");
    if (order !== "asc" && order !== "desc") order = "asc";
    if (p !== "audio") write("audioSort", order);
    const tracks = sortedTracks(await audioLibrary(), order);
    const asc = order === "asc";
    return {
      title: t("Audio library"),
      subtitle:
        t("Audio in the root and first-level folders") +
        " · " +
        (asc ? t("Name ascending") : t("Name descending")),
      sections: [
        {
          title: t("Sort by"),
          links: [
            {
              title: asc ? "✓ " + t("Name ascending") : t("Name ascending"),
              subtitle: asc ? t("Current order") : "A → Z / 0 → 9",
              page: "audio/asc",
            },
            {
              title: asc ? t("Name descending") : "✓ " + t("Name descending"),
              subtitle: asc ? "Z → A / 9 → 0" : t("Current order"),
              page: "audio/desc",
            },
          ],
        },
        {
          title: t("Audio"),
          tracks,
          empty: t("No audio files in the root or the first-level folders"),
        },
      ],
    };
  }
  if (p === "recent") return recentPage();
  const c = /^category\/(\d+)\/(\d+)$/.exec(p);
  if (c) return categoryPage(Number(c[1]), Number(c[2]) || 1);
  const d = /^dir\/(\d+)\/(\d+)$/.exec(p);
  if (d) {
    const dirs = read("dirs", {});
    const dir = dirs[d[1]];
    if (!dir) throw fail("unavailable", t("No such page"));
    return folderPage(dir, Number(d[2]) || 1);
  }
  const m = /^folder\/(\d+)\/(.+)$/.exec(p);
  if (m) {
    let dir;
    try {
      dir = decodeURIComponent(m[2]);
    } catch {
      throw fail("unavailable", t("No such page"));
    }
    return folderPage(dir, Number(m[1]) || 1);
  }
  throw fail("unavailable", t("No such page"));
}

export async function search({ query, kind, offset }) {
  if (kind !== "tracks" || offset > 0) return { tracks: [], more: false };
  const q = String(query || "").trim();
  if (!q) return { tracks: [], more: false };
  try {
    const body = await apiData("/api/search", {
      key: q,
      dir: "/",
      recursion: 1,
      page: 1,
      num: PAGE_SIZE,
    });
    const items = Array.isArray(body.list) ? body.list : [];
    const tracks = items
      .filter(isAudio)
      .map((x) => trackOf(x, x.path ? x.path.slice(0, x.path.lastIndexOf("/")) : "/"))
      .filter(Boolean);
    await attachDurations(tracks, items);
    remember(tracks);
    return { tracks, more: false };
  } catch (e) {
    if (e && e.code === "signIn") throw e;
    return { tracks: [], more: false };
  }
}

// ---------------------------------------------------------------- library

export function recent() {
  return recentTracks().slice(0, 100);
}

export async function played({ id }) {
  if (!session()) return;
  const track = findSeen(id);
  if (!track) return;
  const list = recentTracks().filter((x) => String(x.id) !== String(track.id));
  saveRecent([track, ...list]);
}

export function isLiked({ ids }) {
  const set = new Set(read("liked", []).map(String));
  const out = {};
  for (const id of ids || []) out[id] = set.has(String(id));
  return out;
}

export function like({ id, on }) {
  const set = new Set(read("liked", []).map(String));
  if (on) set.add(String(id));
  else set.delete(String(id));
  write("liked", [...set]);
}

export async function liked() {
  const ids = read("liked", []).map(String).slice(0, 60);
  const tracks = [];
  for (const id of ids) {
    const tr = findSeen(id);
    if (tr) tracks.push(tr);
  }
  remember(tracks);
  return { tracks, more: false };
}

// ---------------------------------------------------------------- playback

function base64(input) {
  const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  let i = 0;
  const n = input.length;
  while (i < n) {
    const a = input.charCodeAt(i++) & 255;
    if (i === n) {
      out += table.charAt(a >> 2) + table.charAt((a & 3) << 4) + "==";
      break;
    }
    const b = input.charCodeAt(i++) & 255;
    if (i === n) {
      out +=
        table.charAt(a >> 2) +
        table.charAt(((a & 3) << 4) | (b >> 4)) +
        table.charAt((b & 15) << 2) +
        "=";
      break;
    }
    const c = input.charCodeAt(i++) & 255;
    out +=
      table.charAt(a >> 2) +
      table.charAt(((a & 3) << 4) | (b >> 4)) +
      table.charAt(((b & 15) << 2) | (c >> 6)) +
      table.charAt(c & 63);
  }
  return out;
}

function rc4(key, text) {
  const s = [];
  const k = [];
  let j = 0;
  let i = 0;
  let out = "";
  for (i = 0; i < 256; i += 1) {
    s[i] = i;
    k[i] = key.charCodeAt(i % key.length) & 255;
  }
  for (i = 0; i < 256; i += 1) {
    j = (j + s[i] + k[i]) % 256;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
  }
  i = 0;
  j = 0;
  for (let n = 0; n < text.length; n += 1) {
    i = (i + 1) % 256;
    j = (j + s[i]) % 256;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
    out += String.fromCharCode(text.charCodeAt(n) ^ s[(s[i] + s[j]) % 256]);
  }
  return out;
}

async function downloadSign() {
  const body = await apiData("/api/gettemplatevariable", {
    fields: JSON.stringify(["sign1", "sign2", "sign3", "timestamp"]),
  });
  const r = templateObject(body.result);
  if (!r.sign1 || !r.sign2 || !r.sign3 || !r.timestamp) {
    throw fail("unavailable", t("The drive refused the request"));
  }
  const raw = rc4(String(r.sign3), String(r.sign1));
  return { sign: base64(raw), timestamp: String(r.timestamp) };
}

async function dlinkOf(id) {
  const track = findSeen(id);
  const filename = String((track && track.description) || "");
  const type = audioType(filename);
  if (!type) throw fail("unavailable", t("This audio format is not supported"));

  const sig = await downloadSign();
  const body = await apiData("/api/download", {
    fidlist: fsidJson(id),
    type: "dlink",
    vip: 0,
    sign: sig.sign,
    timestamp: sig.timestamp,
  });
  const info =
    (Array.isArray(body.dlink) && body.dlink[0]) ||
    (Array.isArray(body.list) && body.list[0]) ||
    null;
  if (!info || !info.dlink) throw fail("unavailable", t("This file has no playable link"));
  const url = String(info.dlink).startsWith("//") ? "https:" + info.dlink : String(info.dlink);
  return {
    url,
    type,
    size: Number(info.size || 0) || undefined,
  };
}

export async function stream({ id }) {
  const s = await ensureSession();
  const link = await dlinkOf(id);
  return {
    url: link.url,
    type: link.type,
    size: link.size,
    headers: {
      "User-Agent": "pan.baidu.com",
      Referer: "https://pan.baidu.com/",
      Cookie: s.cookie,
    },
  };
}
