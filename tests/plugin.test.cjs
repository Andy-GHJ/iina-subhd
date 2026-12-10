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

test('missing video information rejects asynchronously as required by IINA', async t => {
  const app = runtime({ status: { url: '', title: '' } });
  t.after(app.cleanup);
  await assert.rejects(app.provider.search(), /当前影片标题/);
});

const item = { data: { site: 'https://subhd.tv', detailPath: '/a/Ab12' } };

test('complete download uses JSON and the same anonymous session, with no preview API', async t => {
  const app = runtime();
  t.after(app.cleanup);
  const paths = await app.provider.download(item);
  assert.equal(paths[0], app.videoPath.replace(/\.[^.]+$/, '.subhd.Ab12.srt'));
  assert.equal(fs.readFileSync(paths[0], 'utf8'), SRT);
  const requests = app.calls.filter(c => c.binary === '/usr/bin/curl');
  assert.deepEqual(requests.map(c => new URL(c.args.at(-1)).pathname), ['/a/Ab12', '/api/sub/prepare-download', '/down/Ab12', '/api/sub/down']);
  const jars = requests.map(c => c.args[c.args.indexOf('--cookie-jar') + 1]);
  assert.equal(new Set(jars).size, 1);
  assert.equal(fs.existsSync(jars[0]), false);
  for (const request of requests.filter(c => c.args.includes('--data'))) {
    const body = JSON.parse(request.args[request.args.indexOf('--data') + 1]);
    assert.equal(body.sid, 'Ab12');
    if (request.args.at(-1).endsWith('/api/sub/down')) assert.equal(typeof body.timeZone, 'string');
    else assert.deepEqual(Object.keys(body), ['sid']);
    assert.ok(request.args.includes('Content-Type: application/json'));
  }
  // Simulate IINA clearing the download session on exit. The saved subtitle
  // must survive independently of the temporary files and network session.
  fs.rmSync(path.dirname(jars[0]), { recursive: true });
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
  assert.equal(app.calls.filter(c => c.binary === '/usr/bin/curl').length, 4);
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

test('a verification gate on the download API explains how to finish it in a browser', async t => {
  for (const [status, body] of [
    ['403', '{"success":false,"msg":"forbidden"}'],
    ['200', '{"success":false,"pass":false,"turnstileRequired":true,"msg":"请先完成人机验证"}'],
    ['200', '{"success":false,"pass":false,"wechatRequired":true,"msg":"请先在公众号验证"}'],
  ]) {
    const app = runtime();
    t.after(app.cleanup);
    const original = app.iina.utils.exec;
    app.iina.utils.exec = async (binary, args) => {
      const result = await original(binary, args);
      if (binary === '/usr/bin/curl' && args.at(-1).endsWith('/api/sub/down')) {
        fs.writeFileSync(args[args.indexOf('--output') + 1], body);
        return { status: 0, stdout: status, stderr: '' };
      }
      return result;
    };
    await assert.rejects(app.provider.download(item), error => {
      assert.match(error.message, /人机验证/);
      assert.match(error.message, /https:\/\/subhd\.tv\/a\/Ab12/);
      return true;
    });
    assert.equal(app.calls.filter(c => c.type === 'download').length, 0);
  }
});

test('other HTTP errors from SubHD requests stay readable', async t => {
  const app = runtime();
  t.after(app.cleanup);
  const original = app.iina.utils.exec;
  app.iina.utils.exec = async (binary, args) => {
    const result = await original(binary, args);
    if (binary === '/usr/bin/curl' && args.at(-1).endsWith('/api/sub/prepare-download')) return { status: 0, stdout: '502', stderr: '' };
    return result;
  };
  await assert.rejects(app.provider.download(item), /HTTP 502/);
});

test('download URL cannot send requests to arbitrary hosts or downgrade HTTPS', async t => {
  for (const url of ['https://evil.example/file.srt', 'http://dl.subhd.me/file.srt', 'https://dl.subhd.me@evil.example/file.srt']) {
    const app = runtime({ downloadURL: url });
    t.after(app.cleanup);
    await assert.rejects(app.provider.download(item), /不受支持的下载域名/);
    assert.equal(app.calls.filter(c => c.type === 'download').length, 0);
  }
});

test('compressed subtitles keep original bytes and handle brackets and shell punctuation safely', async t => {
  const app = runtime();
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
  // Keep the real helper execution and override only the JSON download URL.
  const original = app.iina.utils.exec;
  app.iina.utils.exec = async (binary, args) => {
    const result = await original(binary, args);
    if (binary === '/usr/bin/curl' && args.at(-1).endsWith('/api/sub/down')) {
      fs.writeFileSync(args[args.indexOf('--output') + 1], JSON.stringify({ success: true, pass: true, url: 'https://dl.subhd.me/sample.zip' }));
    }
    return result;
  };
  const paths = await app.provider.download(item);
  assert.deepEqual(fs.readFileSync(paths[0]), bytes);
  assert.equal(fs.readdirSync(path.dirname(paths[0])).filter(name => name.endsWith('.srt')).length, 1);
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
  await assert.rejects(app.provider.download(item), /没有可加载的中文字幕/);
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
  assert.equal(saved, app.videoPath.replace(/\.mkv$/, '.subhd.Ab12.srt'));
  assert.equal(fs.readFileSync(saved, 'utf8'), SRT);
  assert.equal(fs.existsSync(nextVideo.replace(/\.mkv$/, '.subhd.Ab12.srt')), false);
});

test('preferences page declares UTF-8 so IINA does not render Chinese text as mojibake', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'preferences.html'), 'utf8');
  assert.match(html.slice(0, 1024), /<meta\s+charset=["']?utf-8["']?/i);
});

test('cookies from a verified browser seed the session jar and never appear in command arguments', async t => {
  const jars = [];
  const app = runtime({ preferences: { cookie: 'Cookie: sess=abc123; wechat_gate=ok%3D1; bad name=x; =y' } });
  t.after(app.cleanup);
  const original = app.iina.utils.exec;
  app.iina.utils.exec = async (binary, args) => {
    if (binary === '/usr/bin/curl') jars.push(fs.readFileSync(args[args.indexOf('--cookie') + 1], 'utf8'));
    return original(binary, args);
  };
  await app.provider.download(item);
  assert.match(jars[0], /^subhd\.tv\tFALSE\t\/\tTRUE\t0\tsess\tabc123$/m);
  assert.match(jars[0], /^subhd\.tv\tFALSE\t\/\tTRUE\t0\twechat_gate\tok%3D1$/m);
  assert.doesNotMatch(jars[0], /bad name|\ty$/);
  for (const call of app.calls.filter(c => c.type === 'exec')) {
    assert.ok(!call.args.some(arg => String(arg).includes('abc123')));
  }
});

test('a rejected cookie explains that it may have expired', async t => {
  const app = runtime({ preferences: { cookie: 'sess=abc123' } });
  t.after(app.cleanup);
  const original = app.iina.utils.exec;
  app.iina.utils.exec = async (binary, args) => {
    const result = await original(binary, args);
    if (binary === '/usr/bin/curl' && args.at(-1).endsWith('/api/sub/down')) return { status: 0, stdout: '403', stderr: '' };
    return result;
  };
  await assert.rejects(app.provider.download(item), /Cookie 可能已过期/);
});

function chromeExec(app, { password = 'peanuts', rows, version = 24, securityStatus = 0, denyInPlace = false, denyCopy = false } = {}) {
  const crypto = require('node:crypto');
  const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  const encrypt = (host, value) => {
    const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 32));
    const plain = Buffer.concat([version >= 24 ? crypto.createHash('sha256').update(host).digest() : Buffer.alloc(0), Buffer.from(value)]);
    return Buffer.concat([Buffer.from('v10'), cipher.update(plain), cipher.final()]).toString('hex').toUpperCase();
  };
  const original = app.iina.utils.exec;
  const seen = [];
  app.iina.utils.exec = async (binary, args) => {
    seen.push({ binary, args: Array.from(args) });
    if (binary === '/bin/sh' && args[1].includes('id -un')) return { status: 0, stdout: '/Users/test user', stderr: '' };
    if (binary === '/bin/sh' && args[2] === 'subhd-chrome') {
      const dir = args[3];
      return { status: 0, stdout: `${dir}/Default/Cookies\n${dir}/Profile 1/Cookies\n`, stderr: '' };
    }
    if (binary === '/bin/sh' && args[2] === 'subhd-copy') {
      return denyCopy ? { status: 1, stdout: '', stderr: 'cp: Cookies: Operation not permitted' } : { status: 0, stdout: '', stderr: '' };
    }
    if (binary === '/usr/bin/sqlite3' && denyInPlace && args.at(-2).includes('immutable=1')) {
      return { status: 1, stdout: '', stderr: 'Error: unable to open database: authorization denied' };
    }
    if (binary === '/usr/bin/sqlite3') {
      const data = /\/Default\/|chrome-cookies\.db/.test(args.at(-2)) ? rows : [];
      return { status: 0, stdout: `${version}\n` + data.map(([host, name, value, expires = 0]) =>
        [name, encrypt(host, value), '', expires].join('\t')).join('\n'), stderr: '' };
    }
    if (binary === '/bin/sh' && args[1].includes('/usr/bin/security')) return { status: securityStatus, stdout: password + '\n', stderr: '' };
    return original(binary, args);
  };
  return seen;
}

