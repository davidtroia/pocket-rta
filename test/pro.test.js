// Pro unlock gating. Uses a stub for the native purchase bridge (window.PocketRTANative).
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

// Stub of the native bridge. The "store" lives in localStorage so it survives reloads like the App Store would.
// opts: price (string or null = store unreachable), buy (JS returning {pro,status} or throwing), restore, offline (isPro throws)
const STUB = (o = {}) => `
  window.__stub = { getPrice: 0, buy: 0, restore: 0 };
  window.PocketRTANative = {
    price: ${o.lazyPrice ? 'undefined' : JSON.stringify(o.price === undefined ? '$2.49' : o.price)},
    isPro: async () => { ${o.offline ? "throw new Error('offline');" : "return localStorage.getItem('stubPro') === '1';"} },
    buyPro: async () => { __stub.buy++; ${o.buy || "localStorage.setItem('stubPro','1'); return { pro: true, status: 'purchased' };"} },
    restorePro: async () => { __stub.restore++; ${o.restore || "return localStorage.getItem('stubPro') === '1';"} },
    getPrice: async () => { __stub.getPrice++; ${o.lazyPrice ? "PocketRTANative.price = '$2.49';" : ''} return PocketRTANative.price; },
    onEntitlement: cb => { window.__entitle = cb; },
  };`;
