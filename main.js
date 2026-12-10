/* global iina */

(function () {
  "use strict";

  var PROVIDER_ID = "subhd-cn";
  var DEFAULT_SITE = "https://subhd.tv";
  var DEFAULT_FALLBACK_SITE = "https://subhd.me";
  var SUPPORTED_EXTENSIONS = ["srt", "ass", "ssa", "vtt"];
  var ALLOWED_HOSTS = {
    "subhd.tv": true,
    "www.subhd.tv": true,
    "subhd.me": true,
    "www.subhd.me": true,
    "subhdtw.com": true,
    "www.subhdtw.com": true,
    "subhd.one": true,
    "www.subhd.one": true,
    "subhd.top": true,
    "www.subhd.top": true,
    "subhd.cc": true,
    "www.subhd.cc": true,
  };

  var http = iina.http;
  var subtitle = iina.subtitle;
  var file = iina.file;
  var preferences = iina.preferences;
  var console = iina.console;
  var utils = iina.utils;
  var USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

  function decodeEntities(value) {
    return String(value || "")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&#(\d+);/g, function (_, number) {
        return String.fromCharCode(parseInt(number, 10));
      })
      .replace(/&#x([0-9a-f]+);/gi, function (_, number) {
        return String.fromCharCode(parseInt(number, 16));
      });
  }

  function stripTags(value) {
    return decodeEntities(String(value || "").replace(/<[^>]*>/g, " "))
      .replace(/[\t\r\n ]+/g, " ")
      .trim();
  }

  function getAttribute(tag, name) {
    var escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    var expression = new RegExp(
      "\\b" + escapedName + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))",
      "i"
    );
    var match = expression.exec(tag);
    return match ? decodeEntities(match[1] || match[2] || match[3] || "") : "";
  }

  function findClosingDiv(source, contentStart) {
    var tagExpression = /<\/?div\b[^>]*>/gi;
    var depth = 1;
    tagExpression.lastIndex = contentStart;

    var match;
    while ((match = tagExpression.exec(source))) {
      if (/^<\s*\/div/i.test(match[0])) {
        depth -= 1;
        if (depth === 0) {
          return match.index;
        }
      } else {
        depth += 1;
      }
    }
    return source.length;
  }

  function sitePath(path) {
    var text = String(path || "");
    if (/^https?:\/\//i.test(text)) {
      var absoluteMatch = /^https?:\/\/([^/]+)(\/[^#]*)?/i.exec(text);
      if (!absoluteMatch || !ALLOWED_HOSTS[absoluteMatch[1].toLowerCase()]) {
        throw new Error("SubHD 返回了不受支持的字幕链接");
      }
      return absoluteMatch[2] || "/";
    }
    return text.charAt(0) === "/" ? text : "/" + text;
  }

  function absoluteURL(baseURL, path) {
    return baseURL + sitePath(path);
  }

  function normalizeSite(value) {
    var text = String(value || "").trim();
    if (!text) {
      return "";
    }
    if (!/^https?:\/\//i.test(text)) {
      text = "https://" + text;
    }
    text = text.replace(/\/+$/, "");

    var match = /^https:\/\/([^/:?#]+)$/i.exec(text);
    if (!match) {
      return "";
    }
    var host = match[1].toLowerCase();
    if (!ALLOWED_HOSTS[host]) {
      return "";
    }
    return "https://" + host;
  }

  function configuredSites() {
    var sites = [];
    var savedPrimary = normalizeSite(preferences.get("baseURL"));
    var fallbackValue = preferences.get("fallbackBaseURL");
    var savedFallback = normalizeSite(fallbackValue);
    var primary = savedPrimary || DEFAULT_SITE;
    var fallback = fallbackValue === "" ? "" : savedFallback || DEFAULT_FALLBACK_SITE;

    sites.push(primary);
    if (fallback && fallback !== primary) {
      sites.push(fallback);
    }
    return sites;
  }

  function looksBlocked(html) {
    // Normal pages include cloudflare-static/email-decode.min.js. Only match
    // actual challenge markup or a challenge page title, not vendor names.
    return /(?:<title[^>]*>\s*(?:Just a moment|Attention Required|Access denied|人机验证|安全验证)|<(?:form|div)\b[^>]*\bid\s*=\s*["'](?:challenge-form|challenge-running|cf-challenge-running|cf-chl-widget)["'])/i.test(String(html || ""));
  }

  function fetchSearchPage(site, query, pageNumber) {
    var url = site + "/search/" + encodeURIComponent(query) + (pageNumber > 1 ? "/" + pageNumber : "");
    return http.get(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Referer: site + "/",
      },
    }).then(function (response) {
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error("SubHD 返回 HTTP " + response.statusCode);
      }
      if (looksBlocked(response.text)) {
        throw new Error("SubHD 要求验证或拦截了自动请求");
      }
      return {
        site: site,
        html: response.text || "",
      };
    });
  }

  function nextSearchPage(html, query, pageNumber) {
    var anchors = /<a\b[^>]*>/gi;
    var anchor;
    while ((anchor = anchors.exec(html))) {
      if (!/(?:^|\s)page-link(?:\s|$)/.test(getAttribute(anchor[0], "class"))) continue;
      var path;
      try { path = sitePath(getAttribute(anchor[0], "href")); } catch (_) { continue; }
      var match = /^\/search\/([^/]+)\/([1-9]\d*)\/?$/.exec(path);
      // Only follow the next consecutive page of this query. Previous pages,
      // unrelated searches and arbitrary URLs cannot create a pagination loop.
      if (match && decodePathPart(match[1]) === query && Number(match[2]) === pageNumber + 1) {
        return pageNumber + 1;
      }
    }
    return null;
  }

  function fetchSearchResults(site, query) {
    var records = [];
    var seen = {};
    function load(pageNumber) {
      return fetchSearchPage(site, query, pageNumber).then(function (page) {
        extractResults(page.html, site).forEach(function (record) {
          if (!seen[record.detailPath]) {
            seen[record.detailPath] = true;
            records.push(record);
          }
        });
        var next = nextSearchPage(page.html, query, pageNumber);
        return next ? load(next) : records;
      });
    }
    return load(1);
  }

  function metadataRow(card) {
    var match = /<div\b(?=[^>]*\bclass\s*=\s*["'][^"']*\btext-truncate\b)[^>]*>/i.exec(card);
    if (!match) return "";
    var start = match.index + match[0].length;
    return card.slice(start, findClosingDiv(card, start));
  }

  function extractLanguage(card) {
    var spans = /<span\b[^>]*>([\s\S]*?)<\/span>/gi;
    var span;
    var labels = [];
    var metadata = metadataRow(card);
    while ((span = spans.exec(metadata))) {
      if (/(?:^|\s)fw-bold(?:\s|$)/.test(getAttribute(span[0].slice(0, span[0].indexOf(">") + 1), "class"))) {
        labels.push(stripTags(span[1]));
      }
    }
    var text = labels.join(" ");
    // A bilingual flag alone need not involve Chinese. Titles, uploader names
    // and source badges are not language metadata either.
    if (!/(?:简体|簡體|繁体|繁體|简中|簡中|繁中|中文|汉语|漢語|中英|简英|簡英|繁英|简繁|簡繁|\bChinese\b)/i.test(text)) return "";
    if (/(?:英文|英语|英語|\bEnglish\b|中英|简英|簡英|繁英)/i.test(text)) return "中英双语";
    if (/(?:繁体|繁中|繁體)/i.test(text)) return "繁体中文";
    if (/(?:简体|简中|簡體|簡中)/i.test(text)) return "简体中文";
    return "中文字幕";
  }

  function extractResults(html, site) {
    var results = [];
    var cardExpression = /<div\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bmb-4\b)[^>]*>/gi;
    var cardMatch;

    while ((cardMatch = cardExpression.exec(html))) {
      var contentStart = cardExpression.lastIndex;
      var cardEnd = findClosingDiv(html, contentStart);
      var card = html.slice(contentStart, cardEnd);
      cardExpression.lastIndex = cardEnd + 6;

      var titleBlockMatch = /<div\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bview-text\b)[^>]*>([\s\S]*?)<\/div>/i.exec(
        card
      ) || /<div\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bf12\b[^"']*\bpt-1\b)[^>]*>([\s\S]*?)<\/div>/i.exec(
        card
      );
      var titleBlock = titleBlockMatch ? titleBlockMatch[1] : card;
      var anchorExpression = /<a\b[^>]*>/gi;
      var anchorMatch;
      var title = "";
      var link = "";

      while ((anchorMatch = anchorExpression.exec(titleBlock))) {
        var href = getAttribute(anchorMatch[0], "href");
        if (/^\/a\//i.test(href) || /^https?:\/\/[^/]+\/a\//i.test(href)) {
          title = getAttribute(anchorMatch[0], "title");
          if (!title) {
            var anchorEnd = titleBlock.indexOf("</a", anchorExpression.lastIndex);
            title = stripTags(
              titleBlock.slice(anchorExpression.lastIndex, anchorEnd < 0 ? undefined : anchorEnd)
            );
          }
          link = href;
          break;
        }
      }

      if (!link || !title) {
        continue;
      }

      var language = extractLanguage(card);
      if (!language) continue;
      var cardText = stripTags(card);

      var extensions = [];
      SUPPORTED_EXTENSIONS.forEach(function (extension) {
        var expression = new RegExp("(?:^|[\\s,./])" + extension + "(?:$|[\\s,./])", "i");
        if (expression.test(cardText)) {
          extensions.push(extension.toUpperCase());
        }
      });

      var countMatch = /(\d[\d,]*)\s*次/.exec(cardText);
      if (!countMatch) {
        countMatch = /\bbi-download\b[\s\S]*?<\/svg>\s*<span\b[^>]*>\s*(\d[\d,]*)/i.exec(card);
      }
      var downloads = countMatch ? parseInt(countMatch[1].replace(/,/g, ""), 10) : null;

      results.push({
        title: title,
        detailURL: absoluteURL(site, link),
        detailPath: sitePath(link),
        site: site,
        language: language,
        formats: extensions,
        downloads: downloads,
        source: extractSource(card),
      });
    }

    return results;
  }

  function extractSource(card) {
    var sources = [];
    // Source badges belong to the metadata row; a release title mentioning
    // "official" is not evidence that SubHD marked it as an official subtitle.
    var metadata = metadataRow(card);
    if (metadata) {
      var badges = /<span\b(?=[^>]*\bclass\s*=\s*["'][^"']*\brounded\b)[^>]*>([\s\S]*?)<\/span>/gi;
      var badge;
      while ((badge = badges.exec(metadata))) {
        if (stripTags(badge[1]) === "官方字幕") sources.push("官方字幕");
      }
    }

    // SubHD can show a /zu/<id> group even when its source badge says "other".
    var anchors = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    var anchor;
    while ((anchor = anchors.exec(card))) {
      var href = getAttribute(anchor[0].slice(0, anchor[0].indexOf(">") + 1), "href");
      try {
        if (!/^\/zu\/\d+\/?(?:[?#].*)?$/.test(sitePath(href))) continue;
      } catch (_) { continue; }
      var group = stripTags(anchor[1].replace(/<[^>]*>/g, ""));
      if (group && sources.indexOf(group) === -1) sources.push(group);
    }
    return sources.join(" · ");
  }

  function cleanQuery(name) {
    return String(name || "")
      .replace(/\.(?:mkv|mp4|avi|mov|m4v|wmv|flv|ts|m2ts|webm)$/i, "")
      .replace(/_/g, " ")
      .replace(/\b(?:2160p|1080p|720p|576p|480p|4k|8k|blu[ ._-]?ray|bdrip|brrip|web[ ._-]?dl|web[ ._-]?rip|hdtv|hdrip|remux|remastered|rm4k|x264|x265|h[ ._-]?264|h[ ._-]?265|hevc|av1|aac|dts|truehd|ddp?\d?(?:\.\d)?|proper|repack)\b/gi, " ")
      .replace(/[._]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function episodeInfo(name) {
    var match = /(?:^|[^a-z0-9])(S(\d{1,2})[ ._-]*E(\d{1,3}))(?=$|[^a-z0-9])/i.exec(name);
    return match ? {
      season: Number(match[2]), episode: Number(match[3]),
      index: match.index + match[0].length - match[1].length, length: match[1].length,
    } : null;
  }

  function releaseInfo(name) {
    var stem = String(name || "").replace(/\.(?:mkv|mp4|avi|mov|m4v|wmv|flv|ts|m2ts|webm)$/i, "");
    var quality = /(?:^|[ ._\[(\-])(?:2160p|1080p|720p|576p|480p|4k|8k|blu[ ._-]?ray|bdrip|brrip|web[ ._-]?dl|web[ ._-]?rip|hdtv|hdrip|remux|remastered|rm4k|x264|x265|hevc|av1)(?=$|[^a-z0-9])/i.exec(stem);
    var end = quality ? quality.index : stem.length;
    var titlePart = stem.slice(0, end);
    var years = [];
    var expression = /(?:^|[ ._\[(\-])((?:19|20)\d{2})(?=$|[ ._\])\-])/g;
    var match;
    while ((match = expression.exec(titlePart))) {
      years.push({ value: match[1], start: match.index, index: match.index + match[0].length - match[1].length });
    }
    var year = years.length ? years[years.length - 1] : null;
    if (year && (!cleanQuery(titlePart.slice(0, year.start)) ||
        Number(year.value) > new Date().getFullYear() + 1 ||
        /[^ ._\[\]()\-]/.test(titlePart.slice(year.index + 4)))) year = null;
    if (year) year.ambiguous = years.length === 1 && !/[\[(]/.test(titlePart.charAt(year.index - 1));
    return { stem: stem, end: end, year: year };
  }

  function searchQueries(title) {
    var queries = [];
    function add(value) {
      value = value.trim();
      if (value && !queries.some(function (query) { return query.toLowerCase() === value.toLowerCase(); })) {
        queries.push(value);
      }
    }
    var release = releaseInfo(title);
    var stem = release.stem;
    var episode = episodeInfo(stem);
    if (episode) {
      add(cleanQuery(stem.slice(0, episode.index + episode.length)));
    } else {
      // With two numbers, the final release year follows the numeric title.
      // A single unbracketed year may itself be part of the title: try the
      // complete title first, and only broaden if it returns no Chinese rows.
      if (!release.year || release.year.ambiguous) add(cleanQuery(stem.slice(0, release.end)));
      if (release.year) add(cleanQuery(stem.slice(0, release.year.start)));
    }
    add(cleanQuery(stem));
    add(stem);
    return queries;
  }

  function resultScore(record, title) {
    var year = releaseInfo(title).year;
    var score = year && record.title.indexOf(year.value) !== -1 ? 10 : 0;
    var query = searchQueries(title)[0];
    if (query && cleanQuery(record.title).toLowerCase().indexOf(query.toLowerCase()) !== -1) score += 40;
    var part = /\b(?:vol(?:ume)?|part)[ ._-]*(\d+)\b/i.exec(title);
    var resultPart = /\b(?:vol(?:ume)?|part)[ ._-]*(\d+)\b/i.exec(record.title);
    if (part && resultPart) {
      score += part[1] === resultPart[1] ? 20 : -20;
    }
    return score;
  }

  function decodePathPart(value) {
    try {
      return decodeURIComponent(value);
    } catch (_) {
      return value;
    }
  }

  function getVideoSearchName() {
    var status = iina.core.status || {};
    var url = String(status.url || "");
    var title = String(status.title || "").trim();
    var path = url.replace(/[?#].*$/, "");
    var isLocal = /^file:\/\//i.test(path);
    if (isLocal) {
      path = path.replace(/^file:\/\//i, "");
    }
    var filename = path.split("/").pop() || "";
    filename = decodePathPart(filename);
    filename = filename.replace(/\.(?:mkv|mp4|avi|mov|m4v|wmv|flv|ts|m2ts|webm)$/i, "");

    var chosen = isLocal ? filename : title || filename;
    if (!chosen) {
      chosen = title;
    }
    return chosen.trim();
  }

  function scoreFilename(filename, extension) {
    var score = extension === "srt" ? 2 : extension === "ass" ? 1 : 0;
    if (/(?:中英|双语|bilingual|zh[._ -]?en|chs[._ -]?en)/i.test(filename)) {
      score += 12;
    } else if (/(?:简体|简中|chs|zh[._ -]?(?:cn|hans)|chinese)/i.test(filename)) {
      score += 10;
    } else if (/(?:繁体|繁中|cht|zh[._ -]?(?:tw|hant))/i.test(filename)) {
      score += 8;
    }
    if (/(?:^|[._ -])en(?:g)?(?:[._ -]|$)/i.test(filename) && !/(?:中英|双语|bilingual|chs|cht|zh[._ -]|简|繁|chinese)/i.test(filename)) {
      score -= 20;
    }
    return score;
  }

  function safeFilename(value) {
    return String(value || "subtitle")
      .replace(/\.[^.]*$/, "")
      .replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 80) || "subtitle";
  }

  function errorMessage(error) {
    if (error && error.message) return error.message;
    if (error && error.statusCode) return "HTTP " + error.statusCode + " " + (error.reason || "");
    return String(error);
  }

  function execute(binary, args, label) {
    return utils.exec(binary, args).then(function (result) {
      if (!result || result.status !== 0) {
        throw new Error(label + "失败：" + (result && result.stderr ? result.stderr.trim().slice(0, 240) : "命令执行失败"));
      }
      return result;
    });
  }

  function sessionRequest(session, path, output, json, referer) {
    // IINA 1.5's http.post only supports a form dictionary, not a raw JSON
    // body. Use system curl with an isolated anonymous cookie jar, matching
    // SubHD's detail -> prepare -> download-page -> download API sequence.
    // No --fail: SubHD explains verification requirements in the body of 4xx
    // responses, so read the body and the status code ourselves.
    var args = ["--silent", "--show-error", "--write-out", "%{http_code}", "--connect-timeout", "10",
      "--max-time", "30", "--proto", "=https", "--user-agent", USER_AGENT,
      "--cookie", session.jar, "--cookie-jar", session.jar,
      "--output", session.root + "/" + output];
    if (referer) args.push("--referer", absoluteURL(session.site, referer));
    if (json) {
      args.push("--header", "Content-Type: application/json", "--header", "Origin: " + session.site,
        "--data", JSON.stringify(json));
    }
    args.push("--", absoluteURL(session.site, path));
    return execute("/usr/bin/curl", args, "SubHD 请求").then(function (result) {
      var text = file.read(session.root + "/" + output, {});
      var status = parseInt(String((result && result.stdout) || "").trim().slice(-3), 10) || 200;
      if (looksBlocked(text) || verificationRequired(text) || status === 403) {
        var verification = new Error(verificationMessage(session));
        verification.verification = true;
        throw verification;
      }
      if (status >= 400) throw new Error("SubHD 返回 HTTP " + status);
      return text;
    });
  }

  function verificationRequired(text) {
    try {
      var data = JSON.parse(text);
      return !!(data && (data.turnstileRequired || data.wechatRequired));
    } catch (_) { return false; }
  }

  // Cookies the user copied from a browser where they already passed SubHD's
  // verification. Accepts "a=b; c=d" with or without a leading "Cookie:".
  function userCookies() {
    var text = String(preferences.get("cookie") || "").trim().replace(/^cookie\s*:\s*/i, "");
    var cookies = [];
    text.split(";").forEach(function (part) {
      var index = part.indexOf("=");
      if (index <= 0) return;
      var name = part.slice(0, index).trim();
      var value = part.slice(index + 1).trim();
      if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && !/[\x00-\x1f\x7f;]/.test(value)) {
        cookies.push({ name: name, value: value });
      }
    });
    return cookies;
  }

  function seedCookieJar(session) {
    // Write cookies into curl's jar (Netscape format) rather than the command
    // line, so they never appear in IINA's log of executed commands.
    var host = /^https:\/\/([^/:?#]+)/i.exec(session.site)[1];
    var lines = ["# Netscape HTTP Cookie File"];
    session.cookies.forEach(function (cookie) {
      lines.push([host, "FALSE", "/", "TRUE", "0", cookie.name, cookie.value].join("\t"));
    });
    file.write(session.jar, lines.join("\n") + "\n");
  }

  function browserTimeZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch (_) { return ""; }
  }

  // ---- Optional: reuse SubHD cookies from the user's own Chrome ----------
  // Chrome on macOS encrypts cookie values with AES-128-CBC. The key is
  // PBKDF2-HMAC-SHA1 of the "Chrome Safe Storage" Keychain password (salt
  // "saltysalt", 1003 rounds) and the IV is 16 spaces. Only rows for the
  // SubHD host being contacted are read, and values are never logged.

  function sha1(bytes) {
    var h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    var length = bytes.length;
    var padded = bytes.slice();
    padded.push(0x80);
    while (padded.length % 64 !== 56) padded.push(0);
    var bits = length * 8;
    for (var shift = 56; shift >= 0; shift -= 8) {
      padded.push(shift >= 32 ? Math.floor(bits / Math.pow(2, shift)) & 255 : (bits >>> shift) & 255);
    }
    var w = new Array(80);
    for (var offset = 0; offset < padded.length; offset += 64) {
      for (var i = 0; i < 16; i += 1) {
        w[i] = (padded[offset + i * 4] << 24) | (padded[offset + i * 4 + 1] << 16) |
          (padded[offset + i * 4 + 2] << 8) | padded[offset + i * 4 + 3];
      }
      for (i = 16; i < 80; i += 1) {
        var x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
        w[i] = (x << 1) | (x >>> 31);
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
      for (i = 0; i < 80; i += 1) {
        var f, k;
        if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
        else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        var t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0;
      h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0;
    }
    var out = [];
    h.forEach(function (word) { out.push((word >>> 24) & 255, (word >>> 16) & 255, (word >>> 8) & 255, word & 255); });
    return out;
  }

  function hmacSha1(key, message) {
    if (key.length > 64) key = sha1(key);
    var inner = [], outer = [];
    for (var i = 0; i < 64; i += 1) {
      var byte = key[i] || 0;
      inner.push(byte ^ 0x36);
      outer.push(byte ^ 0x5c);
    }
    return sha1(outer.concat(sha1(inner.concat(message))));
  }

  function chromeKey(password) {
    // PBKDF2 output block 1; Chrome uses its first 16 bytes.
    var pass = utf8Bytes(password);
    var u = hmacSha1(pass, utf8Bytes("saltysalt").concat([0, 0, 0, 1]));
    var result = u.slice();
    for (var round = 1; round < 1003; round += 1) {
      u = hmacSha1(pass, u);
      for (var i = 0; i < result.length; i += 1) result[i] ^= u[i];
    }
    return result.slice(0, 16);
  }

  var AES_SBOX = null;
  var AES_INV_SBOX = null;
  function aesTables() {
    if (AES_SBOX) return;
    AES_SBOX = new Array(256);
    AES_INV_SBOX = new Array(256);
    var p = 1, q = 1;
    do {
      p = p ^ ((p << 1) & 255) ^ (p & 0x80 ? 0x1b : 0);
      q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255;
      if (q & 0x80) q ^= 0x09;
      var s = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
      s = (s ^ 0x63) & 255;
      AES_SBOX[p] = s;
      AES_INV_SBOX[s] = p;
    } while (p !== 1);
    AES_SBOX[0] = 0x63;
    AES_INV_SBOX[0x63] = 0;
  }

  function gmul(a, b) {
    var result = 0;
    while (b) {
      if (b & 1) result ^= a;
      a = (a << 1) ^ (a & 0x80 ? 0x11b : 0);
      b >>= 1;
    }
    return result;
  }

  function aes128DecryptCBC(key, iv, data) {
    aesTables();
    var w = key.slice();
    var rcon = 1;
    for (var i = 16; i < 176; i += 4) {
      var t = w.slice(i - 4, i);
      if (i % 16 === 0) {
        t = [AES_SBOX[t[1]] ^ rcon, AES_SBOX[t[2]], AES_SBOX[t[3]], AES_SBOX[t[0]]];
        rcon = gmul(rcon, 2);
      }
      for (var j = 0; j < 4; j += 1) w.push(w[i - 16 + j] ^ t[j]);
    }
    var out = [];
    var previous = iv;
    for (var block = 0; block < data.length; block += 16) {
      var input = data.slice(block, block + 16);
      var s = input.map(function (byte, index) { return byte ^ w[160 + index]; });
      for (var round = 9; round >= 0; round -= 1) {
        // Inverse ShiftRows and SubBytes.
        var shifted = new Array(16);
        for (var c = 0; c < 4; c += 1) {
          for (var r = 0; r < 4; r += 1) shifted[((c + r) % 4) * 4 + r] = AES_INV_SBOX[s[c * 4 + r]];
        }
        s = shifted.map(function (byte, index) { return byte ^ w[round * 16 + index]; });
        if (round > 0) {
          var mixed = new Array(16);
          for (c = 0; c < 4; c += 1) {
            var a0 = s[c * 4], a1 = s[c * 4 + 1], a2 = s[c * 4 + 2], a3 = s[c * 4 + 3];
            mixed[c * 4] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
            mixed[c * 4 + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
            mixed[c * 4 + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
            mixed[c * 4 + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
          }
          s = mixed;
        }
      }
      for (i = 0; i < 16; i += 1) out.push(s[i] ^ previous[i]);
      previous = input;
    }
    var pad = out[out.length - 1];
    if (!pad || pad > 16) throw new Error("bad padding");
    return out.slice(0, out.length - pad);
  }

  function utf8Bytes(text) {
    var encoded = unescape(encodeURIComponent(String(text)));
    var bytes = [];
    for (var i = 0; i < encoded.length; i += 1) bytes.push(encoded.charCodeAt(i));
    return bytes;
  }

  function hexBytes(hex) {
    var bytes = [];
    for (var i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.substr(i, 2), 16));
    return bytes;
  }

  function bytesText(bytes) {
    var text = "";
    bytes.forEach(function (byte) { text += String.fromCharCode(byte); });
    return decodeURIComponent(escape(text));
  }

  // Decrypts one Chrome cookie value (hex of encrypted_value). Chrome's
  // database version 24+ prefixes the plaintext with SHA-256(host_key).
  function decryptChromeCookie(key, encryptedHex, plainHex, dbVersion) {
    if (!encryptedHex) return bytesText(hexBytes(plainHex));
    var bytes = hexBytes(encryptedHex);
    if (String.fromCharCode(bytes[0], bytes[1], bytes[2]) !== "v10") throw new Error("unsupported cookie format");
    var spaces = [];
    for (var i = 0; i < 16; i += 1) spaces.push(32);
    var plain = aes128DecryptCBC(key, spaces, bytes.slice(3));
    if (dbVersion >= 24) plain = plain.slice(32);
    return bytesText(plain);
  }

  var CHROME_DIR = "/Library/Application Support/Google/Chrome";
  var chromeKeyCache = null;

  function sqliteURI(path, query) {
    return "file:" + encodeURI(path).replace(/\?/g, "%3F").replace(/#/g, "%23") + "?" + query;
  }

  var PRIVACY_DENIED = /authorization denied|operation not permitted|permission denied/i;

  // Reads SubHD rows from one Chrome cookie database. If the system refuses
  // to open it in place, query a private copy in the plugin's temp folder.
  async function chromeRows(path, host, tmp) {
    // immutable=1 reads the database even while Chrome holds its lock.
    var data = await queryChromeRows(sqliteURI(path, "immutable=1"), path, host);
    if (data.rows) return data;
    var copy = tmp + "/chrome-cookies.db";
    var copied = await utils.exec("/bin/sh", ["-c",
      'umask 077; /bin/cp "$1" "$2" || exit 1\n' +
      'for suffix in -wal -journal; do if [ -f "$1$suffix" ]; then /bin/cp "$1$suffix" "$2$suffix" || exit 1; fi; done',
      "subhd-copy", path, copy]);
    try {
      if (!copied || copied.status !== 0) {
        var reason = String((copied && copied.stderr) || "").trim().slice(0, 200);
        var error = new Error("无法读取 Chrome Cookie 数据库：" + (reason || data.error));
        error.privacy = PRIVACY_DENIED.test(reason + " " + data.error);
        throw error;
      }
      var fromCopy = await queryChromeRows(sqliteURI(copy, "mode=ro"), copy, host);
      if (fromCopy.rows) return fromCopy;
      var failure = new Error("无法读取 Chrome Cookie 数据库：" + fromCopy.error);
      failure.privacy = PRIVACY_DENIED.test(fromCopy.error + " " + data.error);
      throw failure;
    } finally {
      ["", "-wal", "-journal"].forEach(function (suffix) {
        if (file.exists(copy + suffix)) file.delete(copy + suffix);
      });
    }
  }

  function queryChromeRows(uri, path, host) {
    var hosts = [host, "." + host];
    var parent = host.replace(/^www\./, "");
    if (parent !== host) hosts.push(parent, "." + parent);
    var sql = "SELECT value FROM meta WHERE key='version';" +
      "SELECT name, hex(encrypted_value), hex(value), expires_utc FROM cookies WHERE host_key IN ('" +
      hosts.join("','") + "') ORDER BY length(host_key) DESC;";
    return utils.exec("/usr/bin/sqlite3", ["-init", "/dev/null", "-batch", "-noheader", "-separator", "\t", uri, sql]).then(function (result) {
      if (!result || result.status !== 0) {
        var reason = String((result && result.stderr) || "").trim().slice(0, 200);
        console.warn("SubHD 无法读取 Chrome Cookie 数据库 " + path + "：" + reason);
        return { error: reason };
      }
      var lines = String(result.stdout || "").split(/\r?\n/).filter(Boolean);
      var version = parseInt(lines.shift(), 10) || 0;
      return { version: version, rows: lines.map(function (line) { return line.split("\t"); }) };
    });
  }

  // IINA runs helpers without $HOME, so fall back to the account database.
  async function homeDirectory() {
    try {
      var resolved = String(utils.resolvePath("~") || "");
      if (/^\/(?:Users|var|private)\//.test(resolved) && resolved.indexOf("~") === -1) return resolved.replace(/\/+$/, "");
    } catch (_) { /* try the shell below */ }
    var result = await utils.exec("/bin/sh", ["-c",
      'if [ -n "$HOME" ]; then printf %s "$HOME"; else eval "printf %s ~$(/usr/bin/id -un)"; fi']);
    var home = result && result.status === 0 ? String(result.stdout || "").trim() : "";
    if (!/^\/[^\x00\n]+$/.test(home) || /~/.test(home)) throw new Error("无法确定用户目录");
    return home.replace(/\/+$/, "");
  }

  async function chromeCookies(site, tmp) {
    var host = /^https:\/\/([^/:?#]+)/i.exec(site)[1].toLowerCase();
    var home = await homeDirectory();
    // List cookie databases of the Default profile first, then "Profile N".
    // On failure, report what the system says so the cause is visible.
    var listing = await utils.exec("/bin/sh", ["-c",
      'found=0\n' +
      'for f in "$1"/Default/Cookies "$1"/Default/Network/Cookies "$1"/Profile\\ */Cookies "$1"/Profile\\ */Network/Cookies; do\n' +
      '  if [ -f "$f" ]; then printf "%s\\n" "$f"; found=1; fi\n' +
      'done\n' +
      'if [ "$found" = 0 ]; then /bin/ls -la "$1" >&2; exit 3; fi',
      "subhd-chrome", home + CHROME_DIR]);
    if (!listing || listing.status !== 0) {
      throw new Error("没有找到 Chrome 的 Cookie 数据库（" + home + CHROME_DIR + "）：" +
        String((listing && listing.stderr) || "").trim().slice(0, 300));
    }
    var paths = String(listing.stdout || "").split(/\n/).filter(Boolean);
    for (var index = 0; index < paths.length; index += 1) {
      var data = await chromeRows(paths[index], host, tmp);
      if (!data || !data.rows.length) continue;
      if (!chromeKeyCache) {
        // macOS asks the user once whether IINA may read this Keychain item.
        // Provide HOME so security finds the login keychain.
        var secret = await utils.exec("/bin/sh", ["-c",
          'HOME="$1" exec /usr/bin/security find-generic-password -w -s "Chrome Safe Storage"', "subhd-keychain", home]);
        if (!secret || secret.status !== 0) throw new Error("没有获得读取 Chrome 钥匙串项目的授权");
        chromeKeyCache = chromeKey(String(secret.stdout || "").replace(/\r?\n$/, ""));
      }
      // Chrome stores expiry as microseconds since 1601-01-01.
      var now = (Date.now() + 11644473600000) * 1000;
      var seen = {};
      var cookies = [];
      var skipped = 0;
      data.rows.forEach(function (row) {
        if (row.length < 4 || seen[row[0]]) return;
        var expires = Number(row[3]) || 0;
        if (expires && expires < now) return;
        try {
          var value = decryptChromeCookie(chromeKeyCache, row[1], row[2], data.version);
          if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(row[0]) && !/[\x00-\x1f\x7f;]/.test(value)) {
            seen[row[0]] = true;
            cookies.push({ name: row[0], value: value });
          }
        } catch (_) { skipped += 1; }
      });
      if (skipped) console.warn("SubHD 跳过了 " + skipped + " 个无法解密的 Chrome Cookie");
      if (cookies.length) return cookies;
    }
    console.warn("SubHD 没有在 Chrome 中找到 " + host + " 的 Cookie");
    return [];
  }

  // Chrome (when enabled) first, then the manually pasted cookie.
  async function sessionCookies(site, tmp) {
    var manual = userCookies();
    var result = { cookies: manual, source: manual.length ? "manual" : "", chromeTried: false };
    var enabled = preferences.get("chromeCookies");
    if (enabled !== true && enabled !== 1 && enabled !== "true") return result;
    result.chromeTried = true;
    try {
      var cookies = await chromeCookies(site, tmp);
      if (cookies.length) return { cookies: cookies, source: "chrome", chromeTried: true };
    } catch (error) {
      console.warn("SubHD 无法读取 Chrome Cookie：" + errorMessage(error));
      if (error && error.privacy) result.chromeBlocked = true;
    }
    return result;
  }

  function verificationMessage(session) {
    var page = absoluteURL(session.site, session.detailPath);
    if (session.cookieSource === "chrome") {
      return "SubHD 仍要求验证。Chrome 中的 SubHD 验证可能已过期，请在 Chrome 打开 " + page +
        " 点击“下载字幕文件”重新完成验证后重试。";
    }
    if (session.chromeBlocked && !session.cookies.length) {
      return "SubHD 要求验证，但 macOS 隐私保护阻止了 IINA 读取 Chrome 的 Cookie。" +
        "请在“系统设置 → 隐私与安全性 → 完全磁盘访问权限”中允许 IINA，重启 IINA 后重试。";
    }
    if (session.chromeTried && !session.cookies.length) {
      return "SubHD 要求验证，但没有从 Chrome 读到 SubHD 的 Cookie（可能未授权读取钥匙串，或尚未在 Chrome 中访问 SubHD）。" +
        "请在 Chrome 打开 " + page + " 点击“下载字幕文件”完成验证后重试。";
    }
    if (session.cookies.length) {
      return "SubHD 仍要求人机验证。插件设置中的 Cookie 可能已过期，或不是来自已完成验证的浏览器。" +
        "请在浏览器打开 " + absoluteURL(session.site, session.detailPath) + " 确认可以下载，再重新复制 Cookie。";
    }
    return "SubHD 现在要求人机验证（Cloudflare 验证或微信公众号验证）才能下载，插件无法自动完成。" +
      "请在浏览器打开 " + absoluteURL(session.site, session.detailPath) + " 点击“下载字幕文件”完成验证后重试，" +
      "或在插件设置中开启“从 Chrome 读取 SubHD 验证”。";
  }

  function jsonResponse(text) {
    try {
      var data = JSON.parse(text);
      if (data && typeof data === "object") return data;
    } catch (_) { /* report an actionable error below */ }
    throw new Error("SubHD 下载接口没有返回有效 JSON");
  }

  function subtitleID(html, path) {
    var button = /<button\b[^>]*\bdata-sid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/i.exec(html);
    var match = /^\/a\/([a-z0-9]+)$/i.exec(sitePath(path));
    var sid = button ? button[1] || button[2] || button[3] : match && match[1];
    if (!sid || !/^[a-z0-9]+$/i.test(sid)) throw new Error("SubHD 详情页没有有效的字幕 ID");
    return sid;
  }

  function validateDownloadURL(value) {
    var match = /^https:\/\/([^/:?#]+)(\/[^?#]*)(?:\?[^#]*)?$/i.exec(String(value || ""));
    if (!match || (!ALLOWED_HOSTS[match[1].toLowerCase()] &&
        !/^dl\.(?:subhd\.(?:tv|me|one|top|cc)|subhdtw\.com)$/i.test(match[1]))) {
      throw new Error("SubHD 返回了不受支持的下载域名");
    }
    var extension = /\.([a-z0-9]+)$/i.exec(match[2]);
    extension = extension ? extension[1].toLowerCase() : "";
    if (SUPPORTED_EXTENSIONS.concat(["zip", "rar", "7z"]).indexOf(extension) === -1) {
      throw new Error("SubHD 返回了不受支持的字幕文件格式");
    }
    return { url: value, extension: extension };
  }

  function validateSubtitle(path, extension) {
    var handle = file.handle(path, "read");
    if (!handle) throw new Error("无法读取下载的字幕文件");
    var bytes;
    try { bytes = handle.read(16384); } finally { handle.close(); }
    if (!bytes || !bytes.length) throw new Error("下载的字幕文件为空");
    var text = "";
    var step = bytes[0] === 255 && bytes[1] === 254 || bytes[0] === 254 && bytes[1] === 255 ? 2 : 1;
    for (var index = step === 2 ? 2 : 0; index < bytes.length; index += step) {
      var code = step === 1 ? bytes[index] : bytes[0] === 255
        ? bytes[index] + bytes[index + 1] * 256 : bytes[index] * 256 + bytes[index + 1];
      text += String.fromCharCode(code);
    }
    var valid = extension === "srt" ? /\d{1,3}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/m.test(text)
      : extension === "vtt" ? /WEBVTT/.test(text)
      : /\[(?:Script Info|Events)\]/i.test(text);
    if (!valid || /<(?:!doctype|html|body)\b/i.test(text)) {
      throw new Error("下载内容不是有效的 " + extension.toUpperCase() + " 字幕（可能是站点验证页）");
    }
  }

  function unpackSubtitle(session, path, extension, title) {
    if (SUPPORTED_EXTENSIONS.indexOf(extension) !== -1) {
      validateSubtitle(path, extension);
      return Promise.resolve([path]);
    }
    return execute("/usr/bin/bsdtar", ["-tf", path], "读取字幕压缩包").then(function (result) {
      var candidates = result.stdout.split(/\r?\n/).filter(function (name) {
        // Read a selected member to stdout; never extract archive paths to disk.
        return name && !/(?:^|\/)__MACOSX(?:\/|$)/.test(name) &&
          !/(?:^|\/)\._/.test(name) && !/[\r\n\x00]/.test(name) &&
          /\.(?:srt|ass|ssa|vtt)$/i.test(name);
      }).map(function (name) {
        var ext = /\.([a-z]+)$/i.exec(name)[1].toLowerCase();
        var score = scoreFilename(name, ext) + resultScore({ title: name }, title);
        var episode = episodeInfo(title);
        var candidateEpisode = episodeInfo(name);
        if (episode) score += candidateEpisode && candidateEpisode.season === episode.season &&
          candidateEpisode.episode === episode.episode ? 40 : -40;
        return { name: name, extension: ext, score: score };
      }).sort(function (left, right) { return right.score - left.score; });
      if (!candidates.length) throw new Error("压缩包中没有 SRT、ASS、SSA 或 VTT 字幕");
      function tryFile(index, lastError) {
        if (index >= Math.min(candidates.length, 8)) throw lastError || new Error("压缩包中没有可加载的中文字幕");
        var candidate = candidates[index];
        if (candidate.score < -10) return tryFile(index + 1, lastError);
        var target = session.root + "/" + safeFilename(candidate.name) + "." + candidate.extension;
        // bsdtar treats member arguments as patterns. Escape metacharacters,
        // including brackets common in Chinese filenames. Shell code is
        // constant; all paths are passed as positional arguments.
        var pattern = candidate.name.replace(/[\\*?\[\]]/g, "\\$&");
        return execute("/bin/sh", ["-c", 'ulimit -f 65536; exec /usr/bin/bsdtar -xOf "$1" -- "$2" > "$3"',
          "subhd-extract", path, pattern, target], "解压字幕").then(function () {
          validateSubtitle(target, candidate.extension);
          return [target];
        }).catch(function (error) { return tryFile(index + 1, error); });
      }
      return tryFile(0, null);
    });
  }

  function downloadVideoContext() {
    var url = String((iina.core.status || {}).url || "");
    var path = "";
    if (/^file:\/\//i.test(url)) {
      // IINA 1.5 removes percent encoding from core.status.url. Use mpv's
      // original local path so literal %, # and ? in filenames stay intact.
      var originalPath = String(iina.mpv.getString("path") || "");
      if (originalPath.charAt(0) === "/" && !/[\x00]/.test(originalPath) && !/\/$/.test(originalPath)) {
        path = originalPath;
      }
    }
    return {
      url: url,
      path: path,
      title: path ? path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "") : getVideoSearchName(),
    };
  }

  async function saveSubtitlesBesideVideo(paths, video, data) {
    if (!/^file:\/\//i.test(video.url)) return paths;
    try {
      if (!video.path) throw new Error("无法确定影片的本地文件路径");
      var stem = video.path.replace(/\.[^/.]+$/, "") + ".subhd." + subtitleID("", data.detailPath);
      var saved = [];
      for (var index = 0; index < paths.length; index += 1) {
        var extension = /\.(srt|ass|ssa|vtt)$/i.exec(paths[index]);
        if (!extension) throw new Error("无法确定字幕格式");
        var prefix = stem + (paths.length > 1 ? "." + (index + 1) : "");
        var target;
        for (var attempt = 0; attempt < 100; attempt += 1) {
          target = prefix + (attempt ? "." + attempt : "") + "." + extension[1].toLowerCase();
          // Reuse identical files, otherwise report a name collision. Noclobber
          // also protects files created between the existence check and open.
          // Copy bytes through a file descriptor; never interpolate filenames.
          var result = await utils.exec("/bin/sh", ["-c",
            'if [ -e "$2" ] || [ -L "$2" ]; then\n' +
            '  if [ ! -L "$2" ] && [ -f "$2" ] && /usr/bin/cmp -s "$1" "$2"; then exit 0; fi\n' +
            '  exit 2\n' +
            'fi\n' +
            'set -C\n' +
            'exec 3>"$2"\n' +
            'if /bin/cat "$1" >&3; then exit 0; fi\n' +
            '/bin/rm -f "$2"\n' +
            'exit 1',
            "subhd-save", paths[index], target]);
          if (result && result.status === 0) break;
          if (!result || result.status !== 2) {
            throw new Error(result && result.stderr ? result.stderr.trim().slice(0, 240) : "复制字幕文件失败");
          }
        }
        if (attempt === 100) throw new Error("字幕同名文件过多，无法自动保存");
        saved.push(target);
      }
      return saved;
    } catch (error) {
      console.warn("SubHD 无法将字幕保存到影片目录：" + errorMessage(error));
      if (String((iina.core.status || {}).url || "") === video.url) {
        iina.core.osd("字幕已下载，但无法保存到影片目录；本次仍使用临时字幕。");
      }
      return paths;
    }
  }

  // ---- Optional: let the user's own Chrome request the download link -----
  // Chrome opens the subtitle page in a background tab and runs the same
  // requests SubHD's own page script makes, with the user's verified session.
  // Nothing here solves or bypasses a check: if SubHD still asks for one,
  // the user is told to finish it in Chrome.

  var CHROME_APPLESCRIPT = [
    "on run argv",
    "  set detailURL to item 1 of argv",
    "  set siteURL to item 2 of argv",
    "  set prepareJS to item 3 of argv",
    "  set downJS to item 4 of argv",
    "  set fullJS to item 5 of argv",
    "  if application \"Google Chrome\" is not running then return \"{\\\"error\\\":\\\"chrome-not-running\\\"}\"",
    // Silent path: reuse a SubHD tab that is already open, without
    // switching tabs, windows or apps.
    "  tell application \"Google Chrome\"",
    "    repeat with w in windows",
    "      repeat with t in tabs of w",
    "        if (URL of t) starts with (siteURL & \"/\") and not (loading of t) then",
    "          return execute t javascript fullJS",
    "        end if",
    "      end repeat",
    "    end repeat",
    "  end tell",
    "  set downloaded to my openAndRun(detailURL, siteURL, prepareJS, downJS)",
    // Opening a tab can bring Chrome forward; hand focus back to IINA.
    "  try",
    "    tell application id \"com.colliderli.iina\" to activate",
    "  end try",
    "  return downloaded",
    "end run",
    "",
    "on openAndRun(detailURL, siteURL, prepareJS, downJS)",
    "  tell application \"Google Chrome\"",
    // With no Chrome window open, create one and minimize it at once; with
    // windows open, add the tab to one without making it the active tab.
    "    set createdWindow to false",
    "    if (count of windows) = 0 then",
    "      set w to make new window",
    "      set minimized of w to true",
    "      set createdWindow to true",
    "    else",
    "      set w to front window",
    "    end if",
    "    set previousIndex to active tab index of w",
    "    set t to make new tab at end of tabs of w with properties {URL:detailURL}",
    "    set tabID to id of t",
    "    set active tab index of w to previousIndex",
    "    try",
    "      delay 0.5",
    "      repeat 150 times",
    "        if not (loading of t) then exit repeat",
    "        delay 0.2",
    "      end repeat",
    "      set prepared to execute t javascript prepareJS",
    "      if prepared does not start with \"/down/\" then",
    "        if createdWindow then",
    "          close w",
    "        else",
    "          close t",
    "        end if",
    "        return prepared",
    "      end if",
    "      set URL of t to siteURL & prepared",
    "      delay 0.5",
    "      repeat 150 times",
    "        if not (loading of t) then exit repeat",
    "        delay 0.2",
    "      end repeat",
    "      set downloaded to execute t javascript downJS",
    "      if createdWindow then",
    "        close w",
    "      else",
    "        close t",
    "      end if",
    "      return downloaded",
    "    on error errMsg number errNum",
    "      try",
    "        if createdWindow then",
    "          close w",
    "        else",
    "          close (first tab of w whose id is tabID)",
    "        end if",
    "      end try",
    "      error errMsg number errNum",
    "    end try",
    "  end tell",
    "end openAndRun",
  ].join("\n");

  function chromePrepareScript(sid) {
    return "(function(){try{" +
      "var x=new XMLHttpRequest();x.open('POST','/api/sub/prepare-download',false);" +
      "x.setRequestHeader('Content-Type','application/json');x.send(JSON.stringify({sid:" + JSON.stringify(sid) + "}));" +
      "var d=JSON.parse(x.responseText);" +
      "if(d&&d.success===true&&/^\\/down\\/[A-Za-z0-9]+$/.test(d.url||''))return d.url;" +
      "return JSON.stringify({step:'prepare',status:x.status,body:d});" +
      "}catch(e){return JSON.stringify({error:'script',message:String(e)});}})()";
  }

  // Runs the whole sequence in an already open SubHD tab. The /down page is
  // requested too, as a visit to it is part of SubHD's normal flow.
  function chromeFullScript(sid) {
    return "(function(){try{" +
      "var x=new XMLHttpRequest();x.open('POST','/api/sub/prepare-download',false);" +
      "x.setRequestHeader('Content-Type','application/json');x.send(JSON.stringify({sid:" + JSON.stringify(sid) + "}));" +
      "var d=JSON.parse(x.responseText);" +
      "if(!(d&&d.success===true&&/^\\/down\\/[A-Za-z0-9]+$/.test(d.url||'')))" +
      "return JSON.stringify({step:'prepare',status:x.status,body:d});" +
      "var g=new XMLHttpRequest();g.open('GET',d.url,false);g.send();" +
      "var tz='';try{tz=Intl.DateTimeFormat().resolvedOptions().timeZone||'';}catch(e){}" +
      "var y=new XMLHttpRequest();y.open('POST','/api/sub/down',false);" +
      "y.setRequestHeader('Content-Type','application/json');" +
      "y.send(JSON.stringify({sid:" + JSON.stringify(sid) + ",turnstileToken:'',timeZone:tz}));" +
      "return JSON.stringify({step:'down',status:y.status,body:JSON.parse(y.responseText)});" +
      "}catch(e){return JSON.stringify({error:'script',message:String(e)});}})()";
  }

  function chromeDownScript(sid) {
    return "(function(){try{var tz='';try{tz=Intl.DateTimeFormat().resolvedOptions().timeZone||'';}catch(e){}" +
      "var x=new XMLHttpRequest();x.open('POST','/api/sub/down',false);" +
      "x.setRequestHeader('Content-Type','application/json');" +
      "x.send(JSON.stringify({sid:" + JSON.stringify(sid) + ",turnstileToken:'',timeZone:tz}));" +
      "return JSON.stringify({step:'down',status:x.status,body:JSON.parse(x.responseText)});" +
      "}catch(e){return JSON.stringify({error:'script',message:String(e)});}})()";
  }

  function chromeEnabled(key) {
    var value = preferences.get(key);
    return value === true || value === 1 || value === "true";
  }

  // Returns the download URL SubHD gave Chrome, or throws an Error whose
  // message tells the user what to do.
  async function chromeDownloadURL(site, detailPath, sid) {
    var result = await utils.exec("/usr/bin/osascript", ["-e", CHROME_APPLESCRIPT,
      absoluteURL(site, detailPath), site, chromePrepareScript(sid), chromeDownScript(sid), chromeFullScript(sid)]);
    var stderr = String((result && result.stderr) || "");
    if (!result || result.status !== 0) {
      if (/-1743|not authori[sz]ed|未获得授权|不允许/i.test(stderr)) {
        throw new Error("IINA 没有控制 Chrome 的权限。请在“系统设置 → 隐私与安全性 → 自动化”中允许 IINA 控制 Google Chrome。");
      }
      if (/JavaScript/i.test(stderr)) {
        throw new Error("Chrome 不允许执行脚本。请在 Chrome 菜单“显示 → 开发者”中勾选“允许 Apple 事件中的 JavaScript”。");
      }
      throw new Error("无法通过 Chrome 下载：" + stderr.trim().slice(0, 200));
    }
    var reply;
    try { reply = JSON.parse(String(result.stdout || "").trim()); } catch (_) {
      throw new Error("Chrome 返回了无法识别的结果");
    }
    if (reply.error === "chrome-not-running") throw new Error("Chrome 没有运行。请先打开 Chrome 再下载。");
    if (reply.error) throw new Error("Chrome 中的下载脚本出错：" + String(reply.message || "").slice(0, 200));
    var body = reply.body || {};
    if (body.turnstileRequired || body.wechatRequired || reply.status === 403) {
      var error = new Error("SubHD 要求在 Chrome 中重新验证。请在 Chrome 打开 " + absoluteURL(site, detailPath) +
        " 点击“下载字幕文件”完成验证后重试。");
      error.verification = true;
      throw error;
    }
    if (body.success !== true || body.pass !== true) throw new Error(body.msg || "SubHD 没有在 Chrome 中给出下载链接");
    return body.url;
  }

  function downloadAtSite(site, data, title) {
    var root = utils.resolvePath("@tmp/subhd-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10));
    if (!root) return Promise.reject(new Error("IINA 无法提供插件临时目录"));
    var session = { site: site, root: root, jar: root + "/cookies.txt", detailPath: data.detailPath, cookies: [] };
    var sid;
    var downPath;
    function cleanup() {
      ["cookies.txt", "prepare.json", "download.json", "detail.html", "down.html"].forEach(function (name) {
        var path = root + "/" + name;
        if (file.exists(path)) file.delete(path);
      });
    }
    var chromeError = null;
    return execute("/bin/mkdir", ["-m", "700", root], "创建字幕临时目录").then(function () {
      if (!chromeEnabled("chromeDownload")) return null;
      return Promise.resolve().then(function () {
        sid = subtitleID("", data.detailPath);
        return chromeDownloadURL(site, data.detailPath, sid);
      }).catch(function (error) {
        console.warn("SubHD 通过 Chrome 下载失败：" + errorMessage(error));
        chromeError = error;
        return null;
      });
    }).then(function (url) {
      if (url) return { url: url };
      return directDownloadURL();
    }).then(function (response) {
      var download = validateDownloadURL(response.url);
      var path = root + "/subhd-" + sid + "." + download.extension;
      return http.download(download.url, path, { headers: { "User-Agent": USER_AGENT } }).then(function () {
        return unpackSubtitle(session, path, download.extension, title);
      });
    }).then(function (paths) {
      cleanup();
      return paths;
    }, function (error) {
      cleanup();
      // Chrome's own message is the actionable one when it was the preferred path.
      if (chromeError && (chromeError.verification || error.verification)) throw chromeError;
      throw error;
    });

    function directDownloadURL() {
      return sessionCookies(site, root).then(function (found) {
        session.cookies = found.cookies;
        session.cookieSource = found.source;
        session.chromeTried = found.chromeTried;
        session.chromeBlocked = found.chromeBlocked;
        if (session.cookies.length) seedCookieJar(session);
        return sessionRequest(session, data.detailPath, "detail.html");
      }).then(function (html) {
        sid = subtitleID(html, data.detailPath);
        return sessionRequest(session, "/api/sub/prepare-download", "prepare.json", { sid: sid }, data.detailPath);
      }).then(function (text) {
        var response = jsonResponse(text);
        if (response.success !== true || !/^\/down\/[a-z0-9]+$/i.test(response.url || "")) {
          throw new Error(response.msg || "SubHD 无法准备字幕下载");
        }
        downPath = response.url;
        return sessionRequest(session, downPath, "down.html", null, data.detailPath);
      }).then(function () {
        return sessionRequest(session, "/api/sub/down", "download.json", { sid: sid, timeZone: browserTimeZone() }, downPath);
      }).then(function (text) {
        var response = jsonResponse(text);
        if (response.success !== true || response.pass !== true) {
          throw new Error(response.msg || "SubHD 下载验证未通过，请在浏览器中打开字幕详情页查看。");
        }
        return response;
      });
    }
  }

  async function downloadSubtitle(item) {
    var data = item.data;
    // Capture the target before any requests: playback can change mid-download.
    var video = downloadVideoContext();
    var sites = configuredSites();
    var source = normalizeSite(data.site);
    if (source) sites = [source].concat(sites.filter(function (site) { return site !== source; }));
    var errors = [];
    function trySite(index) {
      return downloadAtSite(sites[index], data, video.title).catch(function (error) {
        errors.push(sites[index] + "：" + errorMessage(error));
        console.warn(errors[errors.length - 1]);
        if (index + 1 < sites.length) return trySite(index + 1);
        throw new Error("SubHD 完整字幕下载失败。" + errors.join("；"));
      });
    }
    var paths = await trySite(0);
    return saveSubtitlesBesideVideo(paths, video, data);
  }

  async function search() {
    var title = getVideoSearchName();
    if (!title) {
      throw new Error("IINA 没有提供当前影片标题或文件名，无法搜索 SubHD。");
    }

    var queries = searchQueries(title);

    var sites = configuredSites();
    var errors = [];

    function searchSite(siteIndex) {
      if (siteIndex >= sites.length) {
        var details = errors.length ? errors[errors.length - 1] : "未知错误";
        throw new Error("SubHD 无法访问。请检查网络或插件偏好设置中的备用站点。" + details);
      }

      var site = sites[siteIndex];
      function tryQuery(queryIndex) {
        if (queryIndex >= queries.length) {
          return [];
        }
        return fetchSearchResults(site, queries[queryIndex]).then(function (records) {
          if (records.length) {
            records.sort(function (left, right) { return resultScore(right, title) - resultScore(left, title); });
            return records.map(function (record) {
              return subtitle.item(record);
            });
          }
          if (queryIndex + 1 < queries.length) {
            return tryQuery(queryIndex + 1);
          }
          return [];
        });
      }

      return tryQuery(0).then(
        function (items) {
          if (items.length || siteIndex + 1 >= sites.length) {
            return items;
          }
          return searchSite(siteIndex + 1);
        },
        function (error) {
          errors.push(site + "：" + errorMessage(error));
          console.warn(errors[errors.length - 1]);
          if (siteIndex + 1 < sites.length) {
            return searchSite(siteIndex + 1);
          }
          throw new Error(
            "SubHD 无法访问。请检查网络或插件偏好设置中的备用站点。" +
              errors[errors.length - 1]
          );
        }
      );
    }

    return searchSite(0);
  }

  subtitle.registerProvider(PROVIDER_ID, {
    search: search,
    description: function (item) {
      var data = item.data || {};
      var format = data.formats && data.formats.length ? data.formats.join(" / ") : "字幕文件";
      var downloads = data.downloads === null || data.downloads === undefined
        ? "SubHD"
        : "下载 " + data.downloads + " 次";
      return {
        name: data.title || "SubHD 字幕",
        left: (data.source ? data.source + " · " : "") + data.language + " · " + format,
        right: downloads,
      };
    },
    download: downloadSubtitle,
  });

  console.log("SubHD 中文字幕提供方已注册");
})();