test('opt-in Chrome cookies are decrypted, limited to SubHD and never passed as arguments', async t => {
  const app = runtime({ preferences: { chromeCookies: true } });
  t.after(app.cleanup);
  const jars = [];
  const seen = chromeExec(app, { rows: [['.subhd.tv', 'gate', 'verified%3D1'], ['subhd.tv', 'sess', 'abc123'], ['.subhd.tv', 'old', 'x', 1]] });
  const wrapped = app.iina.utils.exec;
  app.iina.utils.exec = async (binary, args) => {
    if (binary === '/usr/bin/curl') jars.push(fs.readFileSync(args[args.indexOf('--cookie') + 1], 'utf8'));
    return wrapped(binary, args);
  };
  await app.provider.download(item);
  assert.match(jars[0], /\tgate\tverified%3D1$/m);
  assert.match(jars[0], /\tsess\tabc123$/m);
  assert.doesNotMatch(jars[0], /\told\t/);
  const sqlite = seen.find(c => c.binary === '/usr/bin/sqlite3');
  assert.equal(sqlite.args.at(-2), 'file:/Users/test%20user/Library/Application%20Support/Google/Chrome/Default/Cookies?immutable=1');
  assert.match(sqlite.args.at(-1), /host_key IN \('subhd\.tv','\.subhd\.tv'\)/);
  for (const call of seen) assert.ok(!call.args.some(arg => /abc123|verified|peanuts/.test(String(arg))));
});

