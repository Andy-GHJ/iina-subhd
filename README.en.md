# IINA SubHD

[简体中文](README.md) | English

Search, download, and load Chinese and bilingual subtitles from SubHD using IINA's built-in online subtitle search.

- Displays labels for official subtitles, subtitle group names, language, format, and download counts.
- Matches subtitles by title, year, and episode number.
- Supports SRT, ASS, SSA, VTT, and subtitles inside ZIP, RAR, and 7z archives while preserving the original encoding.

For macOS. Tested with IINA 1.5.0. No additional runtime dependencies.

## Installation

Install from this GitHub URL using IINA's plugin manager:

```text
https://github.com/Andy-GHJ/iina-subhd
```

Alternatively, download the `.iinaplgz` package from [Releases](https://github.com/Andy-GHJ/iina-subhd/releases) and install it as a local plugin.

## Usage

1. Select **SubHD 中文字幕** as the online subtitle provider in IINA's subtitle settings.
2. Start playback, open the online subtitle search, and select a matching subtitle to download.

For local videos, subtitles are automatically saved beside the video, for example `Movie.mkv` and `Movie.subhd.Ab12.srt`, preserving the original format and encoding. Identical files are reused; conflicting files get a numbered suffix instead of being overwritten. Enable IINA's subtitle auto-loading option that matches subtitles containing the video filename to load them when reopening the video.

If the video directory is not writable, the plugin displays a warning and keeps using the temporary subtitle for the current session. Online videos also use temporary subtitles.

The plugin preferences default to `https://subhd.tv` as the primary site and `https://subhd.me` as the fallback. Leave the fallback empty to disable it.

### When downloads require verification

SubHD sometimes requires a human check or WeChat verification before downloading. Verification lasts about 30 days and applies only to the browser that completed it. The plugin can reuse that browser's session:

1. In your browser, open any SubHD subtitle page, click the download button and complete the verification.
2. Paste the browser's SubHD cookie into the **SubHD Cookie** field in the plugin preferences.

The easiest way to copy the cookie is a bookmarklet. Create a bookmark with any name and use this whole line as its URL (its messages are in Chinese):

```text
javascript:(()=>{if(!/(^|\.)subhd(tw)?\.[a-z]+$/.test(location.hostname)){alert('请先打开 SubHD 页面再点这个书签');return}const c=document.cookie;if(!c){alert('没有读到 Cookie，可能是 HttpOnly。请改用开发者工具复制。');return}navigator.clipboard.writeText(c).then(()=>alert('已复制 SubHD Cookie，粘贴到 IINA 插件设置的“SubHD Cookie”即可'),()=>prompt('请手动复制下面的 Cookie：',c))})()
```

Click the bookmark on a SubHD page to copy the cookie to the clipboard. If it reports no cookie, or downloads still ask for verification, copy it from Chrome DevTools instead: press ⌥⌘I, open Network, reload, select the first request and copy the `cookie` value under Request Headers.

The cookie works like a login credential. Do not share it.

## Development

Requires macOS and Node.js 22 or later. No npm dependencies.

```sh
node --test tests/plugin.test.cjs
node scripts/package.cjs
```

Packages are written to `artifacts/`. Optional live network check: `node tests/verify-live.cjs`.

## License

[MIT](LICENSE). This project is not affiliated with IINA or SubHD. Subtitle copyrights belong to their respective owners.
