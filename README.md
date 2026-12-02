# 百度网盘 · MyGo Music 插件

把百度网盘当成一个只读的音频来源：扫码登录后，在 MyGo Music 里按目录浏览网盘，播放其中的 MP3、FLAC、M4A、AAC、OGG/Opus、WAV。

- 插件 ID：`baidupan`
- 版本：`1.0.7`
- 播放方式：`stream`
- 平台：MyGo Music `0.1.8` 及以上

## 登录

登录使用 **百度网盘 App 扫码**，不需要在插件里输入百度账号或密码。

1. 在插件页点“登录”，会显示一个百度 Passport 二维码。
2. 打开手机上的百度网盘 App，用“扫一扫”扫描二维码。
3. 手机上确认登录后，插件会拿到 `BDUSS`、`STOKEN` 等 Cookie，并换取 `bdstoken`。
4. Cookie 与 `bdstoken` 只写入本机插件存储，用于调用网盘接口；不会上传到任何第三方服务。

二维码来自 `https://passport.baidu.com/v2/api/getqrcode?lp=pc&tpl=netdisk`，扫码授权后再请求 `https://passport.baidu.com/v3/login/main/qrbdusslogin` 换取会话。若应用版本没有 `host.signInPrompt`（无法画二维码），会退回 `host.webSignIn`，在登录窗口里自行扫码。

Cookie 会过期或被百度风控失效。这时插件会提示“登录已过期，请重新扫码”；重新登录即可，不需要改任何配置。

## 界面

左侧导航：

- **首页**：最近播放、根目录文件夹和根目录音频
- **我的文件**：从根目录开始按文件夹浏览，音频文件显示为曲目
- **图片 / 文档 / 视频 / 种子 / 其它**：分别读取百度网盘的文件分类；非音频文件显示为入口，点击后进入文件所在文件夹
- **音频**：扫描根目录与一级文件夹，汇总可播放音频（最多 220 首，缓存 5 分钟）；顶部有“名称升序 / 名称降序”两个排序入口，会记住最后选择
- **最近播放**：保存在本机的播放记录
- **收藏**：本机收藏，使用 MyGo 的 liked 入口

支持分页（每页 100 项）。文件夹页会把子文件夹显示为可继续进入的入口，音频显示为曲目；非音频文件不展示。分类页里只有音频会变成可播放曲目，图片、文档、视频、种子等文件会跳到它所在的文件夹，由 MyGo 的目录页继续浏览。

曲目时长通过 `/api/filemetas` 按路径批量读取（每批 30 首），首次打开目录时补齐并缓存在本机；之后再打开同一目录不再重复请求。

所有没有封面的专辑会从 11 套葫芦配色中随机选一张，并把选择缓存在本机；同一张专辑的曲目始终使用同一张封面。

## 接口

全部是百度网盘网页端的只读接口，需要登录 Cookie 与 `bdstoken`：

| 用途 | 接口 |
| --- | --- |
| 登录二维码 | `GET https://passport.baidu.com/v2/api/getqrcode?lp=pc&tpl=netdisk` |
| 扫码状态 | `GET https://passport.baidu.com/channel/unicast?channel_id=<sign>&callback=...&tpl=netdisk` |
| 换取会话 | `GET https://passport.baidu.com/v3/login/main/qrbdusslogin?bduss=<v>&u=...` |
| 取 `bdstoken` | `GET https://pan.baidu.com/api/gettemplatevariable` |
| 列目录 | `GET https://pan.baidu.com/api/list?dir=<path>&page=<n>&num=100` |
| 文件分类 | `GET https://pan.baidu.com/api/categorylist?category=<1-7>` |
| 下载签名 | `GET https://pan.baidu.com/api/gettemplatevariable?fields=["sign1","sign2","sign3","timestamp"]` |
| 取直链 | `GET https://pan.baidu.com/api/download?fidlist=[<fs_id>]&type=dlink&sign=<sign>&timestamp=<ts>` |
| 搜索（可选） | `GET https://pan.baidu.com/api/search?key=<q>&dir=/&recursion=1` |

`/api/filemetas` 用 `fs_id` 取 `dlink` 在当前网页端会返回 `31021`；但把 `target` 换成路径数组后可以正常返回 `duration`、采样率等元信息，所以曲目时长用它批量读取。播放仍走网页端同款的签名下载流程：取 `sign1/sign2/sign3/timestamp`，用 `sign2` 计算签名并做 Base64，再调 `/api/download` 拿 `dlink`。播放时把 `dlink` 和 `Cookie`、`User-Agent: pan.baidu.com`、`Referer` 一起交给播放器。直链可能过期，每次播放都会重新取。

## 权限

```json
{
  "network": ["pan.baidu.com", "*.baidu.com", "*.baidupcs.com", "*.bcebos.com"]
}
```

没有 `process` 权限，不运行 ffmpeg，也不读写插件目录以外的文件。插件只做列目录、读元信息、取直链三件事，不提供上传、删除、移动、分享、转存。

## 限制

- 百度网盘没有面向个人开发者的公开网页接口；本插件使用的是网页端接口，地址、参数和风控可能变化。
- 只处理音频播放；图片、文档、视频、种子、其它分类可以列出文件，但 MyGo 不能直接打开这些文件，点击后会进入它们所在的文件夹。
- “音频”只扫描根目录和一级文件夹，不递归整个网盘，避免一次登录触发过多请求。
- 分类编号沿用百度网盘文件元信息：`1` 视频、`2` 音频、`3` 图片、`4` 文档、`6` 其它、`7` 种子。
- 不支持 APE、WMA、AMR 等 MyGo 播放器不能直接解码的格式；遇到时会提示不支持。
- 扫码登录依赖百度 Passport；如果二维码接口被限制，插件会退回浏览器登录窗口。

## 安装

把整个目录（包含 `plugin.json`、`index.js`、`locales/`）放进：

```text
%APPDATA%\MyGo Music\plugins\baidupan
```

或使用打包好的 `mygo-music-baidupan-1.0.7.zip`。重启 MyGo Music 后生效。

## 免责声明

见 [DISCLAIMER.md](DISCLAIMER.md)。这是个人学习用的第三方插件，不是百度官方客户端，也与百度网盘没有隶属或合作关系。请只访问你自己的网盘，并遵守百度的用户协议和著作权规定。