test('Chrome cookies are not read unless the user enables it', async t => {
  const app = runtime();
  t.after(app.cleanup);
  const seen = chromeExec(app, { rows: [['subhd.tv', 'sess', 'abc123']] });
  await app.provider.download(item);
  assert.ok(!seen.some(c => c.binary === '/usr/bin/sqlite3' || c.args.some(arg => /security|id -un/.test(String(arg)))));
});

test('a denied Keychain prompt ends with a message that names Chrome', async t => {
  const app = runtime({ preferences: { chromeCookies: true } });
  t.after(app.cleanup);
  chromeExec(app, { rows: [['subhd.tv', 'sess', 'abc123']], securityStatus: 1 });
  const wrapped = app.iina.utils.exec;
  app.iina.utils.exec = async (binary, args) => {
    const result = await wrapped(binary, args);
    if (binary === '/usr/bin/curl' && args.at(-1).endsWith('/api/sub/down')) return { status: 0, stdout: '403', stderr: '' };
    return result;
  };
  await assert.rejects(app.provider.download(item), /没有从 Chrome 读到 SubHD 的 Cookie/);
});

test('the home directory is found even when IINA runs helpers without HOME', async () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8')
    .match(/'if \[ -n "\$HOME" \];[^']*'/)[0].slice(1, -1);
  const result = await nativeExec('/usr/bin/env', ['-i', '/bin/sh', '-c', script]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, require('node:os').userInfo().homedir);
});

