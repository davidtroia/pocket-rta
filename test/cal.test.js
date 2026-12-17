// Calibration guard: an offset taken from room noise (or an overloaded input) is refused, and one already saved is
// reset to the default on launch, so readings can never sit tens of dB high.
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
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ' ' + extra}`); };

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/index.html?frame=0&prewarm=3`;
  const b = await chromium.launch();
  const open = async saved => {
    const p = await b.newPage({ viewport: { width: 390, height: 844 } });
    await p.addInitScript(s => { if (s) localStorage.setItem('pocketrta.v1', JSON.stringify(s)); }, saved);
    await p.goto(url); await p.waitForTimeout(1500); return p;
  };
  const overall = async p => Number((await p.textContent('#rtaOverall')).replace(/[^\d.-]/g, ''));
  try {
    // The reported phone: calibrated on room noise, so a quiet room read 94 dB and the test signal 131 dB.
    let p = await open({ calOffset: 162, calRef: 94, calDate: '2026-12-16T12:00:00Z', rtaTop: 80 });
    let st = await p.evaluate(() => ({ off: PocketRTA.S.calOffset, date: PocketRTA.S.calDate, saved: JSON.parse(localStorage.getItem('pocketrta.v1')).calOffset }));
    ok('bad saved offset (162 dB) is reset to 120', st.off === 120 && st.saved === 120 && st.date === null, JSON.stringify(st));
    ok('the reset is explained on screen', /Calibration reset to default/.test(await p.textContent('#toast')));
    const o = await overall(p);
    ok('test signal reads normally after the reset (80-100 dB, was 131)', o > 80 && o < 100, String(o));
    // Nudging cannot push the offset back into the impossible range.
    await p.evaluate(() => PocketRTA.show('settings')); await p.waitForTimeout(100);
    for (let i = 0; i < 50; i++) await p.click('[data-cal="1"]');
    ok('+1 dB nudges stop at 154 dB (a -60 dBFS reading at 94 dB)', await p.evaluate(() => PocketRTA.S.calOffset) === 154);
    for (let i = 0; i < 70; i++) await p.click('[data-cal="-1"]');
    ok('-1 dB nudges stop at 96 dB (a -2 dBFS reading at 94 dB)', await p.evaluate(() => PocketRTA.S.calOffset) === 96);
    await p.close();

    // A real calibration is kept.
    p = await open({ calOffset: 117.4, calRef: 94, calDate: '2026-12-16T12:00:00Z' });
    st = await p.evaluate(() => ({ off: PocketRTA.S.calOffset, date: PocketRTA.S.calDate }));
    ok('a valid calibration (117.4 dB) is kept', st.off === 117.4 && st.date !== null, JSON.stringify(st));
    ok('no reset notice for a valid calibration', !/Calibration reset/.test(await p.textContent('#toast')));

    // What Calibrate accepts. fine = 248 fine-band powers (1/24 octave) accumulated during the 3-second measurement.
    const res = await p.evaluate(() => {
      const NF = 248, flat = new Array(NF).fill(1), tone = new Array(NF).fill(1e-6); tone[140] = 1; tone[139] = 0.05; tone[141] = 0.05;
      const c = (db, f) => PocketRTA.calCheck(db, Float64Array.from(f), 94);
      return { room: c(-68, flat), loudRoom: c(-40, flat), tone: c(-26, tone), quietTone: c(-75, tone), hot: c(-0.5, tone), silent: c(-300, tone) };
    });
    ok('room noise at -68 dBFS is refused as too quiet', !res.room.ok && /Too quiet/.test(res.room.msg) && /not changed/.test(res.room.msg), JSON.stringify(res.room));
    ok('loud broadband noise is refused as not a tone', !res.loudRoom.ok && /not a steady calibrator tone/.test(res.loudRoom.msg), JSON.stringify(res.loudRoom));
    ok('a 94 dB calibrator reading -26 dBFS gives 120.0 dB', res.tone.ok && res.tone.off === 120, JSON.stringify(res.tone));
    ok('a tone too quiet for a calibrator is refused', !res.quietTone.ok, JSON.stringify(res.quietTone));
    ok('an overloaded input is refused', !res.hot.ok && /overloaded/.test(res.hot.msg), JSON.stringify(res.hot));
    ok('silence is refused', !res.silent.ok && /silent/.test(res.silent.msg), JSON.stringify(res.silent));
    await p.close();

    // A fresh install starts at the default with no notice.
    p = await open(null);
    ok('fresh install: default 120 dB, no notice', await p.evaluate(() => PocketRTA.S.calOffset) === 120 && !/Calibration reset/.test(await p.textContent('#toast')));
    await p.close();
  } finally { await b.close(); server.close(); }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
