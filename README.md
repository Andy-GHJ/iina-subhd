# IINA SubHD

简体中文 | [English](README.en.md)

在 IINA 内置的在线字幕搜索中查找、下载并加载 SubHD 中文字幕和中英双语字幕。

- 显示官方字幕标签、字幕组名称、语言、格式和下载次数。
- 根据影片名称、年份和剧集编号匹配字幕。
- 支持 SRT、ASS、SSA、VTT，以及 ZIP、RAR、7z 中的字幕，保留原始编码。

适用于 macOS，已在 IINA 1.5.2 验证，无需额外安装运行依赖。

## 安装

在 IINA 插件管理器中使用以下 GitHub 地址安装：

```text
https://github.com/Andy-GHJ/iina-subhd
```

也可从 [Releases](https://github.com/Andy-GHJ/iina-subhd/releases) 下载 `.iinaplgz` 安装包，选择“安装本地插件…”安装。

## 使用

1. 在 IINA 字幕设置中，将在线字幕提供方设为 **SubHD 中文字幕**。
2. 播放影片，选择“字幕 → 在线查找字幕”，选择匹配的字幕并下载。

本地影片的字幕会自动保存到影片同目录，例如 `Movie.mkv` 对应 `Movie.subhd.Ab12.srt`，保留原始格式和编码。压缩包里的所有有效字幕都会加载（剧集只加载当前这一集），中英双语（简体优先）排在最前作为默认字幕；原文件名带语言标记时保留在文件名中，例如 `Movie.subhd.Ab12.Chs&Eng.ass`，没有标记的按顺序编号。已有同名文件内容相同则复用，不同则添加编号，避免覆盖。启用 IINA 的字幕自动加载（匹配包含影片文件名的字幕）后，再次打开影片即可自动加载。

如果影片目录不可写，插件会提示保存失败，本次仍使用临时字幕。网络影片也使用临时字幕。

插件偏好设置默认主站为 `https://subhd.tv`，备用站为 `https://subhd.me`。备用站留空可关闭回退。

### 通过 Chrome 下载

字幕统一由 Chrome 用自己的会话获取下载链接，插件不再自行请求 SubHD 的下载接口，也不读取 Cookie。使用前：

- Chrome 需要正在运行，并在 Chrome 菜单“显示 → 开发者”中勾选“允许 Apple 事件中的 JavaScript”。
- 第一次下载时 macOS 会询问是否允许 IINA 控制 Google Chrome，选择允许。
- SubHD 有时要求先完成人机验证或微信公众号验证。验证有效期约 30 天，只对完成验证的浏览器有效：在 Chrome 中打开任意 SubHD 字幕页，点击“下载字幕文件”完成验证后重试。

Chrome 中已经开着 SubHD 页面时，会在该页面后台完成；否则会临时打开一个标签页，完成后自动关闭。

## 开发

需要 macOS 和 Node.js 22 或更新版本，无 npm 依赖。

```sh
node --test tests/plugin.test.cjs
node scripts/package.cjs
```

安装包输出至 `artifacts/`。合并到 main 且 `Info.json` 中的版本号没有对应 Release 时，GitHub Actions 会自动打包并发布 `v<版本号>` Release；如果存在 `.github/release-notes/v<版本号>.md`，会把它用作发布说明。可选的真实网络验证：`node tests/verify-live.cjs`。

## 许可证

[MIT](LICENSE)。本项目与 IINA、SubHD 无官方关联；字幕版权归各自权利人所有。