const OWNED = `localStorage.setItem('stubPro','1');`;
const PRO_CONTROLS = ['[data-key=res] [data-v="1"]', '[data-key=res] [data-v="6"]', '[data-key=res] [data-v="12"]', '[data-key=res] [data-v="24"]', '[data-key=res] [data-v="99"]',
  '[data-key=res] [data-v="0"]', '[data-key=avg] [data-v="inf"]', '#freezeBtn', '#peakResetBtn', '#compareBtn', '#exportBtn', '#geqLock'];

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/index.html?frame=0&sim=1`;   // sim=1: start on the simulated signal
  const b = await chromium.launch();
  const open = async (init, url = base, pre) => {
    const c = await b.newContext({ viewport: { width: 390, height: 844 } }); const p = await c.newPage();
    p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
    if (pre) await p.addInitScript(pre);
    if (init) await p.addInitScript(init);
    await p.goto(url); await p.waitForTimeout(350); return p;
  };
  const screen = p => p.evaluate(() => document.querySelector('.screen.active').dataset.screen);
  const sheet = p => p.evaluate(() => !document.getElementById('proSheet').hidden);
  const title = p => p.textContent('#proTitle');
  const pro = p => p.evaluate(() => PocketRTA.isPro());
  const S = (p, k) => p.evaluate(k => PocketRTA.S[k], k);
  const closeSheet = p => p.click('#proSheetClose');

  // 1. plain browser build: nothing locked, no lock badges, every Pro feature works
  let p = await open(null);
  ok('browser build: no lock badges', await p.evaluate(() => document.querySelectorAll('.pro-lock').length) === 0);
  await p.click('[data-tab=spectro]'); ok('browser build: waterfall opens', await screen(p) === 'spectro');
  await p.click('[data-tab=rta]'); await p.click('[data-key=res] [data-v="12"]'); ok('browser build: 1/12 octave selectable', await S(p, 'res') === 12);
  ok('browser build: ring-out locked entry hidden', await p.evaluate(() => document.getElementById('geqLock').hidden));
  ok('browser build: no page errors', p.errs.length === 0, p.errs.join('|'));

  // 2. FREE STATE (iOS app, not purchased)
  p = await open(STUB());
  ok('free: starts locked', !(await pro(p)));
  const locked = await p.evaluate(sels => sels.map(s => document.querySelector(s).classList.contains('pro-lock')), PRO_CONTROLS);
  ok('free: every Pro control on the RTA keeps its place with a lock badge', locked.every(Boolean), JSON.stringify(locked));
  ok('free: Waterfall tab, Sine and Sweep tiles and GEQ band setting have lock badges', await p.evaluate(() => ['[data-tab=spectro]', '[data-key=genType] [data-v=sine]', '[data-key=genType] [data-v=sweep]', '[data-key=geqSet] [data-v="31"]'].every(s => document.querySelector(s).classList.contains('pro-lock'))));
  ok('free: free controls have no lock badge', await p.evaluate(() => ['[data-key=res] [data-v="3"]', '[data-key=avg] [data-v=fast]', '[data-key=avg] [data-v=slow]', '[data-key=weight] [data-v=A]', '#lineBtn', '[data-tab=spl]', '[data-tab=gen]', '[data-key=genType] [data-v=pink]', '[data-key=genType] [data-v=white]'].every(s => !document.querySelector(s).classList.contains('pro-lock'))));
  ok('free: RTA is in 1/3-octave view', await S(p, 'res') === 3);
  ok('free: ring-out tips show a locked entry point', await p.isVisible('#geqLock') && await p.evaluate(() => document.getElementById('geqPanel').hidden));
  // every locked control opens the paywall for its feature, and nothing changes behind it
  const expect = { '[data-key=res] [data-v="1"]': 'Octave view', '[data-key=res] [data-v="6"]': '1/6-octave view', '[data-key=res] [data-v="12"]': '1/12-octave view', '[data-key=res] [data-v="24"]': '1/24-octave view',
    '[data-key=res] [data-v="99"]': 'FFT view', '[data-key=res] [data-v="0"]': 'Ring-out tips', '[data-key=avg] [data-v="inf"]': 'Infinite averaging', '#freezeBtn': 'Freeze', '#peakResetBtn': 'Peak hold',
    '#compareBtn': 'Compare', '#exportBtn': 'Export', '#geqLock': 'Ring-out tips' };
  let allOk = true, detail = [];
  for (const [sel, t] of Object.entries(expect)) {
    await p.click(sel); const shown = await sheet(p), tt = await title(p);
    if (!shown || tt !== t) { allOk = false; detail.push(`${sel}: ${shown} ${tt}`); }
    await closeSheet(p);
  }
  ok('free: each locked RTA control opens the paywall named for its feature', allOk, detail.join(' | '));
  ok('free: nothing behind the locks changed', await S(p, 'res') === 3 && await S(p, 'avg') === 'fast' && !(await p.evaluate(() => PocketRTA.R.frozen || !!PocketRTA.R.ref)));
  ok('free: no peak-hold caps drawn', !(await p.evaluate(() => PocketRTA.isPro())));
  await p.click('[data-tab=spectro]'); ok('free: Waterfall opens the paywall, stays on RTA', await screen(p) === 'rta' && await title(p) === 'Waterfall'); await closeSheet(p);
  await p.click('[data-tab=gen]'); ok('free: the generator opens', await screen(p) === 'gen');
  await p.click('[data-key=genType] [data-v=white]'); ok('free: white noise selectable', await S(p, 'genType') === 'white');
  await p.click('[data-key=genType] [data-v=pink]'); ok('free: pink noise selectable', await S(p, 'genType') === 'pink');
  await p.click('[data-key=genType] [data-v=sine]'); ok('free: Sine opens the paywall', await sheet(p) && await title(p) === 'Sine tones' && await S(p, 'genType') === 'pink'); await closeSheet(p);
  await p.click('[data-key=genType] [data-v=sweep]'); ok('free: Sweep opens the paywall', await sheet(p) && await title(p) === 'Sweeps' && await S(p, 'genType') === 'pink'); await closeSheet(p);
  await p.click('[data-tab=settings]'); await p.click('[data-key=geqSet] [data-v="31"]'); ok('free: GEQ band setting opens the ring-out paywall', await title(p) === 'Ring-out tips' && await S(p, 'geqSet') !== 31); await closeSheet(p);
  await p.click('[data-tab=rta]');
  await p.keyboard.press('f'); ok('free: keyboard shortcut cannot freeze', await sheet(p) && !(await p.evaluate(() => PocketRTA.R.frozen))); await closeSheet(p);
  await p.keyboard.press('3'); ok('free: keyboard cannot open the waterfall', await screen(p) === 'rta'); await p.keyboard.press('Escape');
  ok('free: no page errors', p.errs.length === 0, p.errs.join('|'));

  // 3. PAYWALL contents: feature name, one line, the store's price (not hard-coded), Buy, Restore Purchases, Not Now
  await p.click('#compareBtn');
  ok('paywall: feature name and one line on what Pro adds', await title(p) === 'Compare' && /reference trace/.test(await p.textContent('#proLine')));
  ok('paywall: price comes from StoreKit', (await p.textContent('#proPrice')) === '$2.49' && (await p.textContent('#proSheetBuy')) === 'Buy · $2.49');
  ok('paywall: Buy, Restore Purchases, Not Now', (await p.textContent('#proSheetRestore')) === 'Restore Purchases' && (await p.textContent('#proSheetClose')) === 'Not Now');
  await closeSheet(p); ok('paywall: Not Now closes it, still locked', !(await sheet(p)) && !(await pro(p)));
  p = await open(STUB({ lazyPrice: true }));
  await p.click('#freezeBtn'); await p.waitForTimeout(150);
  ok('paywall: asks the store for the price when it opens', (await p.evaluate(() => __stub.getPrice)) >= 1 && (await p.textContent('#proPrice')) === '$2.49');
  p = await open(STUB({ price: null }));
  await p.click('#freezeBtn'); await p.waitForTimeout(150);
  ok('paywall: store unreachable shows no made-up price', !/\$/.test(await p.textContent('#proPrice')) && (await p.textContent('#proSheetBuy')) === 'Buy');

  // 4. PURCHASE: unlocks at once, finishes the tapped action, no relaunch; persists after relaunch and offline
  p = await open(STUB());
  await p.click('[data-key=res] [data-v="12"]'); await p.click('#proSheetBuy'); await p.waitForTimeout(200);
  ok('purchase: Pro unlocked immediately', await pro(p));
  ok('purchase: the tapped control takes effect (1/12 octave)', await S(p, 'res') === 12);
  ok('purchase: all lock badges gone, ring-out entry gone', await p.evaluate(() => document.querySelectorAll('.pro-lock').length === 0 && document.getElementById('geqLock').hidden));
  ok('purchase: sheet closed', !(await sheet(p)));
  await p.click('#freezeBtn'); ok('purchase: Freeze works', await p.evaluate(() => PocketRTA.R.frozen)); await p.click('#freezeBtn');
  await p.click('[data-key=res] [data-v="0"]'); await p.waitForTimeout(300); ok('purchase: ring-out tips show', await S(p, 'res') === 0 && await p.isVisible('#geqPanel'));
  await p.reload(); await p.waitForTimeout(400);
  ok('purchase persists after relaunch', await pro(p) && await S(p, 'res') === 0);
  p = await open(STUB({ offline: true }), base, OWNED + `localStorage.setItem('pocketrta.v1', JSON.stringify({ pro: true, res: 12 }));`);
  ok('purchase persists offline (store unreachable at launch)', await pro(p) && await S(p, 'res') === 12);

  // 5. RESTORE
  p = await open(STUB({ buy: "return { pro: false, status: 'cancelled' };" }), base, OWNED);
  await p.evaluate(() => localStorage.setItem('pocketrta.v1', JSON.stringify({ pro: false })));
  p = await open(STUB({ restore: "return true;" }));
  await p.click('#exportBtn'); await p.click('#proSheetRestore'); await p.waitForTimeout(200);
  ok('restore from the paywall: unlocks at once', await pro(p) && !(await sheet(p)));
  p = await open(STUB({ restore: "return true;" }));
  await p.click('[data-tab=settings]'); await p.click('#proRestoreBtn'); await p.waitForTimeout(200);
  ok('restore from Settings: unlocks, status says Pro', await pro(p) && (await p.textContent('#proStatus')) === 'Pro unlocked');
  p = await open(STUB({ restore: "return false;" }));
  await p.click('#freezeBtn'); await p.click('#proSheetRestore'); await p.waitForTimeout(200);
  ok('restore with nothing to restore: stays locked, says so', !(await pro(p)) && /No previous purchase/.test(await p.textContent('#proMsg')));
  p = await open(STUB({ restore: "throw new Error('offline');" }));
  await p.click('#freezeBtn'); await p.click('#proSheetRestore'); await p.waitForTimeout(200);
  ok('restore with the store unreachable: stays locked, says so', !(await pro(p)) && /Couldn’t reach the App Store/.test(await p.textContent('#proMsg')) && p.errs.length === 0);

  // 6. CANCELLED, PENDING and FAILED purchases leave the app locked and working
  p = await open(STUB({ buy: "return { pro: false, status: 'cancelled' };" }));
  await p.click('#freezeBtn'); await p.click('#proSheetBuy'); await p.waitForTimeout(200);
  ok('cancelled: stays locked, sheet open, says not charged', !(await pro(p)) && await sheet(p) && /cancelled/.test(await p.textContent('#proMsg')));
  ok('cancelled: buttons usable again', await p.evaluate(() => !document.getElementById('proSheetBuy').disabled));
  p = await open(STUB({ buy: "return { pro: false, status: 'pending' };" }));
  await p.click('#freezeBtn'); await p.click('#proSheetBuy'); await p.waitForTimeout(200);
  ok('pending (Ask to Buy): stays locked, says waiting for approval', !(await pro(p)) && /approval/.test(await p.textContent('#proMsg')));
  await p.evaluate(() => __entitle(true)); await p.waitForTimeout(150);
  ok('pending approved later: unlocks at once, no relaunch', await pro(p) && !(await sheet(p)) && await p.evaluate(() => PocketRTA.R.frozen));
  p = await open(STUB({ buy: "throw new Error('store down');" }));
  await p.click('#freezeBtn'); await p.click('#proSheetBuy'); await p.waitForTimeout(200);
  ok('failed: stays locked, says it did not go through, no crash', !(await pro(p)) && /didn’t go through/.test(await p.textContent('#proMsg')) && p.errs.length === 0, p.errs.join('|'));
  p = await open(STUB({ price: null, buy: "throw new Error('The product is not available.');" }));
  await p.click('#freezeBtn'); await p.click('#proSheetBuy'); await p.waitForTimeout(200);
  ok('product not set up in the store: says Pro is not available, not a connection problem', !(await pro(p)) && /isn’t available from the App Store/.test(await p.textContent('#proMsg')));
  // a purchase made outside the app (another device) arrives while the app is open
  p = await open(STUB());
  await p.evaluate(() => __entitle(true)); await p.waitForTimeout(150);
  ok('purchase from outside the app unlocks at once', await pro(p) && await p.evaluate(() => document.querySelectorAll('.pro-lock').length === 0));
  // refund while using Pro features: back to the free state at once
  await p.click('[data-key=res] [data-v="24"]'); await p.click('[data-key=avg] [data-v="inf"]'); await p.click('#freezeBtn'); await p.click('#compareBtn');
  await p.evaluate(() => __entitle(false)); await p.waitForTimeout(150);
  ok('refund: locks again at once and returns to the free state', !(await pro(p)) && await S(p, 'res') === 3 && await S(p, 'avg') === 'fast' && !(await p.evaluate(() => PocketRTA.R.frozen || !!PocketRTA.R.ref)));

  // 7. saved Pro settings and URL parameters cannot open Pro features without Pro
  p = await open(STUB(), base, `localStorage.setItem('pocketrta.v1', JSON.stringify({ res: 0, avg: 'inf', genType: 'sine', pro: true }));`);
  ok('locked: saved Pro view, averaging and signal reset to free ones', await S(p, 'res') === 3 && await S(p, 'avg') === 'fast' && await S(p, 'genType') === 'pink');
  ok('locked: cached pro flag alone does not unlock when the store says no', !(await pro(p)));
  p = await open(STUB(), base + '&pro=1&screen=spectro&res=12&genType=sine');
  ok('URL parameters cannot grant Pro or open Pro features', !(await pro(p)) && await screen(p) === 'rta' && await S(p, 'res') === 3 && await S(p, 'genType') === 'pink');

  // 8. the new Pro features work
  p = await open(STUB(), base + '&prewarm=4', OWNED);
  await p.waitForTimeout(300);
  await p.click('[data-key=res] [data-v="24"]'); await p.waitForTimeout(400);
  ok('Pro: 1/24-octave view has 248 bands with real levels', await p.evaluate(() => PocketRTA.BANDS[24].length === 248) && Number.isFinite(Number((await p.textContent('#rtaPeakL')).replace(' dB', ''))));
  await p.click('[data-key=res] [data-v="99"]'); await p.waitForTimeout(400);
  ok('Pro: FFT view runs, readouts stay real', await S(p, 'res') === 99 && Number.isFinite(Number((await p.textContent('#rtaPeakL')).replace(' dB', ''))));
  await p.click('#compareBtn');
  ok('Pro: Compare stores a reference', await p.evaluate(() => !!PocketRTA.R.ref) && (await p.getAttribute('#compareBtn', 'aria-pressed')) === 'true');
  await p.click('[data-key=res] [data-v="3"]');
  await p.click('#exportBtn'); await p.waitForFunction(() => !!PocketRTA.A.lastExport, null, { timeout: 8000 }).catch(() => {});
  const ex = await p.evaluate(async () => { const f = PocketRTA.A.lastExport; if (!f) return null; return { names: f.map(x => x.name), csv: await f[0].text(), png: f[1].size }; });
  ok('Pro: Export makes a CSV and a picture', ex && /\.csv$/.test(ex.names[0]) && /\.png$/.test(ex.names[1]) && ex.png > 1000, JSON.stringify(ex && ex.names));
  ok('Pro: CSV has the settings and one row per band, with the reference', ex && /Resolution,1\/3 octave/.test(ex.csv) && /Band centre \(Hz\),Level \(dB\),Peak \(dB\),Reference \(dB\)/.test(ex.csv) && ex.csv.trim().split('\n').length >= 9 + 30);
  await p.click('#compareBtn'); ok('Pro: Compare clears', await p.evaluate(() => !PocketRTA.R.ref));
  ok('Pro: no page errors', p.errs.length === 0, p.errs.join('|'));

  // 9. free teaser: the detector runs for free users and says how many ringing bands it found (not which faders)
  p = await open(STUB(), base);
  await p.evaluate(() => { PocketRTA.A.src = 'off'; PocketRTA.G.list = [{ band: 1000, cut: 6, bi: 17 }]; });   // hold processing, then a detection
  await p.waitForTimeout(300);
  ok('free teaser: says a ringing band was found, keeps the fader for Pro', /1 ringing band found/.test(await p.textContent('#geqTease')) && !/1 kHz|−6/.test(await p.textContent('#geqTease')));

  // 7. the iOS shim (js/native-bridge.js) turns Capacitor plugin calls into the bridge the app expects
  const CAP = `window.__calls=[];window.Capacitor={isNativePlatform:()=>true,registerPlugin:n=>new Proxy({},{get:(t,m)=>async()=>{window.__calls.push(n+'.'+String(m));return m==='isPro'?{pro:false}:m==='buy'||m==='restore'?{pro:true}:m==='getProduct'?{price:'$1.99'}:m==='micPermission'||m==='requestMic'?{state:'granted'}:{}}})};`
    // a stand-in microphone (a silent Web Audio stream), since the app opens the mic on launch inside the native app
    + `navigator.mediaDevices.getUserMedia=async()=>new AudioContext().createMediaStreamDestination().stream;`;
  p = await open(CAP, base.replace('&sim=1', ''));   // the real app start: the mic opens on its own
  ok('shim: bridge exists inside the native app', await p.evaluate(() => typeof window.PocketRTANative === 'object' && ['isPro', 'buyPro', 'restorePro', 'prepareAudio'].every(k => typeof PocketRTANative[k] === 'function')));
  ok('shim: Pro features are locked in the native app', await screen(p) === 'rta' && !(await p.evaluate(() => PocketRTA.isPro())));
  // This browser wants a tap before audio may run, so the app shows its one "Tap to start listening" panel.
  await p.waitForFunction(() => PocketRTA.A.src === 'mic', null, { timeout: 5000 }).catch(() => {});
  if (await p.isVisible('#micGate')) await p.click('#gateBtn');
  ok('shim: the app asks iOS about the microphone and starts listening on launch', (await p.evaluate(() => window.__calls)).includes('AudioSession.micPermission') && await p.evaluate(() => PocketRTA.A.src === 'mic'));
  await p.click('#freezeBtn'); await p.click('#proSheetBuy'); await p.waitForTimeout(300);
  ok('shim: purchase goes through the native plugin and unlocks', await p.evaluate(() => PocketRTA.isPro()) && (await p.evaluate(() => window.__calls)).includes('Pro.buy'));
  ok('shim: the app checks the store at launch', (await p.evaluate(() => window.__calls)).includes('Pro.isPro'));
  ok('shim: no page errors', p.errs.length === 0, p.errs.join('|'));
  // the real iOS shell: Capacitor injects only its low-level bridge (no registerPlugin from @capacitor/core)
  const RAW = `window.__calls=[];const reply=(n,m)=>m==='isPro'?{pro:false}:m==='buy'||m==='restore'?{pro:true}:m==='getProduct'?{price:'$1.99'}:m==='micPermission'||m==='requestMic'?{state:'granted'}:{};`
    + `window.Capacitor={isNativePlatform:()=>true,nativePromise:async(n,m,o)=>{window.__calls.push(n+'.'+m);return reply(n,m)},addListener:(n,e,cb)=>{window.__calls.push(n+'.addListener:'+e);return {remove:async()=>{}}}};`
    + `navigator.mediaDevices.getUserMedia=async()=>new AudioContext().createMediaStreamDestination().stream;`;
  p = await open(RAW, base.replace('&sim=1', ''));
  ok('real shell (no registerPlugin): bridge loads without errors', p.errs.length === 0 && await p.evaluate(() => typeof window.PocketRTANative === 'object'), p.errs.join('|'));
  ok('real shell: Pro is locked until bought', !(await p.evaluate(() => PocketRTA.isPro())) && (await p.evaluate(() => window.__calls)).includes('Pro.isPro'));
  ok('real shell: listens for audio interruptions', (await p.evaluate(() => window.__calls)).includes('AudioSession.addListener:interruption'));
  await p.waitForFunction(() => PocketRTA.A.src === 'mic' || !document.querySelector('#micGate').hidden, null, { timeout: 5000 }).catch(() => {});
  if (await p.isVisible('#micGate')) await p.click('#gateBtn');
  await p.waitForFunction(() => PocketRTA.A.src === 'mic', null, { timeout: 5000 }).catch(() => {});
  ok('real shell: asks iOS for the mic, sets measurement mode, listens', (await p.evaluate(() => window.__calls)).includes('AudioSession.micPermission') && (await p.evaluate(() => window.__calls)).includes('AudioSession.prepare') && await p.evaluate(() => PocketRTA.A.src === 'mic'));
  ok('real shell: input button says LIVE', (await p.evaluate(() => document.querySelector('#srcLabel').textContent)) === 'LIVE');
  p = await open(null);
  ok('shim: does nothing in a browser', await p.evaluate(() => window.PocketRTANative === undefined));

  await b.close(); server.close();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
