const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { runtime, nativeExec, card, SRT } = require('./runtime.cjs');

test('normal Cloudflare email protection does not block native search results', async t => {
  const app = runtime({ get: () => ({ statusCode: 200, text: card() +
    '<script src="/cdn-cgi/scripts/cloudflare-static/email-decode.min.js"></script>' +
    '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>' }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.equal(items.length, 1);
  const desc = app.provider.description(items[0]);
  assert.equal(desc.left, '中英双语 · SRT');
  assert.equal(desc.right, '下载 1234 次');
  assert.equal(app.calls[0].url, 'https://subhd.tv/search/Kill%20Bill%20Vol%202%202004');
});

test('a real challenge retries the mirror without changing saved preferences', async t => {
  const app = runtime({ preferences: { fallbackBaseURL: 'https://subhd.me' }, get: url => ({
    statusCode: 200, text: url.startsWith('https://subhd.tv') ? '<title>Just a moment...</title><div id="challenge-form"></div>' : card(),
  }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.equal(items[0].data.site, 'https://subhd.me');
  assert.equal(app.calls.filter(c => c.type === 'get').length, 2);
});

test('official badges and named groups appear before language and format in native rows', async t => {
  const app = runtime({ get: () => ({ statusCode: 200, text:
    card({ id: 'Official', source: '官方字幕' }) +
    card({ id: 'Group', group: 'CMCT字幕组' }) +
    card({ id: 'Both', source: '官方字幕', group: 'F.I.X字幕侠', groupURL: 'https://subhd.me/zu/28' }),
  }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.deepEqual(Array.from(items, item => app.provider.description(item).left), [
    '官方字幕 · 中英双语 · SRT',
    'CMCT字幕组 · 中英双语 · SRT',
    '官方字幕 · F.I.X字幕侠 · 中英双语 · SRT',
  ]);
  assert.equal(app.provider.description(items[1]).right, '下载 1234 次');
  assert.equal(app.calls.length, 1, 'source labels must not require detail-page requests');
});

test('other or missing sources stay visible without labels inferred from release titles', async t => {
  const app = runtime({ get: () => ({ statusCode: 200, text:
    card({ id: 'Other', title: 'Kill.Bill.Vol.2.2004.官方字幕.CMCT字幕组' }) +
    card({ id: 'Original', source: '原创翻译' }) +
    card({ id: 'Missing', source: '' }),
  }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.equal(items.length, 3);
  for (const item of items) assert.equal(app.provider.description(item).left, '中英双语 · SRT');
});

test('group names are decoded and external links cannot masquerade as SubHD groups', async t => {
  const app = runtime({ get: () => ({ statusCode: 200, text:
    card({ id: 'Named', group: '<strong>YYeTs</strong>&amp;字幕组', groupURL: '/zu/14' }) +
    card({ id: 'External', group: '官方字幕', groupURL: 'https://evil.example/zu/14' }) +
    card({ id: 'Uploader', group: '字幕组上传者', groupURL: '/u/14' }),
  }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.equal(app.provider.description(items[0]).left, 'YYeTs&字幕组 · 中英双语 · SRT');
  assert.equal(app.provider.description(items[1]).left, '中英双语 · SRT');
  assert.equal(app.provider.description(items[2]).left, '中英双语 · SRT');
});

test('clearing the backup site actually disables it and HTTP errors remain readable', async t => {
  const app = runtime({ get: () => Promise.reject({ statusCode: 503, reason: 'Service Unavailable' }) });
  t.after(app.cleanup);
  await assert.rejects(app.provider.search(), /HTTP 503 Service Unavailable/);
  assert.equal(app.calls.length, 1);
});

test('wrong volume and English-only rows are filtered or ranked below matching results', async t => {
  const app = runtime({ get: () => ({ statusCode: 200, text:
    card({ id: 'Vol1', title: 'Kill.Bill.Volume.1.2003' }) +
    card({ id: 'En', language: '英语', title: 'Kill.Bill.Vol.2.2004' }) + card(),
  }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.equal(items.length, 2);
  assert.equal(items[0].data.detailPath, '/a/Ab12');
});

test('all search pages are collected, deduplicated and ranked together', async t => {
  const links = (...pages) => pages.map(page => `<a class="page-link" href="/search/Kill%20Bill%20Vol%202%202004/${page}">${page}</a>`).join('');
  const app = runtime({ get: url => ({ statusCode: 200, text: url.endsWith('/3')
    ? card({ id: 'Third', title: 'Kill.Bill.Vol.2.2004', source: '官方字幕' }) + links(2, 3)
    : url.endsWith('/2') ? card({ id: 'Second', title: 'Kill.Bill.Vol.2.2004', group: 'CMCT字幕组' }) + card({ id: 'First', title: 'Kill.Bill.Vol.1.2003' }) + links(1, 2, 3)
    : card({ id: 'First', title: 'Kill.Bill.Vol.1.2003' }) + links(1, 2),
  }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.deepEqual(Array.from(items, item => item.data.detailPath), ['/a/Second', '/a/Third', '/a/First']);
  assert.equal(app.provider.description(items[1]).left, '官方字幕 · 中英双语 · SRT');
  assert.equal(app.calls.length, 3);
});

test('pagination continues past foreign-only pages and ignores unrelated or external links', async t => {
  const app = runtime({ get: url => ({ statusCode: 200, text: url.endsWith('/2') ? card() :
    card({ language: '西班牙语' }) +
    '<a class="page-link" href="https://evil.example/search/Kill%20Bill%20Vol%202%202004/2">2</a>' +
    '<a class="page-link" href="/search/Other/2">2</a>' +
    '<a class="page-link" href="/search/Kill%20Bill%20Vol%202%202004/1">1</a>' +
    '<a class="page-link" href="/search/Kill%20Bill%20Vol%202%202004/2">2</a>',
  }) });
  t.after(app.cleanup);
  assert.equal((await app.provider.search()).length, 1);
  assert.deepEqual(app.calls.map(call => call.url), [
    'https://subhd.tv/search/Kill%20Bill%20Vol%202%202004',
    'https://subhd.tv/search/Kill%20Bill%20Vol%202%202004/2',
  ]);
});

test('a later page failure retries the whole search at the configured mirror', async t => {
  const app = runtime({ preferences: { fallbackBaseURL: 'https://subhd.me' }, get: url => {
    if (url.startsWith('https://subhd.me')) return { statusCode: 200, text: card({ id: 'Mirror' }) };
    if (url.endsWith('/2')) return { statusCode: 503, text: '' };
    return { statusCode: 200, text: card() + '<a class="page-link" href="/search/Kill%20Bill%20Vol%202%202004/2">2</a>' };
  } });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.equal(items[0].data.detailPath, '/a/Mirror');
  assert.equal(app.calls.length, 3);
});

test('only explicit Chinese language metadata admits a row, regardless of its title or source', async t => {
  const app = runtime({ get: () => ({ statusCode: 200, text:
    card({ id: 'Spanish', language: '西班牙语', title: '中文字幕 Spanish.srt' }) +
    card({ id: 'English', language: 'English', title: '中文字幕 English.srt' }) +
    card({ id: 'OtherBilingual', language: '西班牙语 英语 双语', group: '中文字幕组' }) +
    card({ id: 'Unknown', language: '', source: '中文字幕' }) +
    card({ id: 'Missing', language: '英语' }).replace('text-truncate', 'missing-metadata') +
    card({ id: 'Simplified', language: '简体' }) +
    card({ id: 'Traditional', language: '繁體' }) +
    card({ id: 'Chinese', language: '中文' }) +
    card({ id: 'ChineseEnglish', language: 'Chinese English Bilingual' }) +
    card({ id: 'ChineseJapanese', language: '简体 日语 双语' }),
  }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.deepEqual(Array.from(items, item => item.data.detailPath), [
    '/a/Simplified', '/a/Traditional', '/a/Chinese', '/a/ChineseEnglish', '/a/ChineseJapanese',
  ]);
  assert.deepEqual(Array.from(items, item => item.data.language), [
    '简体中文', '繁体中文', '中文字幕', '中英双语', '简体中文',
  ]);
});

test('numeric titles keep their title number while the final release year drives ranking', async t => {
  for (const [name, query] of [
    ['Blade.Runner.2049.2017.1080p.mkv', 'Blade Runner 2049'],
    ['Blade_Runner_2049_2017_1080p_WEB-DL.mkv', 'Blade Runner 2049'],
    ['Blade Runner 2049 (2017) 1080p.mkv', 'Blade Runner 2049'],
    ['2001.A.Space.Odyssey.1968.1080p.mkv', '2001 A Space Odyssey'],
    ['Wonder.Woman.1984.2020.1080p.mkv', 'Wonder Woman 1984'],
    ['Blade.Runner.2049.1080p.mkv', 'Blade Runner 2049'],
    ['Class.of.1999.1080p.mkv', 'Class of 1999'],
    ['1917.1080p.mkv', '1917'],
  ]) {
    const app = runtime({ status: { url: 'file:///tmp/' + name }, get: () => ({ statusCode: 200, text:
      card({ id: 'TitleNumber', title: 'Blade.Runner.2049.2049' }) +
      card({ id: 'ReleaseYear', title: 'Blade.Runner.2049.2017' }),
    }) });
    t.after(app.cleanup);
    const items = await app.provider.search();
    assert.equal(decodeURIComponent(app.calls[0].url.split('/search/')[1]), query, name);
    if (name.includes('2049.2017')) assert.equal(items[0].data.detailPath, '/a/ReleaseYear');
  }
});

test('a full numeric movie title ranks above a related film released in the same year', async t => {
  const app = runtime({ status: { url: 'file:///tmp/Blade.Runner.2049.2017.1080p.mkv' }, get: () => ({ statusCode: 200, text:
    card({ id: 'Short', title: 'Blade.Runner.Black.Out.2022.2017' }) +
    card({ id: 'Original', title: 'Blade.Runner.1982' }) +
    card({ id: 'Movie', title: 'Blade.Runner.2049.2017' }),
  }) });
  t.after(app.cleanup);
  const items = await app.provider.search();
  assert.deepEqual(Array.from(items, item => item.data.detailPath), ['/a/Movie', '/a/Short', '/a/Original']);
  assert.equal(decodeURIComponent(app.calls[0].url.split('/search/')[1]), 'Blade Runner 2049');
});

test('ambiguous release years fall back to the title after a precise search returns nothing', async t => {
  const app = runtime({ get: url => ({ statusCode: 200, text: url.endsWith('/Kill%20Bill%20Vol%202') ? card() : '' }) });
  t.after(app.cleanup);
  assert.equal((await app.provider.search()).length, 1);
  assert.deepEqual(app.calls.map(call => decodeURIComponent(call.url.split('/search/')[1])), ['Kill Bill Vol 2 2004', 'Kill Bill Vol 2']);
});

test('RM4K releases search clean titles and retain the release year for ranking', async t => {
  for (const [name, query] of [
    ['The Pianist (2002) RM4K (1080p BluRay x265 10bit Tigole).mkv', 'The Pianist'],
    ['The.Pianist.2002.rm4k.1080p.BluRay.x265.mkv', 'The Pianist 2002'],
    ['The_Pianist_2002_Rm4K_1080p_BluRay_x265.mkv', 'The Pianist 2002'],
  ]) {
    const app = runtime({ videoName: name, get: url => ({ statusCode: 200, text:
      decodeURIComponent(url.split('/search/')[1]) === query
        ? card({ id: 'WrongYear', title: 'The.Pianist.2023.BluRay' }) +
          card({ id: 'Movie', title: 'The.Pianist.2002.BluRay' }) : '',
    }) });
    t.after(app.cleanup);
    const items = await app.provider.search();
    assert.deepEqual(app.calls.map(call => decodeURIComponent(call.url.split('/search/')[1])), [query], name);
    assert.deepEqual(Array.from(items, item => item.data.detailPath), ['/a/Movie', '/a/WrongYear'], name);
  }
});

test('RM4K is removed from cleaned fallback queries but not from longer title words', async t => {
  const app = runtime({ videoName: 'The Pianist (2002) RM4K (1080p BluRay x265 10bit Tigole).mkv' });
  t.after(app.cleanup);
  await app.provider.search();
  assert.deepEqual(app.calls.map(call => decodeURIComponent(call.url.split('/search/')[1])), [
    'The Pianist',
    'The Pianist (2002) ( 10bit Tigole)',
    'The Pianist (2002) RM4K (1080p BluRay x265 10bit Tigole)',
  ]);

  const titleWord = runtime({ videoName: 'RM4King.2002.1080p.mkv', get: () => ({ statusCode: 200, text: card() }) });
  t.after(titleWord.cleanup);
  await titleWord.provider.search();
  assert.equal(decodeURIComponent(titleWord.calls[0].url.split('/search/')[1]), 'RM4King 2002');
});

test('episode identifiers and numeric movie titles survive filename cleanup', async t => {
  for (const [name, query] of [['Show.Name.S02E03.1080p.WEB-DL.mkv', 'Show Name S02E03'], ['1917.2019.1080p.mkv', '1917']]) {
    const app = runtime({ status: { url: 'file:///tmp/' + name }, get: () => ({ statusCode: 200, text: card() }) });
    t.after(app.cleanup);
    await app.provider.search();
    assert.equal(decodeURIComponent(app.calls[0].url.split('/search/')[1]), query);
  }
});

test('a release group and UHD tags do not hide the movie title', async t => {
  const name = '[Anime Land] Nameless Gangster - Rules of the Time (2012) (UHD BDRip 1080p AV1 HDR10 EAC3) KOREAN [A2925789].mkv';
  const query = 'Nameless Gangster - Rules of the Time';
  const app = runtime({ videoName: name, get: url => ({ statusCode: 200, text:
    decodeURIComponent(url.split('/search/')[1]) === query ? card() : '' }) });
  t.after(app.cleanup);
  assert.equal((await app.provider.search()).length, 1);
  assert.deepEqual(app.calls.map(call => decodeURIComponent(call.url.split('/search/')[1])), ['[Anime Land] ' + query, query]);
});

test('bracketed titles, bracketed years and episodes produce clean queries', async t => {
  for (const [name, expected] of [
    ['[REC].2007.1080p.mkv', '[REC] 2007'],
    ['Movie (2012) (Extended 1080p).mkv', 'Movie'],
    ['Movie.2012.UHD.BluRay.2160p.mkv', 'Movie 2012'],
    ['[Group] Show S01E02 1080p.mkv', 'Show S01E02'],
  ]) {
    const app = runtime({ videoName: name });
    t.after(app.cleanup);
    await app.provider.search();
    const queries = app.calls.map(call => decodeURIComponent(call.url.split('/search/')[1]));
    assert.ok(queries.slice(0, 2).includes(expected), name + ': ' + queries.join(' | '));
  }
});

test('a bracketed title is never reduced to a bare number', async t => {
  for (const [name, expected] of [
    ['[REC].2007.1080p.mkv', ['[REC] 2007', '[REC]', '[REC].2007.1080p']],
    ['[REC] 2 (2009) 1080p.mkv', ['[REC] 2', '[REC] 2 (2009)', '[REC] 2 (2009) 1080p']],
  ]) {
    const app = runtime({ videoName: name });
    t.after(app.cleanup);
    await app.provider.search();
    assert.deepEqual(app.calls.map(call => decodeURIComponent(call.url.split('/search/')[1])), expected);
  }
});

test('search terms stay within SubHD\'s 100 character limit, beyond which it returns 404', async t => {
  for (const title of ['Long Movie Name '.repeat(12), 'a'.repeat(99) + '😀'.repeat(10)]) {
    const app = runtime({ status: { url: 'https://example.com/v', title }, get: url =>
      decodeURIComponent(url.split('/search/')[1]).length > 100
        ? Promise.reject({ statusCode: 404, reason: 'not found' }) : { statusCode: 200, text: '' } });
    t.after(app.cleanup);
    assert.equal((await app.provider.search()).length, 0);
    assert.ok(app.calls.length > 0);
  }
});

test('missing video information rejects asynchronously as required by IINA', async t => {
  const app = runtime({ status: { url: '', title: '' } });
  t.after(app.cleanup);
  await assert.rejects(app.provider.search(), /当前影片标题/);
});

const item = { data: { site: 'https://subhd.tv', detailPath: '/a/Ab12' } };

test('downloads go only through Chrome, and the saved subtitle outlives the temporary files', async t => {
  const app = runtime();
  t.after(app.cleanup);
  const paths = await app.provider.download(item);
  assert.equal(paths[0], app.videoPath.replace(/\.[^.]+$/, '.subhd.Ab12.srt'));
  assert.equal(fs.readFileSync(paths[0], 'utf8'), SRT);
  const chrome = app.calls.filter(c => c.binary === '/usr/bin/osascript');
  assert.equal(chrome.length, 1);
  assert.deepEqual(chrome[0].args.slice(2, 4), ['https://subhd.tv/a/Ab12', 'https://subhd.tv']);
  assert.ok(!app.calls.some(c => c.binary === '/usr/bin/curl' || c.binary === '/usr/bin/sqlite3'));
  const download = app.calls.find(c => c.type === 'download');
  // Simulate IINA clearing the plugin's temporary folder on exit.
  fs.rmSync(path.dirname(download.dest), { recursive: true });
  assert.equal(fs.readFileSync(paths[0], 'utf8'), SRT);
  assert.equal(app.calls.filter(c => c.type === 'osd').length, 0);
});

test('all supported subtitle formats are saved beside the video without re-encoding', async t => {
  for (const [extension, text] of [
    ['srt', SRT], ['ass', '[Script Info]\nTitle: 中文字幕\n[Events]\n'],
    ['ssa', '[Script Info]\nTitle: 中文字幕\n[Events]\n'], ['vtt', 'WEBVTT\n\n00:01.000 --> 00:03.000\n中文字幕\n'],
  ]) {
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    const app = runtime({ contents: bytes, downloadURL: `https://dl.subhd.me/subtitle.${extension}` });
    t.after(app.cleanup);
    const paths = await app.provider.download(item);
    assert.equal(path.dirname(paths[0]), path.dirname(app.videoPath));
    assert.equal(path.extname(paths[0]), '.' + extension);
    assert.deepEqual(fs.readFileSync(paths[0]), bytes);
  }
});

test('saving uses the original path even when IINA exposes a decoded URL with special characters', async t => {
  const app = runtime({ videoName: "电影 [1999] #100%20? $(echo injected) ' ` ;.mkv" });
  t.after(app.cleanup);
  app.iina.core.status.url = 'file://' + app.videoPath;
  app.iina.mpv.getString = key => key === 'path' ? app.videoPath : null;
  const paths = await app.provider.download(item);
  assert.equal(paths[0], app.videoPath.replace(/\.mkv$/, '.subhd.Ab12.srt'));
  assert.equal(fs.readFileSync(paths[0], 'utf8'), SRT);
  assert.deepEqual(fs.readdirSync(path.dirname(app.videoPath)).sort(), [path.basename(app.videoPath), path.basename(paths[0])].sort());
});

test('different existing subtitles are preserved and identical downloads reuse the saved file', async t => {
  const app = runtime();
  t.after(app.cleanup);
  const ordinary = app.videoPath.replace(/\.[^.]+$/, '.srt');
  const existing = app.videoPath.replace(/\.[^.]+$/, '.subhd.Ab12.srt');
  const original = SRT.replace('中文字幕', '已有字幕');
  fs.writeFileSync(ordinary, original);
  fs.writeFileSync(existing, original);
  const [first] = await app.provider.download(item);
  assert.equal(first, existing.replace(/\.srt$/, '.1.srt'));
  assert.equal(fs.readFileSync(first, 'utf8'), SRT);
  assert.equal(fs.readFileSync(ordinary, 'utf8'), original);
  assert.equal(fs.readFileSync(existing, 'utf8'), original);
  const [second] = await app.provider.download(item);
  assert.equal(second, first);
  assert.equal(fs.readdirSync(path.dirname(app.videoPath)).filter(name => name.endsWith('.srt')).length, 3);
});

test('existing symlinks and directories are skipped without modifying their targets', async t => {
  const app = runtime();
  t.after(app.cleanup);
  const existing = app.videoPath.replace(/\.[^.]+$/, '.subhd.Ab12.srt');
  const linked = path.join(app.root, 'user-subtitle.srt');
  fs.writeFileSync(linked, SRT);
  fs.symlinkSync(linked, existing);
  const directory = existing.replace(/\.srt$/, '.1.srt');
  fs.mkdirSync(directory);
  const [saved] = await app.provider.download(item);
  assert.equal(saved, existing.replace(/\.srt$/, '.2.srt'));
  assert.equal(fs.lstatSync(existing).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(linked, 'utf8'), SRT);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('a read-only movie directory warns and retains the temporary subtitle without retrying a mirror', async t => {
  if (process.getuid() === 0) return t.skip('root can write through directory permissions');
  const app = runtime({ preferences: { fallbackBaseURL: 'https://subhd.me' } });
  const directory = path.dirname(app.videoPath);
  t.after(() => { fs.chmodSync(directory, 0o755); app.cleanup(); });
  fs.chmodSync(directory, 0o555);
  const [temporary] = await app.provider.download(item);
  assert.notEqual(path.dirname(temporary), directory);
  assert.equal(fs.readFileSync(temporary, 'utf8'), SRT);
  assert.deepEqual(fs.readdirSync(directory), [path.basename(app.videoPath)]);
  assert.equal(app.calls.filter(c => c.binary === '/usr/bin/osascript').length, 1);
  assert.match(app.calls.find(c => c.type === 'osd').message, /无法保存到影片目录/);
});

test('online videos keep temporary subtitles without trying to save beside a URL', async t => {
  const app = runtime({ status: { url: 'https://example.com/movie.mp4', title: 'Movie' } });
  t.after(app.cleanup);
  app.iina.mpv.getString = () => { throw new Error('online videos have no local movie path'); };
  const [temporary] = await app.provider.download(item);
  assert.equal(fs.readFileSync(temporary, 'utf8'), SRT);
  assert.equal(app.calls.some(c => c.args && c.args[3] === 'subhd-save'), false);
  assert.equal(app.calls.filter(c => c.type === 'osd').length, 0);
});

test('HTML disguised as a subtitle is rejected', async t => {
  const app = runtime({ contents: '<!DOCTYPE html><html>Verify your request</html>' });
  t.after(app.cleanup);
  await assert.rejects(app.provider.download(item), /不是有效的 SRT/);
});

test('a verification gate in Chrome explains how to finish it there', async t => {
  for (const reply of [
    { step: 'down', status: 403, body: { success: false, msg: 'forbidden' } },
    { step: 'down', status: 200, body: { success: false, pass: false, turnstileRequired: true } },
    { step: 'down', status: 200, body: { success: false, pass: false, wechatRequired: true } },
  ]) {
    const app = runtime({ chromeReply: reply });
    t.after(app.cleanup);
    await assert.rejects(app.provider.download(item), error => {
      assert.match(error.message, /在 Chrome 中重新验证/);
      assert.match(error.message, /https:\/\/subhd\.tv\/a\/Ab12/);
      return true;
    });
    assert.equal(app.calls.filter(c => c.type === 'download').length, 0);
  }
});

test('a refused download in Chrome reports SubHD\'s own message', async t => {
  const app = runtime({ chromeReply: { step: 'down', status: 200, body: { success: false, msg: '字幕不存在' } } });
  t.after(app.cleanup);
  await assert.rejects(app.provider.download(item), /字幕不存在/);
});

test('download URL cannot send requests to arbitrary hosts or downgrade HTTPS', async t => {
  for (const url of ['https://evil.example/file.srt', 'http://dl.subhd.me/file.srt', 'https://dl.subhd.me@evil.example/file.srt']) {
    const app = runtime({ downloadURL: url });
    t.after(app.cleanup);
    await assert.rejects(app.provider.download(item), /不受支持的下载域名/);
    assert.equal(app.calls.filter(c => c.type === 'download').length, 0);
  }
});

test('download accepts SubHD regional download hosts such as dlus.subhd.me', async t => {
  const app = runtime({ downloadURL: 'https://dlus.subhd.me/2026/12/subtitle.srt?e=1&s=abc' });
  t.after(app.cleanup);
  await app.provider.download(item);
  assert.equal(app.calls.find(c => c.type === 'download').url, 'https://dlus.subhd.me/2026/12/subtitle.srt?e=1&s=abc');
  for (const url of ['https://dlus.evil.example/file.srt', 'https://dlxx.subhd.me/file.srt']) {
    const bad = runtime({ downloadURL: url });
    t.after(bad.cleanup);
    await assert.rejects(bad.provider.download(item), /不受支持的下载域名/);
  }
});

test('compressed subtitles keep original bytes and handle brackets and shell punctuation safely', async t => {
  const app = runtime({ downloadURL: 'https://dl.subhd.me/sample.zip' });
  t.after(app.cleanup);
  const source = path.join(app.root, 'source');
  fs.mkdirSync(source);
  const name = '[简体] movie $(echo injected).chs.srt';
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(SRT, 'utf16le')]);
  fs.writeFileSync(path.join(source, name), bytes);
  fs.writeFileSync(path.join(source, 'movie.eng.srt'), SRT.replace('中文字幕', 'English'));
  const archive = path.join(app.root, 'sample.zip');
  const packed = await nativeExec('/usr/bin/bsdtar', ['--format', 'zip', '-cf', archive, '-C', source, '.']);
  assert.equal(packed.status, 0);
  app.iina.http.download = async (_, dest) => fs.copyFileSync(archive, dest);
  const paths = await app.provider.download(item);
  assert.equal(paths.length, 2);
  assert.equal(path.basename(paths[0]), path.basename(app.videoPath).replace(/\.[^.]+$/, '.subhd.Ab12.简体.chs.srt'));
  assert.equal(path.basename(paths[1]), path.basename(app.videoPath).replace(/\.[^.]+$/, '.subhd.Ab12.eng.srt'));
  assert.deepEqual(fs.readFileSync(paths[0]), bytes);
  assert.equal(fs.readFileSync(paths[1], 'utf8'), SRT.replace('中文字幕', 'English'));
  assert.equal(fs.readdirSync(path.dirname(paths[0])).filter(name => name.endsWith('.srt')).length, 2);
});

test('every valid subtitle in an archive is loaded, bilingual Chinese first, and invalid members are skipped', async t => {
  const app = runtime({ videoName: 'Proxies (2026) 1080p H265 HDR10 iTA EnG Spa AC3 Sub iTA EnG Spa-MIRCrew.mkv',
    downloadURL: 'https://dlus.subhd.me/2026/12/pack.7z' });
  t.after(app.cleanup);
  const source = path.join(app.root, 'pack');
  fs.mkdirSync(source);
  const base = 'En.Nombre.De.Otro.2026.1080p.WEBRip.5.1-WORLD';
  const ass = '[Script Info]\nTitle: x\n[Events]\n';
  const members = { '.srt': SRT, '-Spa.srt': SRT, '-Cht.srt': SRT, '-Chs.srt': SRT,
    '.Chs&Spa.ass': ass, '.Chs&Eng.ass': ass, '.Cht&Eng.ass': ass, '.Cht&Spa.ass': ass };
  for (const [suffix, text] of Object.entries(members)) fs.writeFileSync(path.join(source, base + suffix), text);
  fs.writeFileSync(path.join(source, 'broken.srt'), '<html>not a subtitle</html>');
  const archive = path.join(app.root, 'pack.7z');
  assert.equal((await nativeExec('/usr/bin/bsdtar', ['--format', '7zip', '-cf', archive, '-C', source, '.'])).status, 0);
  app.iina.http.download = async (_, dest) => fs.copyFileSync(archive, dest);
  const paths = await app.provider.download(item);
  assert.equal(paths.length, 8);
  const stem = app.videoPath.replace(/\.mkv$/, '.subhd.Ab12');
  // The Chinese-English bilingual file is the default track. Language markers from the
  // original names are kept; the file without one gets a number.
  const stemName = path.basename(app.videoPath, '.mkv') + '.subhd.Ab12.';
  assert.equal(path.basename(paths[0]), stemName + 'Chs&Eng.ass');
  assert.deepEqual([...paths].map(p => path.basename(p).slice(stemName.length).replace(/^\d+\.srt$/, 'N.srt')).sort(), [
    'Chs&Eng.ass', 'Chs&Spa.ass', 'Chs.srt', 'Cht&Eng.ass', 'Cht&Spa.ass', 'Cht.srt', 'N.srt', 'Spa.srt']);
  assert.equal(app.calls.filter(c => c.args && c.args[2] === 'subhd-extract').length, 9);
});

test('archive episode matching compares season and episode numbers across separators and padding', async t => {
  for (const [video, member] of [
    ['Show.S01.E02.1080p.mkv', 'Show.S01E02.chs.srt'],
    ['Show.S01E02.1080p.mkv', 'Show.S1-E2.chs.srt'],
    ['Show.S1 E2.1080p.mkv', 'Show.S01_E002.chs.srt'],
  ]) {
    const app = runtime({ videoName: video, downloadURL: 'https://dl.subhd.me/episodes.zip' });
    t.after(app.cleanup);
    const source = path.join(app.root, 'episodes');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'Show.S01E01.chs.srt'), SRT.replace('中文字幕', '错误集数'));
    fs.writeFileSync(path.join(source, 'Show.S02E02.chs.srt'), SRT.replace('中文字幕', '错误季数'));
    fs.writeFileSync(path.join(source, member), SRT);
    const archive = path.join(app.root, 'episodes.zip');
    assert.equal((await nativeExec('/usr/bin/bsdtar', ['--format', 'zip', '-cf', archive, '-C', source, '.'])).status, 0);
    app.iina.http.download = async (_, dest) => fs.copyFileSync(archive, dest);
    const paths = await app.provider.download(item);
    assert.equal(fs.readFileSync(paths[0], 'utf8'), SRT, video + ' -> ' + member);
  }
});

test('an archive containing only another episode is still rejected', async t => {
  const app = runtime({ videoName: 'Show.S01.E02.1080p.mkv', downloadURL: 'https://dl.subhd.me/episodes.zip' });
  t.after(app.cleanup);
  const source = path.join(app.root, 'episodes');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'Show.S01E01.chs.srt'), SRT);
  const archive = path.join(app.root, 'episodes.zip');
  assert.equal((await nativeExec('/usr/bin/bsdtar', ['--format', 'zip', '-cf', archive, '-C', source, '.'])).status, 0);
  app.iina.http.download = async (_, dest) => fs.copyFileSync(archive, dest);
  await assert.rejects(app.provider.download(item), /没有可加载的字幕/);
});

test('switching movies mid-download keeps archive matching and saving tied to the original video', async t => {
  const app = runtime({ videoName: 'Show.S01E02.mkv', downloadURL: 'https://dl.subhd.me/episodes.zip' });
  t.after(app.cleanup);
  const source = path.join(app.root, 'episodes');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'Show.S01E02.chs.srt'), SRT);
  fs.writeFileSync(path.join(source, 'Show.S01E03.chs.srt'), SRT.replace('中文字幕', '另一集字幕'));
  const archive = path.join(app.root, 'episodes.zip');
  assert.equal((await nativeExec('/usr/bin/bsdtar', ['--format', 'zip', '-cf', archive, '-C', source, '.'])).status, 0);
  const nextVideo = path.join(path.dirname(app.videoPath), 'Show.S01E03.mkv');
  app.iina.http.download = async (_, dest) => {
    fs.copyFileSync(archive, dest);
    app.iina.core.status.url = pathToFileURL(nextVideo).href;
  };
  const [saved] = await app.provider.download(item);
  assert.equal(saved, app.videoPath.replace(/\.mkv$/, '.subhd.Ab12.chs.srt'));
  assert.equal(fs.readFileSync(saved, 'utf8'), SRT);
  assert.equal(fs.existsSync(nextVideo.replace(/\.mkv$/, '.subhd.Ab12.chs.srt')), false);
});

test('two subtitles with the same language marker do not overwrite each other', async t => {
  const app = runtime({ downloadURL: 'https://dl.subhd.me/pack.zip' });
  t.after(app.cleanup);
  const source = path.join(app.root, 'pack');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'A.Movie.chs.srt'), SRT);
  fs.writeFileSync(path.join(source, 'B.Movie.chs.srt'), SRT.replace('中文字幕', '另一版'));
  const archive = path.join(app.root, 'pack.zip');
  assert.equal((await nativeExec('/usr/bin/bsdtar', ['--format', 'zip', '-cf', archive, '-C', source, '.'])).status, 0);
  app.iina.http.download = async (_, dest) => fs.copyFileSync(archive, dest);
  const paths = await app.provider.download(item);
  assert.equal(new Set(paths).size, 2);
  assert.deepEqual([...paths].map(p => fs.readFileSync(p, 'utf8')).sort(), [SRT, SRT.replace('中文字幕', '另一版')].sort());
  assert.ok(paths.every(p => /\.subhd\.Ab12\.chs(?:\.2)?\.srt$/.test(p)));
});

test('language markers come from after the title, so title words are not mistaken for languages', async t => {
  const app = runtime({ videoName: 'The.Italian.Job.2003.1080p.mkv', downloadURL: 'https://dl.subhd.me/pack.zip' });
  t.after(app.cleanup);
  const source = path.join(app.root, 'pack');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'The.Italian.Job.2003.chs.srt'), SRT);
  fs.writeFileSync(path.join(source, 'The.Italian.Job.2003.zh-TW.srt'), SRT.replace('中文字幕', '繁體'));
  fs.writeFileSync(path.join(source, '[中英双语]The Italian Job.srt'), SRT.replace('中文字幕', '中英'));
  const archive = path.join(app.root, 'pack.zip');
  assert.equal((await nativeExec('/usr/bin/bsdtar', ['--format', 'zip', '-cf', archive, '-C', source, '.'])).status, 0);
  app.iina.http.download = async (_, dest) => fs.copyFileSync(archive, dest);
  const paths = await app.provider.download(item);
  assert.deepEqual([...paths].map(p => path.basename(p).replace('The.Italian.Job.2003.1080p.subhd.Ab12.', '')).sort(),
    ['chs.srt', 'zh-TW.srt', '中英双语.srt']);
});

test('preferences page declares UTF-8 so IINA does not render Chinese text as mojibake', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'preferences.html'), 'utf8');
  assert.match(html.slice(0, 1024), /<meta\s+charset=["']?utf-8["']?/i);
});

function osascriptExec(app, reply) {
  const original = app.iina.utils.exec;
  const seen = [];
  app.iina.utils.exec = async (binary, args) => {
    if (binary === '/usr/bin/osascript') {
      seen.push(Array.from(args));
      return typeof reply === 'function' ? reply(args) : { status: 0, stdout: JSON.stringify(reply) + '\n', stderr: '' };
    }
    return original(binary, args);
  };
  return seen;
}

test('Chrome download reuses an open SubHD tab and hands focus back to IINA', async t => {
  const app = runtime();
  t.after(app.cleanup);
  const seen = osascriptExec(app, { step: 'down', status: 200, body: { success: true, pass: true, url: 'https://dl.subhd.tv/x/subtitle.srt' } });
  const paths = await app.provider.download(item);
  assert.equal(fs.readFileSync(paths[0], 'utf8'), SRT);
  assert.equal(seen.length, 1);
  assert.match(seen[0][1], /starts with \(siteURL & "\/"\)/);
  assert.match(seen[0][1], /com\.colliderli\.iina" to activate/);
  assert.equal(app.calls.find(c => c.type === 'download').url, 'https://dl.subhd.tv/x/subtitle.srt');
});

test('the scripts run in Chrome make the same requests as SubHD\'s page', async t => {
  const vm = require('node:vm');
  const app = runtime();
  t.after(app.cleanup);
  const seen = osascriptExec(app, { error: 'chrome-not-running' });
  await assert.rejects(app.provider.download(item), /Chrome 没有运行/);
  const [prepareJS, downJS, fullJS] = seen[0].slice(4, 7);
  const requests = [];
  const sandbox = (responses) => ({
    JSON, Intl,
    XMLHttpRequest: class {
      open(method, url, async) { this.request = { method, url, async }; }
      setRequestHeader(name, value) { this.request.type = value; }
      send(body) { this.request.body = body; requests.push(this.request); this.status = 200; this.responseText = JSON.stringify(responses.shift()); }
    },
  });
  assert.equal(vm.runInNewContext(prepareJS, sandbox([{ success: true, url: '/down/Ab12' }])), '/down/Ab12');
  const denied = JSON.parse(vm.runInNewContext(prepareJS, sandbox([{ success: false, msg: 'no' }])));
  assert.equal(denied.step, 'prepare');
  const down = JSON.parse(vm.runInNewContext(downJS, sandbox([{ success: true, pass: true, url: 'https://dl.subhd.tv/a.srt' }])));
  assert.equal(down.body.url, 'https://dl.subhd.tv/a.srt');
  assert.deepEqual(requests.map(r => [r.method, r.url, r.async]), [
    ['POST', '/api/sub/prepare-download', false], ['POST', '/api/sub/prepare-download', false], ['POST', '/api/sub/down', false]]);
  assert.deepEqual(JSON.parse(requests[0].body), { sid: 'Ab12' });
  const full = JSON.parse(vm.runInNewContext(fullJS, sandbox([{ success: true, url: '/down/Ab12' }, '<html>', { success: true, pass: true, url: 'https://dl.subhd.tv/b.srt' }])));
  assert.equal(full.body.url, 'https://dl.subhd.tv/b.srt');
  assert.deepEqual(requests.slice(3).map(r => [r.method, r.url, r.async]), [
    ['POST', '/api/sub/prepare-download', false], ['GET', '/down/Ab12', false], ['POST', '/api/sub/down', false]]);
  assert.equal(JSON.parse(requests[5].body).sid, 'Ab12');
  const body = JSON.parse(requests[2].body);
  assert.equal(body.sid, 'Ab12');
  assert.equal(body.turnstileToken, '');
  assert.equal(typeof body.timeZone, 'string');
});

test('Chrome setup problems are reported with how to fix them, and nothing else is tried', async t => {
  for (const [reply, pattern] of [
    [() => ({ status: 1, stdout: '', stderr: 'execution error: Not authorized to send Apple events to Google Chrome. (-1743)' }), /自动化/],
    [() => ({ status: 1, stdout: '', stderr: 'execution error: Google Chrome got an error: Executing JavaScript through AppleScript is turned off. (12)' }), /允许 Apple 事件中的 JavaScript/],
    [{ error: 'chrome-not-running' }, /Chrome 没有运行/],
  ]) {
    const app = runtime();
    t.after(app.cleanup);
    osascriptExec(app, reply);
    await assert.rejects(app.provider.download(item), pattern);
    assert.ok(!app.calls.some(c => c.binary === '/usr/bin/curl'));
    assert.equal(app.calls.filter(c => c.type === 'download').length, 0);
  }
});

test('old cookie preferences are ignored: no cookie database, Keychain or curl access', async t => {
  const app = runtime({ preferences: { cookie: 'sess=abc123', chromeCookies: true, chromeDownload: false } });
  t.after(app.cleanup);
  await app.provider.download(item);
  for (const call of app.calls.filter(c => c.type === 'exec')) {
    assert.ok(!['/usr/bin/curl', '/usr/bin/sqlite3', '/usr/bin/security'].includes(call.binary));
    assert.ok(!call.args.some(arg => /abc123|security/.test(String(arg))));
  }
});
