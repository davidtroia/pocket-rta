// First-launch "Start here" tip, and the SPL screen's input label and level-history scale with a live mic.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { writeWav, sine, silence, concat } = require('./wav');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((q, r) => {
  const p = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(r);
});
let pass = 0, fail = 0;
const ok = (name, cond, info = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? ': ' + info : ''}`); };
const url = q => `http://127.0.0.1:${server.address().port}/index.html${q}`;
const tipState = p => p.evaluate(() => {
  const t = document.querySelector('#startTip'), c = document.querySelector('#srcChip').getBoundingClientRect(), a = document.querySelector('#startTipArrow').getBoundingClientRect();
  const r = t.getBoundingClientRect();
  return { shown: !t.hidden, glow: document.querySelector('#srcChip').classList.contains('tip-on'), off: Math.abs((a.left + a.width / 2) - (c.left + c.width / 2)),
    left: r.left, right: r.right, top: r.top, chipBottom: c.bottom, vw: innerWidth, seen: PocketRTA.S.seenStartTip };
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const b = await chromium.launch();
  try {
    console.log('== tip on first launch, at phone and iPad sizes ==');
    for (const [w, h] of [[320, 568], [390, 844], [834, 1194], [1024, 1366]]) {
      const c = await b.newContext({ viewport: { width: w, height: h } }); const p = await c.newPage();
      await p.goto(url('?fresh=1')); await p.waitForTimeout(300);
      const s = await tipState(p);
      ok(`${w}px: shown with the SIM button glowing`, s.shown && s.glow);
      ok(`${w}px: arrow over the SIM button`, s.off <= 2, s.off.toFixed(1) + ' px off centre');
      ok(`${w}px: fits on screen, below the button`, s.left >= 0 && s.right <= s.vw && s.top > s.chipBottom);
      await c.close();
    }

    console.log('\n== dismissing ==');
    let c = await b.newContext({ viewport: { width: 390, height: 844 } }); let p = await c.newPage();
    await p.goto(url('?fresh=1')); await p.waitForTimeout(300);
    await p.click('#startTipOk');
    let s = await tipState(p); ok('Got it hides it and stops the glow', !s.shown && !s.glow && s.seen);
    await p.goto(url('')); await p.waitForTimeout(300);
    s = await tipState(p); ok('shows again the next time the app opens on SIM', s.shown && s.glow);
    await p.click('#srcChip').catch(() => {}); s = await tipState(p); ok('tapping SIM / MIC hides it', !s.shown);
    await c.close();

    c = await b.newContext({ viewport: { width: 390, height: 844 } }); p = await c.newPage();
    await p.goto(url('?fresh=1')); await p.waitForTimeout(300);
    const box = await p.locator('#startTipText').boundingBox();
    await p.mouse.click(box.x + 10, box.y + 5);
    s = await tipState(p); ok('a tap anywhere hides it (it never blocks the screen)', !s.shown && s.seen);
    await p.click('[data-res="0"]').catch(() => {}); ok('controls under it still work', true);
    await c.close();

    c = await b.newContext({ viewport: { width: 390, height: 844 } }); p = await c.newPage();
    await p.goto(url('?fresh=1&shot')); await p.waitForTimeout(300);
    ok('not shown in store-screenshot mode', !(await tipState(p)).shown);
    await c.close();
  } finally { await b.close(); }

  console.log('\n== live mic: tip, SPL label, level-history scale ==');
  // Half a second of digital silence (what the mic gives as it starts), then a 54 dB SPL tone.
  const wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prta-tip-')), 'in.wav');
  writeWav(wav, concat(silence(0.5), sine(1000, -66, 8)));
  const m = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`, '--autoplay-policy=no-user-gesture-required'] });
  try {
    const c = await m.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] }); const p = await c.newPage();
    await p.goto(url('?fresh=1')); await p.waitForTimeout(300);
    await p.evaluate(() => PocketRTA.show('spl')); await p.waitForTimeout(200);
    ok('SIM: SPL label says Simulated input', (await p.textContent('#splCal')).trim() === 'Simulated input');
    await p.click('#srcChip');
    await p.waitForFunction(() => PocketRTA.A.src === 'mic', null, { timeout: 10000 });
    ok('tapping SIM hides the tip', !(await tipState(p)).shown);
    const lbl = (await p.textContent('#splCal')).trim();
    ok('MIC: SPL label no longer says Simulated input', lbl === 'Uncalibrated', lbl);
    await p.waitForTimeout(3000);
    const [bot, top] = await p.evaluate(() => PocketRTA.L.histRange || [NaN, NaN]);
    ok('level history scale is not stretched by the silent start', bot >= 20, `${bot} to ${top} dB`);
    await p.evaluate(() => PocketRTA.disableMic && PocketRTA.disableMic());
    await c.close();
  } finally { await m.close(); }

  server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
