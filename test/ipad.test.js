// iPad: the app fills the whole screen (no phone-shaped demo frame) in portrait, landscape and Split View,
// every control stays on screen, and the RTA plot grows with the screen.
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

// What the iOS app looks like to the page: Capacitor says it is native. As in build 17, it has no registerPlugin, so
// native-bridge.js stops with that error and PocketRTANative stays undefined; that one error is expected.
const IN_APP = () => { window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' }; };

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/index.html?prewarm=3`;
  const b = await chromium.launch();
  try {
    const sizes = [['iPad 11" portrait', 820, 1180], ['iPad 11" landscape', 1180, 820], ['iPad 13" portrait', 1032, 1376],
      ['iPad 13" landscape', 1376, 1032], ['iPad mini portrait', 744, 1133], ['Split View half', 590, 820], ['Slide Over', 320, 820]];
    for (const [name, w, h] of sizes) {
      const c = await b.newContext({ viewport: { width: w, height: h } }); const p = await c.newPage();
      const errs = []; p.on('pageerror', e => { if (!/registerPlugin/.test(e.message)) errs.push(e.message); });
      await p.addInitScript(IN_APP);
      await p.goto(url); await p.waitForTimeout(400);
      const m = await p.evaluate(() => {
        const box = s => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
        const btns = [...document.querySelectorAll('[data-screen="rta"] button, .tabbar button')].filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return { id: e.id || e.textContent.trim(), l: r.left, r: r.right, t: r.top, b: r.bottom }; });
        return { framed: document.body.classList.contains('framed'), app: box('.app'), plot: box('#rtaCanvas'), btns,
          sx: document.documentElement.scrollWidth, vw: innerWidth, vh: innerHeight };
      });
      ok(`${name}: no phone frame in the app`, !m.framed);
      ok(`${name}: app fills the screen`, m.app && Math.abs(m.app.w - m.vw) < 2 && Math.abs(m.app.h - m.vh) < 2, JSON.stringify(m.app));
      ok(`${name}: no sideways scrolling`, m.sx <= m.vw, `${m.sx} > ${m.vw}`);
      const off = m.btns.filter(x => x.l < -1 || x.r > m.vw + 1 || x.t < -1 || x.b > m.vh + 1);
      ok(`${name}: every RTA control on screen`, m.btns.length > 8 && off.length === 0, JSON.stringify(off));
      ok(`${name}: plot uses the space`, m.plot && m.plot.w > m.vw * 0.85 && m.plot.h > m.vh * 0.25, JSON.stringify(m.plot));
      ok(`${name}: no page errors`, errs.length === 0, errs.join('; '));
      await c.close();
    }
    // Rotating keeps the plot sharp: the canvas is redrawn at the new size.
    const c = await b.newContext({ viewport: { width: 820, height: 1180 } }); const p = await c.newPage();
    await p.addInitScript(IN_APP); await p.goto(url); await p.waitForTimeout(300);
    await p.setViewportSize({ width: 1180, height: 820 }); await p.waitForTimeout(300);
    const cv = await p.evaluate(() => { const e = document.querySelector('#rtaCanvas'), r = e.getBoundingClientRect(); return { px: e.width, css: r.width, dpr: devicePixelRatio }; });
    ok('rotate to landscape: plot redrawn at the new width', Math.abs(cv.px - cv.css * cv.dpr) <= 2, JSON.stringify(cv));
    // The website demo still shows the phone frame on a wide screen (only the app fills the screen).
    const d = await b.newPage({ viewport: { width: 1180, height: 820 } }); await d.goto(url); await d.waitForTimeout(300);
    ok('website demo keeps its phone frame', await d.evaluate(() => document.body.classList.contains('framed')));
  } finally { await b.close(); server.close(); }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