test('the Chrome profile scan finds Default and numbered profiles, and explains a missing directory', async () => {
  const os = require('node:os');
  const script = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const body = script.match(/'found=0\\n' \+[\s\S]*?exit 3; fi'/)[0];
  const shell = Function('"use strict"; return (' + body + ');')();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome dir '));
  for (const profile of ['Default', 'Profile 2', 'System Profile']) {
    fs.mkdirSync(path.join(dir, profile));
    fs.writeFileSync(path.join(dir, profile, 'Cookies'), '');
  }
  const found = await nativeExec('/bin/sh', ['-c', shell, 'subhd-chrome', dir]);
  assert.equal(found.status, 0);
  assert.deepEqual(found.stdout.trim().split('\n'), [`${dir}/Default/Cookies`, `${dir}/Profile 2/Cookies`]);
  const missing = await nativeExec('/bin/sh', ['-c', shell, 'subhd-chrome', path.join(dir, 'nope')]);
  assert.equal(missing.status, 3);
  assert.match(missing.stderr, /No such file/);
  fs.rmSync(dir, { recursive: true });
});

test('a database macOS will not open in place is read from a private copy that is then removed', async t => {
  const app = runtime({ preferences: { chromeCookies: true } });
  t.after(app.cleanup);
  const seen = chromeExec(app, { rows: [['subhd.tv', 'sess', 'abc123']], denyInPlace: true });
  const jars = [];
  const wrapped = app.iina.utils.exec;
  app.iina.utils.exec = async (binary, args) => {
    if (binary === '/usr/bin/curl') jars.push(fs.readFileSync(args[args.indexOf('--cookie') + 1], 'utf8'));
    return wrapped(binary, args);
  };
  await app.provider.download(item);
  assert.match(jars[0], /\tsess\tabc123$/m);
  const copy = seen.find(c => c.args[2] === 'subhd-copy');
  assert.ok(copy.args[4].endsWith('/chrome-cookies.db'));
  assert.equal(fs.existsSync(copy.args[4]), false);
});

test('a privacy block tells the user to grant IINA Full Disk Access', async t => {
  const app = runtime({ preferences: { chromeCookies: true } });
  t.after(app.cleanup);
  chromeExec(app, { rows: [['subhd.tv', 'sess', 'abc123']], denyInPlace: true, denyCopy: true });
  const wrapped = app.iina.utils.exec;
  app.iina.utils.exec = async (binary, args) => {
    const result = await wrapped(binary, args);
    if (binary === '/usr/bin/curl' && args.at(-1).endsWith('/api/sub/down')) return { status: 0, stdout: '403', stderr: '' };
    return result;
  };
  await assert.rejects(app.provider.download(item), /完全磁盘访问权限/);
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

test('Chrome download asks the user\'s Chrome for the link and skips the direct API', async t => {
  const app = runtime({ preferences: { chromeDownload: true } });
  t.after(app.cleanup);
  const seen = osascriptExec(app, { step: 'down', status: 200, body: { success: true, pass: true, url: 'https://dl.subhd.tv/x/subtitle.srt' } });
  const paths = await app.provider.download(item);
  assert.equal(fs.readFileSync(paths[0], 'utf8'), SRT);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].slice(2, 4), ['https://subhd.tv/a/Ab12', 'https://subhd.tv']);
  assert.match(seen[0][1], /starts with \(siteURL & "\/"\)/);
  assert.match(seen[0][1], /com\.colliderli\.iina" to activate/);
  assert.ok(!app.calls.some(c => c.binary === '/usr/bin/curl'));
  assert.equal(app.calls.find(c => c.type === 'download').url, 'https://dl.subhd.tv/x/subtitle.srt');
});

test('the scripts run in Chrome make the same requests as SubHD\'s page', async t => {
  const vm = require('node:vm');
  const app = runtime({ preferences: { chromeDownload: true } });
  t.after(app.cleanup);
  const seen = osascriptExec(app, { error: 'chrome-not-running' });
  await app.provider.download(item);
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

test('if Chrome is unavailable the direct download still works', async t => {
  const app = runtime({ preferences: { chromeDownload: true } });
  t.after(app.cleanup);
  osascriptExec(app, { error: 'chrome-not-running' });
  const paths = await app.provider.download(item);
  assert.equal(fs.readFileSync(paths[0], 'utf8'), SRT);
});

test('Chrome setup problems are reported when the direct download is also blocked', async t => {
  for (const [reply, pattern] of [
    [() => ({ status: 1, stdout: '', stderr: 'execution error: Not authorized to send Apple events to Google Chrome. (-1743)' }), /自动化/],
    [() => ({ status: 1, stdout: '', stderr: 'execution error: Google Chrome got an error: Executing JavaScript through AppleScript is turned off. (12)' }), /允许 Apple 事件中的 JavaScript/],
    [{ error: 'chrome-not-running' }, /Chrome 没有运行/],
    [{ step: 'down', status: 200, body: { success: false, wechatRequired: true } }, /在 Chrome 中重新验证/],
  ]) {
    const app = runtime({ preferences: { chromeDownload: true } });
    t.after(app.cleanup);
    osascriptExec(app, reply);
    const wrapped = app.iina.utils.exec;
    app.iina.utils.exec = async (binary, args) => {
      const result = await wrapped(binary, args);
      if (binary === '/usr/bin/curl' && args.at(-1).endsWith('/api/sub/down')) return { status: 0, stdout: '403', stderr: '' };
      return result;
    };
    await assert.rejects(app.provider.download(item), pattern);
  }
});
