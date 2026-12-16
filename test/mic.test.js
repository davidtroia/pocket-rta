// Microphone start-up inside the iOS app, with a stub of the native bridge (window.PocketRTANative)
// and Chromium's fake capture device playing a 1 kHz tone as the microphone.
// Covers: permission asked at launch with no tap, live RTA and SPL readings, the "Tap to start listening" screen when
// audio cannot start without a tap, the denied screen with Open Settings, pause/resume, and restart after the background.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { writeWav, sine } = require('./wav');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((q, r) => {
  const p = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(r);
});
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ' ' + extra}`); };

// perm: what iOS reports at launch; answer: what the system prompt returns. Calls are logged in window.__calls.
const STUB = (perm, answer) => `
  window.__calls = [];
  window.PocketRTANative = {
    price: '$1.99',
    isPro: async () => false, buyPro: async () => false, restorePro: async () => false,
    prepareAudio: async () => { __calls.push('prepare'); },
    micPermission: async () => { __calls.push('permission'); return localStorage.getItem('stubPerm') || '${perm}'; },
    requestMic: async () => { __calls.push('request'); localStorage.setItem('stubPerm', '${answer}'); return '${answer}'; },
    openSettings: async () => { __calls.push('settings'); },
  };`;
// Make getUserMedia fail as WebKit does when iOS has the microphone switched off.
const DENY_GUM = `navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); };`;
// Audio that cannot start until the user taps, as WebKit does when it requires a gesture (headless Chromium ignores its own autoplay flag).
const NEED_TAP = `(() => {
  const AC = window.AudioContext; let tapped = false;
  addEventListener('pointerdown', () => { tapped = true; }, true);
  window.AudioContext = class extends AC {
    constructor(o) { super(o); if (!tapped) this.suspend(); }
    resume() { return tapped ? super.resume() : Promise.resolve(); }
  };
})();`;
// Hide or show the page as iOS does when the app goes to the background and back.
const setHidden = (p, h) => p.evaluate(h => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }, h);

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/index.html?frame=0`;
  const wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prta-mic-')), 'tone.wav'); writeWav(wav, sine(1000, -26, 12));
  const args = () => ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--autoplay-policy=no-user-gesture-required'];
  const open = async (b, init) => {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] }); const p = await c.newPage();
    p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
    for (const s of [].concat(init)) await p.addInitScript(s);
    await p.goto(url); return p;
  };
  const gate = p => p.evaluate(() => { const g = document.querySelector('#micGate'); return g.hidden ? '' : g.classList.contains('denied') ? 'denied' : 'start'; });
  const live = p => p.waitForFunction(() => PocketRTA.A.src === 'mic' && PocketRTA.A.ctx.state === 'running', null, { timeout: 10000 }).then(() => true, () => false);
  const label = p => p.evaluate(() => document.querySelector('#srcLabel').textContent);

  let b = await chromium.launch({ args: args() });
  try {
    console.log('== first launch: permission asked at once, then live with no tap ==');
    let p = await open(b, STUB('prompt', 'granted'));
    ok('the microphone starts by itself', await live(p));
    ok('iOS permission prompt shown at launch, before any tap', (await p.evaluate(() => __calls)).includes('request'));
    ok('no start screen', (await gate(p)) === '');
    ok('chip reads MIC ON', (await label(p)) === 'MIC ON', await label(p));
    await p.waitForTimeout(1500);
    const spl = await p.evaluate(() => 10 * Math.log10(PocketRTA.L.tw.Zfast));
    ok('live SPL reading from the tone (94 dB LZF)', Math.abs(spl - 94) < 1, spl.toFixed(2));
    await p.evaluate(() => PocketRTA.show('spl')); await p.waitForTimeout(300);
    const shown = await p.evaluate(() => document.querySelector('#splValue').textContent);
    ok('SPL screen shows the reading', /^\d+\.\d$/.test(shown) && Math.abs(Number(shown) - 94) < 25, shown);
    ok('SPL measured on the audio thread (AudioWorklet)', await p.evaluate(() => !!PocketRTA.A.splNode));
    const rta = await p.evaluate(() => Math.max(...PocketRTA.R.disp));
    ok('live RTA bands', rta > 60, rta.toFixed(1));

    console.log('\n== pause and resume with the chip ==');
    await p.click('#srcChip');
    ok('tap pauses: chip reads MIC OFF', (await label(p)) === 'MIC OFF' && (await p.evaluate(() => PocketRTA.A.src)) === 'off', await label(p));
    ok('paused: no simulated signal inside the app', await p.evaluate(() => !PocketRTA.A.stream));
    const held = await p.evaluate(() => PocketRTA.L.T); await p.waitForTimeout(400);
    ok('paused: readings hold', (await p.evaluate(() => PocketRTA.L.T)) === held);
    await p.click('#srcChip');
    ok('tap resumes', await live(p));

    console.log('\n== background and back ==');
    await setHidden(p, true);
    ok('microphone released in the background', await p.evaluate(() => !PocketRTA.A.stream && PocketRTA.A.src === 'off'));
    await setHidden(p, false);
    ok('listening again on return', await live(p));
    ok('no second permission prompt', (await p.evaluate(() => __calls.filter(c => c === 'request').length)) === 1);
    ok('no page errors', !p.errs.length, p.errs.join(' | '));

    console.log('\n== later launches: permission already granted ==');
    p = await open(b, STUB('granted', 'granted'));
    ok('live at launch', await live(p));
    ok('no prompt when already granted', !(await p.evaluate(() => __calls)).includes('request'));

    console.log('\n== permission denied ==');
    p = await open(b, STUB('prompt', 'denied'));
    await p.waitForFunction(() => !document.querySelector('#micGate').hidden, null, { timeout: 5000 }).catch(() => {});
    ok('denied screen shown', (await gate(p)) === 'denied');
    ok('with an Open Settings button', (await p.evaluate(() => document.querySelector('#gateGo').textContent)) === 'Open Settings');
    await p.click('#gateGo');
    ok('Open Settings opens the app page in Settings', (await p.evaluate(() => __calls)).includes('settings'));
    ok('microphone stays off', (await label(p)) === 'MIC OFF');
    await p.click('#gateAlt');
    ok('Not now closes it', (await gate(p)) === '');

    console.log('\n== denied by WebKit although iOS says granted ==');
    p = await open(b, [STUB('granted', 'granted'), DENY_GUM]);
    await p.waitForTimeout(800);
    ok('denied screen shown', (await gate(p)) === 'denied');
    ok('no page errors', !p.errs.length, p.errs.join(' | '));
  } finally { await b.close(); }

  console.log('\n== WebKit needs a tap before audio can start ==');
  b = await chromium.launch({ args: args() });
  try {
    const p = await open(b, [STUB('granted', 'granted'), NEED_TAP]);
    await p.waitForFunction(() => !document.querySelector('#micGate').hidden, null, { timeout: 5000 }).catch(() => {});
    ok('"Tap to start listening" screen shown', (await gate(p)) === 'start', await gate(p));
    ok('says Tap to start listening', (await p.evaluate(() => document.querySelector('#gateTitle').textContent)) === 'Tap to start listening');
    await p.mouse.click(195, 300);   // anywhere on the screen
    ok('one tap: live', await live(p));
    ok('screen gone', (await gate(p)) === '');
    ok('no page errors', !p.errs.length, p.errs.join(' | '));
  } finally { await b.close(); }

  console.log('\n== browser (no native bridge): unchanged ==');
  b = await chromium.launch({ args: args() });
  try {
    const p = await open(b, []);
    await p.waitForTimeout(500);
    ok('starts on the simulated signal', (await p.evaluate(() => PocketRTA.A.src)) === 'sim' && (await label(p)) === 'SIM');
    ok('no start screen', (await gate(p)) === '');
  } finally { await b.close(); }

  server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
