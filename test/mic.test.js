// Starting the microphone: a saved mic pick that no longer exists (iOS renames mics after a reinstall or update,
// and WebKit then says "Invalid constraint") must fall back to the default mic, never leave the user on SIM.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((q, r) => {
  const p = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(r);
});
let pass = 0, fail = 0;
const ok = (name, cond, info = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? ': ' + info : ''}`); };

async function run(args, saved, fn) {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', ...args] });
  try {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] }); const p = await c.newPage();
    const url = `http://127.0.0.1:${server.address().port}/index.html`;
    await p.goto(url); await p.evaluate(s => localStorage.setItem('pocketrta.v1', JSON.stringify(s)), { seenStartTip: true, ...saved });
    await p.goto(url); await p.waitForTimeout(300);
    await p.evaluate(() => PocketRTA.enableMic()); await p.waitForTimeout(400);
    await fn(p);
  } finally { await b.close(); }
}
const st = p => p.evaluate(() => ({ src: PocketRTA.A.src, dev: PocketRTA.S.deviceId, saved: JSON.parse(localStorage.getItem('pocketrta.v1') || '{}').deviceId, toast: document.querySelector('#toast').textContent }));

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  console.log('== saved mic pick that no longer exists ==');
  await run(['--use-fake-ui-for-media-stream'], { deviceId: 'stale-id-from-an-old-install' }, async p => {
    let s = await st(p);
    ok('mic starts anyway (default mic)', s.src === 'mic', s.src);
    ok('the stale pick is forgotten and saved that way', s.dev === '' && !s.saved);
    await p.waitForTimeout(1600); s = await st(p);
    ok('the user is told why', /no longer available/.test(s.toast), s.toast);
    const c = await p.evaluate(() => { const t = PocketRTA.A.stream.getAudioTracks()[0].getSettings(); return [t.echoCancellation, t.autoGainControl, t.noiseSuppression]; });
    ok('still raw measurement audio (no echo cancel, gain or noise processing)', c.every(v => v === false || v === undefined), JSON.stringify(c));
  });

  console.log('\n== no saved pick ==');
  await run(['--use-fake-ui-for-media-stream'], {}, async p => { const s = await st(p); ok('mic starts', s.src === 'mic'); ok('no "no longer available" message', !/no longer available/.test(s.toast)); });

  console.log('\n== permission denied is still reported as denied ==');
  await run(['--use-fake-ui-for-media-stream=deny'], { deviceId: 'default' }, async p => {
    const s = await st(p);
    ok('stays on SIM', s.src === 'sim');
    ok('says permission was denied', /permission was denied/.test(s.toast), s.toast);
    ok('does not forget the pick over a permission problem', s.dev === 'default');
  });

  server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
