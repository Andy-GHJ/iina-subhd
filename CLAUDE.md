# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An IINA (macOS video player) plugin that adds SubHD (subhd.tv and its mirrors) as an online subtitle provider. It is plain ES5-style JavaScript that runs inside IINA's JavaScriptCore runtime. Node is used only for tests and packaging. There are no npm dependencies and no `package.json`. User-facing strings (errors, OSD messages, preferences) are in Simplified Chinese.

## Commands

Requires macOS and Node.js 22+.

```sh
node --check main.js                      # syntax check (CI runs this)
node --test tests/plugin.test.cjs         # offline regression tests
node --test --test-name-pattern='Chrome' tests/plugin.test.cjs   # run matching tests only
node scripts/package.cjs                  # build + verify artifacts/SubHD-<version>.iinaplgz and SHA256SUMS
node tests/verify-live.cjs [video-filename]  # opt-in check against the real SubHD site (network)
```

## Architecture

- `Info.json` is the IINA plugin manifest: entry point, permissions, `allowedDomains`, provider id `subhd-cn`, preference defaults, and `ghRepo`/`ghVersion` for IINA's updater.
- `main.js` is the whole plugin, one IIFE that calls `iina.subtitle.registerProvider` with `search`, `description` and `download`.
- `preferences.html` is the preferences page. It must declare UTF-8 (a test enforces this).
- The packaged archive contains only `Info.json`, `main.js`, `preferences.html` and `LICENSE` (see `scripts/package.cjs`). `SubHD.iinaplugin/` and the root `*.iinaplgz` files are old local bundles that git ignores. Don't edit them.

### Search flow
`getVideoSearchName` → `searchQueries` builds several cleaned queries from the filename (episode `SxxEyy`, release year, RM4K/Remastered handling) → `fetchSearchResults` follows all result pages via `iina.http.get` → `extractResults` scrapes the HTML cards with regex (no DOM) → rows without explicit Chinese language metadata are dropped, then results are ranked with `resultScore`. If a site looks blocked (`looksBlocked`) or errors, the search retries the whole thing at the next site from `configuredSites()` (the `baseURL` and `fallbackBaseURL` preferences).

### Download flow (`downloadSubtitle` → `downloadAtSite`)
- IINA 1.5's `http.post` cannot send JSON bodies, so SubHD's API sequence is replayed with `/usr/bin/curl` through `utils.exec`, using an isolated cookie jar in a per-download `@tmp` directory (`sessionRequest`). The sequence is: detail page → `/api/sub/prepare-download` → `/down/<sid>` → `/api/sub/down`.
- Verification gates (Turnstile/WeChat, HTTP 403) become errors with `.verification = true` and a message telling the user how to verify in a browser.
- There are three opt-in ways to reuse a browser's verified session: a pasted `cookie` preference; `chromeCookies`, which reads Chrome's cookie SQLite DB and decrypts it in pure JS (the SHA1/HMAC/PBKDF2/AES-128-CBC code lives in `main.js`, with the key from the Keychain "Chrome Safe Storage"); and `chromeDownload`, which runs AppleScript `CHROME_APPLESCRIPT` through `osascript` so that Chrome itself calls the API. Cookies must stay limited to SubHD domains and must never appear in command-line arguments or logs. Tests assert this.
- `validateDownloadURL` restricts download hosts to SubHD/`dl.subhd.*` over HTTPS. When adding a mirror, update both `ALLOWED_HOSTS` in `main.js` and `allowedDomains` in `Info.json`.
- Archives (zip/rar/7z) are listed and read with `/usr/bin/bsdtar -xOf` into a file. They are never extracted to disk. Member names are glob-escaped and passed as positional `sh` args. Candidates are scored, and episode matching uses season and episode numbers.
- `saveSubtitlesBesideVideo` copies the result next to a local video as `<stem>.subhd.<sid>[.n].<ext>`. It uses a constant `/bin/sh` script with positional args and noclobber, reuses identical files, and skips symlinks and directories. Video context is captured before any request, because playback may change mid-download.
- Security pattern used throughout: shell scripts are constant strings and all paths/values are passed as positional arguments, never interpolated.

### Tests
`tests/runtime.cjs` builds a fake `iina` global (http, file, utils.exec, preferences, core/mpv status) and runs `main.js` inside `vm.runInNewContext`. `utils.exec` calls to `/usr/bin/curl` are mocked to simulate SubHD's API. Other binaries (bsdtar, sh, cmp) run natively, which is why tests need macOS. `card()` generates search-result HTML. Tests are behavior-named regressions. Add one per bug fix.

## Releasing

To bump the version in `Info.json`, also increment `ghVersion`. It is an integer that IINA's updater compares, and it has been incremented with every release so far. If needed, add `.github/release-notes/v<version>.md`. When a version without a matching release reaches `main`, `.github/workflows/release.yml` tests, packages and publishes the `v<version>` GitHub Release. Keep `README.md` (Chinese, primary) and `README.en.md` in sync.
