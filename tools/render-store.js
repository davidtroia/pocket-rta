// Renders the App Store screenshots in the current (sharp) look from the live app, using a simulated signal.
// Needs `sharp` (npm i --no-save sharp) and a static server on the project root:  python3 -m http.server 8765
const { chromium } = require('playwright'), sharp = require('sharp'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..'), BASE = process.env.BASE || 'http://127.0.0.1:8765';
const SHOTS = [
  { id: '1-rta', screen: 'rta', q: 'seed=11&prewarm=14', k: 'Real-time analyzer', h: 'See every band<br><em>in real time</em>', s: '31-band 1/3-octave analyzer with peak hold and A, C or Z weighting.' },
  { id: '2-spl', screen: 'spl', q: 'seed=5&prewarm=70', k: 'SPL meter', h: 'Know your level,<br><em>second by second</em>', s: 'dB SPL with A, C or Z weighting, Fast or Slow, Leq, Max, Min and a two-minute history.' },
  { id: '3-waterfall', screen: 'spectro', q: 'seed=21&genType=sweep&sweepDur=5&genLevel=-24&play=1&specRange=60', wait: 10800, k: 'Waterfall · Pro', h: 'See sound<br><em>over time</em>', s: 'A scrolling waterfall shows sweeps, ringing tones and decays as they happen.' },
  { id: '4-generator', screen: 'gen', q: 'seed=4&genType=sine&genFreq=1000&play=1', wait: 2500, k: 'Signal generator · Pro', h: 'Test signals,<br><em>built in</em>', s: 'Sine, pink noise, white noise and a log sweep, at the exact level you set.' },
  { id: '5-calibration', screen: 'settings', q: 'seed=2', k: 'Calibration', h: 'Calibrate to<br><em>your reference</em>', s: 'Match a calibrator or a reference meter, and the offset is saved on your phone.' },
];
(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }), errors = [];
  const out = (d, f) => { const p = path.join(ROOT, 'assets/screenshots', d); fs.mkdirSync(p, { recursive: true }); return path.join(p, f); };
  const ui = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 3 });
  for (const s of SHOTS) {
    const p = await ui.newPage(); p.on('pageerror', e => errors.push(s.id + ': ' + e.message));
    await p.goto(`${BASE}/index.html?fresh=1&frame=0&sim=1&status=1&shot=1&screen=${s.screen}&${s.q}`);
    await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(s.wait || 1200);
    const f = out('raw', `${s.id}.png`); await p.screenshot({ path: f }); await p.close();
  }
  await ui.close();
  const mk = await browser.newContext({ viewport: { width: 1290, height: 2796 }, deviceScaleFactor: 1 });
  for (const s of SHOTS) {
    const p = await mk.newPage(); p.on('pageerror', e => errors.push('cap ' + s.id + ': ' + e.message));
    await p.goto(`${BASE}/tools/templates/store.html?` + new URLSearchParams({ img: `/assets/screenshots/raw/${s.id}.png`, k: s.k, h: s.h, s: s.s }));
    await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
    const f = out('appstore', `appstore-${s.id}-1290x2796.png`); await p.screenshot({ path: f });
    fs.writeFileSync(f, await sharp(f).flatten({ background: '#05070A' }).png({ compressionLevel: 9 }).toBuffer()); console.log(f); await p.close();
  }
  await browser.close();
  if (errors.length) { console.error('ERRORS:\n' + errors.join('\n')); process.exit(1); }
})();
