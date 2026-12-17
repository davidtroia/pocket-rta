// Export for Smaart: the .crv file is a Smaart spectrum target curve (Rational Acoustics' format: Line, Color, Show and
// Band header lines, a blank line, then "frequency<TAB>dB" rows) holding exactly the band levels shown on the RTA.
// Checked in the browser (download) and in the iOS app's path (the native share sheet, stubbed here).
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

// Parse a .crv: returns { header: {Line, Color, Show, Band}, rows: [[f, db]], blankAfterHeader, problems }
function parseCrv(text) {
  const lines = text.split('\n'); const header = {}; const problems = [];
  for (let i = 0; i < 4; i++) { const m = /^(Line|Color|Show|Band): (\S+)$/.exec(lines[i] || ''); if (m) header[m[1]] = m[2]; else problems.push('header line ' + (i + 1) + ': ' + lines[i]); }
  const blankAfterHeader = lines[4] === '';
  const rows = lines.slice(5).filter(l => l !== '').map(l => { const p = l.split('\t'); if (p.length !== 2 || / |,/.test(l)) problems.push('row: ' + JSON.stringify(l)); return p.map(Number); });
  return { header, rows, blankAfterHeader, problems };
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/index.html?frame=0&prewarm=3`;
  const b = await chromium.launch();
  try {
    for (const [res, band, n] of [[3, '3', 31], [1, '1', 10], [6, '6', null], [12, '12', null], [0, '3', 28]]) {
      console.log(`== 1/${res || 'GEQ'} view ==`);
      const c = await b.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true }); const p = await c.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(base + '&res=' + res); await p.waitForTimeout(400);
      await p.click('#freezeBtn');   // hold the trace so the file can be compared with the screen
      const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#smaartBtn')]);
      const name = dl.suggestedFilename(), text = fs.readFileSync(await dl.path(), 'utf8');
      const crv = parseCrv(text);
      const shown = await p.evaluate(() => { const r = PocketRTA.S.res, bands = r === 0 ? null : PocketRTA.BANDS[r]; return { disp: [...PocketRTA.R.disp].slice(0, 130), n: (bands || []).length }; });
      ok('file name ends in .crv', /^PocketRTA-\d{8}-\d{6}\.crv$/.test(name), name);
      ok('header: Line, Color, Show, Band', !crv.problems.filter(x => x.startsWith('header')).length && crv.header.Line === '2' && /^[0-9A-F]{8}$/.test(crv.header.Color) && crv.header.Show === '1', JSON.stringify(crv.header));
      ok(`Band is ${band}`, crv.header.Band === band, crv.header.Band);
      ok('blank line after the header', crv.blankAfterHeader);
      ok('rows are frequency<TAB>dB, no spaces or commas', !crv.problems.filter(x => x.startsWith('row')).length, crv.problems.slice(0, 3).join(' | '));
      ok('at least 2 rows', crv.rows.length >= 2, crv.rows.length);
      if (n) ok(`${n} bands`, crv.rows.length === n, crv.rows.length);
      ok('frequencies rise', crv.rows.every((r, i) => i === 0 || r[0] > crv.rows[i - 1][0]));
      ok('levels match the screen to 0.05 dB', crv.rows.every((r, i) => Math.abs(r[1] - shown.disp[i]) <= 0.05), JSON.stringify(crv.rows.slice(0, 3)) + ' vs ' + shown.disp.slice(0, 3).map(v => v.toFixed(2)));
      if (res === 3) ok('1/3-octave nominal frequencies (20, 25, 31.5 … 1000 … 20000)', crv.rows[0][0] === 20 && crv.rows.some(r => r[0] === 31.5) && crv.rows.some(r => r[0] === 1000) && crv.rows[crv.rows.length - 1][0] === 20000, crv.rows.map(r => r[0]).join(','));
      if (res === 0) ok('GEQ view: 31.5 Hz to 16 kHz', crv.rows[0][0] === 31.5 && crv.rows[crv.rows.length - 1][0] === 16000, crv.rows.map(r => r[0]).join(','));
      ok('no page errors', !errs.length, errs.join(' | '));
      await c.close();
    }

    console.log('== iOS app: the file goes to the native share sheet ==');
    {
      const c = await b.newContext({ viewport: { width: 390, height: 844 } }); const p = await c.newPage();
      // The app's injected Capacitor bridge, as in build 17 (no registerPlugin), recording what is sent to the Share plugin.
      await p.addInitScript(() => { window.__sent = []; window.Capacitor = { isNativePlatform: () => true, nativePromise: async (plugin, method, opts) => { __sent.push({ plugin, method, opts }); return { completed: true }; } }; });
      await p.goto(base + '&res=3'); await p.waitForTimeout(400);
      let downloaded = false; p.on('download', () => { downloaded = true; });
      await p.click('#smaartBtn'); await p.waitForTimeout(300);
      const all = await p.evaluate(() => window.__sent), sent = all.filter(x => x.plugin === 'Share');   // the app also asks the Pro plugin about purchases
      ok('calls Share.share once', sent.length === 1 && sent[0].method === 'share', JSON.stringify(all).slice(0, 200));
      const f = sent[0] && sent[0].opts.files && sent[0].opts.files[0];
      ok('one .crv file', f && /\.crv$/.test(f.name), f && f.name);
      const text = f ? Buffer.from(f.data, 'base64').toString('utf8') : '';
      const crv = parseCrv(text);
      ok('its contents are a valid Smaart curve', !crv.problems.length && crv.header.Band === '3' && crv.rows.length === 31, crv.problems.join(' | '));
      ok('no download in the app', !downloaded);
      ok('audio stays as in build 17 (only the Share and Pro plugins are called)', all.every(x => x.plugin === 'Share' || x.plugin === 'Pro'), JSON.stringify(all.map(x => x.plugin + '.' + x.method)));
      await c.close();
    }

    console.log('== nothing measured yet ==');
    {
      const c = await b.newContext({ viewport: { width: 390, height: 844 } }); const p = await c.newPage();
      await p.goto(`http://127.0.0.1:${server.address().port}/index.html?frame=0`);
      await p.evaluate(() => { PocketRTA.R.disp.fill(-300); PocketRTA.R.frozen = true; });
      let downloaded = false; p.on('download', () => { downloaded = true; });
      await p.click('#smaartBtn'); await p.waitForTimeout(300);
      ok('no file, a message instead', !downloaded && /Nothing to export/.test(await p.textContent('#toast')), await p.textContent('#toast'));
      await c.close();
    }
  } finally { await b.close(); server.close(); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
