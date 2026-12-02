// End-to-end test: loads the extension into headless Chromium, serves a fake post at
// x.com, runs one action (popup, share-menu Quick Capture, Save, Screenshot or Options)
// and saves what it produces next to this file.
// usage: node run.js <outName> <viewportHeight> [extraText] [defaultsJSON]
// Options are environment variables; see DEVELOPMENT.md. CHROME=<path> runs a specific
// Chromium build instead of Playwright's own.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');

const [outName = 'out', vh = '900', extra = '', overrides = '{}'] = process.argv.slice(2);

(async () => {
  // Test copy of the extension that finds the x.com tab by URL instead of "active tab in
  // the current window" (the popup opens in a window of its own here).
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'tweetdl-ext-'));
  fs.cpSync(path.resolve(__dirname, '../extension'), ext, { recursive: true });
  let popup = fs.readFileSync(path.join(ext, 'popup.js'), 'utf8');
  const q = "chrome.tabs.query({ active: true, currentWindow: true })";
  if (!popup.includes(q)) throw new Error('patch target missing');
  popup = popup.replace(q, "chrome.tabs.query({ url: 'https://x.com/*' })");
  fs.writeFileSync(path.join(ext, 'popup.js'), popup);
  if (process.env.FORCE2) {
    const cj = path.join(ext, 'capture.js');
    const src = fs.readFileSync(cj, 'utf8');
    const t = 'maxScale: s.bitmap.width / s.view.vw';
    if (!src.includes(t)) throw new Error('capture.js patch target missing');
    fs.writeFileSync(cj, src.replace(t, 'maxScale: 2'));
  }
  if (process.env.MISS) {
    // Simulate an encoder that misses its bitrate target, non-linearly.
    const ve = path.join(ext, 'video-export.js');
    const src = fs.readFileSync(ve, 'utf8'), t = 'bitrate: Math.round(bitrate),';
    if (!src.includes(t)) throw new Error('video-export.js patch target missing');
    fs.writeFileSync(ve, src.replace(t, `bitrate: Math.round(2e6 * (bitrate / 2e6) ** 0.7 * ${Number(process.env.MISS)}),`));
  }
  if (process.env.NOPOPUP) {
    const bg = path.join(ext, 'background.js');
    fs.writeFileSync(bg, fs.readFileSync(bg, 'utf8').replace('if (!chrome.action.openPopup)', 'if (true)'));
  }
  const MODE = process.env.MODE || 'popup';
  fs.writeFileSync(path.join(ext, 'blank.html'), '<!doctype html><title>blank</title>');

  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'tweetdl-prof-'));
  global.photosLog = path.join(prof, 'photos-log.txt');
  if (process.env.PHOTOS) {
    // A stand-in for photos-helper: logs what it's asked and answers like the real one,
    // without touching Photos or the file. PHOTOS=fail makes it report a failure.
    const id = require('crypto').createHash('sha256').update(fs.realpathSync(ext)).digest('hex').slice(0, 32)
      .replace(/[0-9a-f]/g, (c) => 'abcdefghijklmnop'[parseInt(c, 16)]);
    const host = path.join(prof, 'fake-photos-host.py');
    const answer = process.env.PHOTOS === 'fail'
      ? { ok: false, error: 'Photos access is denied.' }
      : { ok: true, imported: true, trashed: true, id: 'X' };
    fs.writeFileSync(host, `#!/usr/bin/python3 -I
import json, struct, sys
n = struct.unpack('<I', sys.stdin.buffer.read(4))[0]
msg = json.loads(sys.stdin.buffer.read(n))
open(${JSON.stringify(photosLog)}, 'a').write(json.dumps(msg) + '\\n')
answer = json.loads(${JSON.stringify(JSON.stringify(answer))})
out = json.dumps({'ok': True, 'version': 'fake', 'access': 'allowed'} if msg.get('action') == 'ping' else answer).encode()
sys.stdout.buffer.write(struct.pack('<I', len(out)) + out)
`, { mode: 0o755 });
    fs.mkdirSync(path.join(prof, 'NativeMessagingHosts'));
    fs.writeFileSync(path.join(prof, 'NativeMessagingHosts', 'com.tweetgif.photos.json'), JSON.stringify({
      name: 'com.tweetgif.photos', description: 'fake', path: host, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`],
    }));
  }
  const ctx = await chromium.launchPersistentContext(prof, {
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chromium' }),
    headless: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--autoplay-policy=no-user-gesture-required'],
    viewport: { width: 800, height: Number(vh) },
    deviceScaleFactor: 2,
  });
  let apiBody = '{}';
  let html = fs.readFileSync(path.join(__dirname, 'mock-tweet.html'), 'utf8').replace('TEXTPLACEHOLDER', extra);
  if (process.env.SQUARE) html = html.replace('padding-bottom: 56.25%', 'padding-bottom: 100%');
  if (process.env.TIMELINE) {
    // Second GIF tweet below the first; the share menu is used on this one.
    const art = html.slice(html.indexOf('<article'), html.indexOf('</article>') + 10);
    html = html.replace('<div style="padding: 16px; color: #536471">replies…</div>',
      art.replace(' tabindex="-1"', '').replace('when the build finally passes', 'SECOND TWEET timeline pick').replace('1234567890', '999') + '<div style="height:600px"></div>');
    html = html.replace("document.querySelector('.share').addEventListener", "for (const sh of document.querySelectorAll('.share')) sh.addEventListener");
  }
  if (process.env.VIDEOTWEET) {
    html = html.replace(/<video[^>]*><\/video>\s*<span class="badge">GIF<\/span>/,
      '<video autoplay muted playsinline></video><span class="badge">0:20</span>');
    // X plays videos through a blob: stream, so the page never has a plain mp4 URL.
    html = html.replace('</body>', `<script>
      fetch('https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/clip.mp4').then((r) => r.blob())
        .then((b) => { document.querySelector('video').src = URL.createObjectURL(b); });
    </script></body>`);
  }
  if (process.env.VIDEOTWEET) {
    const mode = process.env.CLIENT || 'xhr';
    const variants = JSON.stringify([
      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/1/pu/pl/list.m3u8' },
      { bitrate: 632000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/640x360/client-low.mp4' },
      { bitrate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/client-best.mp4' },
    ]);
    const post = `{ id_str: '1234567890', full_text: 'hi', extended_entities: { media: [{ type: 'video', media_key: '7_1', video_info: { variants: ${variants} } }] } }`;
    let script = '';
    if (mode === 'xhr') script = `const x = new XMLHttpRequest(); x.open('GET', '/i/api/graphql/abc/TweetDetail?variables=%7B%7D'); x.send();`;
    if (mode === 'fetch') script = `fetch('/i/api/graphql/abc/TweetDetail?variables=%7B%7D').then((r) => r.json());`;
    if (mode === 'react') script = `document.querySelector('article').__reactFiber$test = { memoizedProps: { className: 'x' }, return: { memoizedProps: { children: [], tweet: ${post} }, return: null } };`;
    html = html.replace('</body>', `<script>${script}</script></body>`);
    apiBody = JSON.stringify({ data: { threaded_conversation_with_injections_v2: { instructions: [{ type: 'TimelineAddEntries', entries: [{ entryId: 'tweet-1234567890', content: { itemContent: { tweet_results: { result: {
      __typename: 'Tweet', rest_id: '1234567890',
      legacy: { id_str: '1234567890', full_text: 'hi', extended_entities: { media: [{ type: 'video', media_key: '7_1', video_info: { variants: JSON.parse(variants) } }] } },
    } } } } }] }] } } });
  }
  if (process.env.TEXT) {
    html = html.slice(0, html.indexOf('<div class="media">')) + '<div class="text">just a text post, nothing else</div>\n      ' + html.slice(html.indexOf('<div class="meta">'));
  }
  if (process.env.DARK) html = html.replace('</style>', 'body,header{background:#000!important;color:#e7e9ea} .media{border-color:#2f3336!important}</style>');
  await ctx.route('https://x.com/**', (r) => r.fulfill({ contentType: 'text/html', body: html }));
  await ctx.route('https://x.com/i/api/**', (r) => r.fulfill({ contentType: 'application/json', body: apiBody }));
  await ctx.route('https://cdn.syndication.twimg.com/**', (r) => process.env.NOSYND ? r.fulfill({ status: 404, body: '' }) : r.fulfill({
    contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify({ mediaDetails: [{ type: process.env.VIDEOTWEET ? 'video' : 'animated_gif', video_info: { variants: [
      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/1/pu/pl/list.m3u8' },
      { bitrate: 632000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/640x360/low.mp4' },
      { bitrate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/best.mp4' },
    ] } }] }),
  }));
  await ctx.route('https://video.twimg.com/**', (r) => r.fulfill({ contentType: 'video/mp4', body: fs.readFileSync(path.join(__dirname, process.env.VIDEO || 'test.mp4')), headers: { 'access-control-allow-origin': '*' } }));

  // The extension's id, from the extensions page.
  const blankId = await (async () => {
    const p = await ctx.newPage();
    await p.goto('chrome://extensions');
    const id = await p.evaluate(() => new Promise((r) => chrome.management.getAll((l) => r(l.find((e) => e.name === 'TweetDL').id))));
    await p.close();
    return id;
  })();

  const blank = await ctx.newPage();
  await blank.goto(`chrome-extension://${blankId}/blank.html`);
  // Add to Photos is on by default; the test browser only has a (fake) helper with PHOTOS set.
  const defaults = { toPhotos: !!process.env.PHOTOS, ...JSON.parse(overrides) };
  await blank.evaluate((d) => chrome.storage.local.set({ defaults: d }), { scale: 1.5, compression: 100, colors: 256, ...defaults });
  const tweet = await ctx.newPage();
  tweet.on('console', (m) => console.log('[page]', m.text()));
  await tweet.goto('https://x.com/someone/status/1234567890');
  if (!process.env.TEXT) await tweet.waitForFunction(() => document.querySelector('video') && document.querySelector('video').readyState >= 2);
  await tweet.mouse.move(790, Number(vh) - 5);
  await tweet.waitForTimeout(500);
  await tweet.screenshot({ path: path.join(__dirname, `${outName}-page.png`) });

  if (MODE !== 'popup') return shareMenuTest({ ctx, tweet, blank, MODE, outName });

  const popupPromise = ctx.waitForEvent('page');
  await blank.evaluate(() => chrome.windows.create({ url: 'popup.html', width: 400, height: 700 }));
  const pop = await popupPromise;
  pop.on('console', (m) => console.log('[popup]', m.text()));
  pop.on('pageerror', (e) => console.log('[popup error]', e.message));
  await pop.waitForFunction(() => !document.getElementById('download').disabled || document.getElementById('status').classList.contains('error'), null, { timeout: 120000 });
  const status = await pop.textContent('#status');
  const info = await pop.textContent('#info');
  console.log('status:', JSON.stringify(status), 'info:', info, 'scales:', await pop.$$eval('#scale option', (o) => o.map((x) => x.value).join(',')));
  if (await pop.$eval('#status', (e) => e.classList.contains('error'))) { await ctx.close(); process.exit(1); }
  const b64 = await pop.evaluate(async () => {
    const buf = new Uint8Array(await (await fetch(document.querySelector('.preview:not([hidden])').src)).arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  fs.writeFileSync(path.join(__dirname, `${outName}.${process.env.VIDEOTWEET ? 'mp4' : 'gif'}`), Buffer.from(b64, 'base64'));
  // Page should be back to normal afterwards.
  const leftovers = await tweet.evaluate(() => document.querySelectorAll('[data-tweetgif-hide],[data-tweetgif-clear]').length);
  console.log('leftover marks on page:', leftovers, 'scrollY:', await tweet.evaluate(() => scrollY));
  await ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });

async function shareMenuTest({ ctx, tweet, blank, MODE, outName }) {
  await tweet.bringToFront();
  await tweet.locator('[data-testid="share"]').last().click();
  await tweet.waitForSelector('[data-tweetgif-item]');
  await tweet.waitForTimeout(400);
  const items = await tweet.$$eval('[role=menuitem]', (els) => els.filter((e) => e.offsetParent).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((e) => e.textContent.trim()));
  console.log('menu items:', items);
  await tweet.screenshot({ path: path.join(__dirname, `${outName}-menu.png`) });
  const label = { quick: 'Quick Capture', save: /^Save (GIF|Video)$/, screenshot: 'Screenshot', panel: 'Options' }[MODE];
  await tweet.locator('[data-tweetgif-item]').filter({ hasText: label }).click();
  await tweet.waitForTimeout(300);
  console.log('menu closed:', !(await tweet.$('[role=menu]')));

  if (MODE !== 'panel') {
    const seen = new Set();
    const t0 = Date.now();
    let text = '', done = false;
    while (Date.now() - t0 < 300000) {
      const r = await tweet.evaluate(() => {
        const el = document.querySelector('.tweetgif-toast');
        return { text: el ? el.textContent : '', busy: !!document.querySelector('iframe[data-tweetgif-ui]') };
      });
      text = r.text;
      const key = text.replace(/\d+%/, '');
      if (text && !seen.has(key)) { seen.add(key); console.log('toast:', text); }
      if (!r.busy && text) { done = true; break; }
      await tweet.waitForTimeout(100);
    }
    console.log('final toast:', text, done ? '' : '(still running)');
    if (process.env.PHOTOS) console.log('photos helper got:', fs.existsSync(photosLog) ? fs.readFileSync(photosLog, 'utf8').trim() : '(nothing)');
    const items = await blank.evaluate(async () => {
      for (let i = 0; i < 100; i++) {
        const list = await chrome.downloads.search({ orderBy: ['-startTime'] });
        if (list.length && list.every((d) => d.state !== 'in_progress')) return list;
        await new Promise((r) => setTimeout(r, 100));
      }
      return chrome.downloads.search({ orderBy: ['-startTime'] });
    });
    for (const item of items) {
      console.log('download:', { url: item.url.slice(0, 90), mime: item.mime, state: item.state, bytes: item.fileSize, error: item.error });
      const ext = { 'image/gif': 'gif', 'video/mp4': 'mp4', 'image/png': 'png' }[item.mime];
      if (item.state === 'complete' && ext) fs.copyFileSync(item.filename, path.join(__dirname, `${outName}.${ext}`));
    }
    console.log('hidden iframe removed:', !(await tweet.$('iframe[data-tweetgif-ui]')));
  } else {
    // Either the real popup opened (a new extension page) or the in-page panel did.
    await tweet.waitForTimeout(1000);
    const panelFrame = tweet.frames().find((f) => f.url().includes('mode=panel'));
    // Playwright doesn't list action popups as pages, so look for it over CDP.
    const sess = await ctx.newCDPSession(tweet);
    const { targetInfos } = await sess.send('Target.getTargets');
    const pt = targetInfos.find((t) => t.type === 'page' && /\/popup\.html$/.test(t.url));
    console.log('real popup opened:', !!pt, 'panel opened:', !!panelFrame);
    if (pt) {
      // The blank extension page can reach the popup's DOM directly.
      let r;
      for (let i = 0; i < 1200; i++) {
        r = await blank.evaluate(() => {
          const v = chrome.extension.getViews({ type: 'popup' })[0];
          if (!v) return null;
          const d = v.document;
          return { ready: !d.getElementById('download').disabled, err: d.getElementById('status').classList.contains('error'), status: d.getElementById('status').textContent, info: d.getElementById('info').textContent };
        });
        if (r && (r.ready || r.err)) break;
        await tweet.waitForTimeout(100);
      }
      console.log('popup status:', JSON.stringify(r.status), 'info:', r.info);
    }
    const f = panelFrame;
    if (!f && !pt) throw new Error('neither popup nor panel opened');
    if (f) {
    await f.waitForFunction(() => !document.getElementById('download').disabled || document.getElementById('status').classList.contains('error'), null, { timeout: 120000 });
    console.log('status:', JSON.stringify(await f.textContent('#status')), 'info:', await f.textContent('#info'));
    if (panelFrame) {
      await tweet.waitForTimeout(500);
      console.log('panel iframe height:', await tweet.$eval('.tweetgif-panel iframe', (e) => e.style.height));
      await tweet.screenshot({ path: path.join(__dirname, `${outName}-panel.png`) });
      await tweet.click('.tweetgif-panel button');
      console.log('panel closed:', !(await tweet.$('.tweetgif-panel')));
    }
    }
  }
  const leftovers = await tweet.evaluate(() => document.querySelectorAll('[data-tweetgif-hide],[data-tweetgif-clear]').length);
  console.log('leftover marks on page:', leftovers);
  await ctx.close();
}
