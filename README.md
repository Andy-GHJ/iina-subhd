# IINA SubHD

简体中文 | [English](README.en.md)

在 IINA 内置的在线字幕搜索中查找、下载并加载 SubHD 中文字幕和中英双语字幕。

- 显示官方字幕标签、字幕组名称、语言、格式和下载次数。
- 根据影片名称、年份和剧集编号匹配字幕。
- 支持 SRT、ASS、SSA、VTT，以及 ZIP、RAR、7z 中的字幕，保留原始编码。

适用于 macOS，已在 IINA 1.5.0 验证，无需额外安装运行依赖。

## 安装

在 IINA 插件管理器中使用以下 GitHub 地址安装：

```text
https://github.com/Andy-GHJ/iina-subhd
```

也可从 [Releases](https://github.com/Andy-GHJ/iina-subhd/releases) 下载 `.iinaplgz` 安装包，选择“安装本地插件…”安装。

## 使用

1. 在 IINA 字幕设置中，将在线字幕提供方设为 **SubHD 中文字幕**。
2. 播放影片，选择“字幕 → 在线查找字幕”，选择匹配的字幕并下载。

本地影片的字幕会自动保存到影片同目录，例如 `Movie.mkv` 对应 `Movie.subhd.Ab12.srt`，保留原始格式和编码。已有同名文件内容相同则复用，不同则添加编号，避免覆盖。启用 IINA 的字幕自动加载（匹配包含影片文件名的字幕）后，再次打开影片即可自动加载。

如果影片目录不可写，插件会提示保存失败，本次仍使用临时字幕。网络影片也使用临时字幕。

插件偏好设置默认主站为 `https://subhd.tv`，备用站为 `https://subhd.me`。备用站留空可关闭回退。

### 下载需要验证时

SubHD 有时要求先完成人机验证或微信公众号验证才能下载。验证有效期约 30 天，只对完成验证的浏览器有效。插件可以沿用这个浏览器的会话：

1. 在浏览器中打开任意 SubHD 字幕页，点击“下载字幕文件”并完成验证。
2. 把浏览器里 SubHD 的 Cookie 粘贴到插件偏好设置的 **SubHD Cookie** 中。

复制 Cookie 最简单的方法是用书签小工具。新建一个书签，名称随意，例如“复制 SubHD Cookie”，网址填下面整行：

```text
javascript:(()=>{if(!/(^|\.)subhd(tw)?\.[a-z]+$/.test(location.hostname)){alert('请先打开 SubHD 页面再点这个书签');return}const c=document.cookie;if(!c){alert('没有读到 Cookie，可能是 HttpOnly。请改用开发者工具复制。');return}navigator.clipboard.writeText(c).then(()=>alert('已复制 SubHD Cookie，粘贴到 IINA 插件设置的“SubHD Cookie”即可'),()=>prompt('请手动复制下面的 Cookie：',c))})()
```

在 SubHD 页面上点这个书签，Cookie 就会复制到剪贴板。如果提示没有读到 Cookie，或者粘贴后仍然提示需要验证，可以改用开发者工具复制：在 Chrome 中按 ⌥⌘I，切到“网络（Network）”后刷新页面，点第一个请求，在“请求标头（Request Headers）”里复制 `cookie` 一行的值。

Cookie 相当于登录凭证，请勿分享给他人。

## 开发

需要 macOS 和 Node.js 22 或更新版本，无 npm 依赖。

```sh
node --test tests/plugin.test.cjs
node scripts/package.cjs
```

安装包输出至 `artifacts/`。可选的真实网络验证：`node tests/verify-live.cjs`。

## 许可证

[MIT](LICENSE)。本项目与 IINA、SubHD 无官方关联；字幕版权归各自权利人所有。
