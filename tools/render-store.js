// Renders the App Store screenshots in the current (sharp) look from the live app, using a simulated signal.
// Needs `sharp` (npm i --no-save sharp) and a static server on the project root:  python3 -m http.server 8765
//
// Sizes Apple currently asks for:
//   1290x2796  iPhone with Dynamic Island, large display (already in the repo; kept as the marketing set)
//   1206x2622  iPhone with Dynamic Island, medium display (required)
//   2064x2752  iPad 13-inch (required because the app runs on iPad)
const { chromium } = require('playwright'), sharp = require('sharp'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..'), BASE = process.env.BASE || 'http://127.0.0.1:8765';
const SHOTS = [
  { id: '1-rta', screen: 'rta', q: 'seed=11&prewarm=14', k: 'Real-time analyzer', h: 'See every band<br><em>in real time</em>', s: '31-band 1/3-octave analyzer with peak hold and A, C or Z weighting.' },
  { id: '2-spl', screen: 'spl', q: 'seed=5&prewarm=70', k: 'SPL meter', h: 'Know your level,<br><em>second by second</em>', s: 'dB SPL with A, C or Z weighting, Fast or Slow, Leq, Max, Min and a two-minute history.' },
  { id: '3-waterfall', screen: 'spectro', q: 'seed=21&genType=sweep&sweepDur=5&genLevel=-24&play=1&specRange=60', wait: 10800, k: 'Waterfall · Pro', h: 'See sound<br><em>over time</em>', s: 'A scrolling waterfall shows sweeps, ringing tones and decays as they happen.' },
  { id: '4-generator', screen: 'gen', q: 'seed=4&genType=sine&genFreq=1000&play=1', wait: 2500, k: 'Signal generator · Pro', h: 'Test signals,<br><em>built in</em>', s: 'Sine, pink noise, white noise and a log sweep, at the exact level you set.' },
  { id: '5-calibration', screen: 'settings', q: 'seed=2', k: 'Calibration', h: 'Calibrate to<br><em>your reference</em>', s: 'Match a calibrator or a reference meter, and the offset is saved on your device.' },
];
const SETS = [
  { name: 'iphone-large', w: 1290, h: 2796, vw: 430, vh: 932, scale: 3, raw: 'raw' },
  { name: 'iphone-medium', w: 1206, h: 2622, vw: 402, vh: 874, scale: 3, raw: 'raw-1206' },
  { name: 'ipad-13', w: 2064, h: 2752, vw: 1032, vh: 1376, scale: 2, raw: 'raw-ipad', pad: true },
];
(async () => {
  const only = process.env.SIZES ? process.env.SIZES.split(',') : null;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }), errors = [];
  const out = (d, f) => { const p = path.join(ROOT, 'assets/screenshots', d); fs.mkdirSync(p, { recursive: true }); return path.join(p, f); };
  for (const set of SETS) {
    if (only && !only.includes(set.name)) continue;
    const ui = await browser.newContext({ viewport: { width: set.vw, height: set.vh }, deviceScaleFactor: set.scale });
    for (const s of SHOTS) {
      const p = await ui.newPage(); p.on('pageerror', e => errors.push(set.name + ' ' + s.id + ': ' + e.message));
      await p.goto(`${BASE}/index.html?fresh=1&frame=0&sim=1&status=1&shot=1&screen=${s.screen}&${s.q}`);
      await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(s.wait || 1200);
      const f = out(set.raw, `${s.id}.png`); await p.screenshot({ path: f }); await p.close();
    }
    await ui.close();
    const mk = await browser.newContext({ viewport: { width: set.w, height: set.h }, deviceScaleFactor: 1 });
    for (const s of SHOTS) {
      const p = await mk.newPage(); p.on('pageerror', e => errors.push('cap ' + set.name + ' ' + s.id + ': ' + e.message));
      const q = new URLSearchParams({ img: `/assets/screenshots/${set.raw}/${s.id}.png`, k: s.k, h: s.h, s: s.s, w: String(set.w), hgt: String(set.h) });
      if (set.pad) q.set('pad', '1');
      await p.goto(`${BASE}/tools/templates/store.html?` + q);
      await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
      const f = out('appstore', `appstore-${s.id}-${set.w}x${set.h}.png`); await p.screenshot({ path: f });
      fs.writeFileSync(f, await sharp(f).flatten({ background: '#05070A' }).png({ compressionLevel: 9 }).toBuffer()); console.log(f); await p.close();
    }
    await mk.close();
  }
  await browser.close();
  if (errors.length) { console.error('ERRORS:\n' + errors.join('\n')); process.exit(1); }
})();
