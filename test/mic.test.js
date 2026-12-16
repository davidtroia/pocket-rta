// Microphone start-up in the iOS app. Real Chromium and the real getUserMedia path (a fake capture device plays a
// 1 kHz tone at -26 dBFS, i.e. 94 dB SPL at the default offset), with a stub for the native permission bridge
// (window.PocketRTANative) standing in for iOS. Checks: the app opens straight into a live reading, asks for permission
// on first launch, explains a denial with an Open Settings button, falls back to a full-screen "tap to start" when audio
// needs a gesture, keeps the input button as pause/resume, lets go of the mic in the background and takes it back.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prta-mic-'));
const wav = path.join(tmp, 'tone.wav'); writeWav(wav, sine(1000, -26, 12));
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? ': ' + extra : ''}`); };

// The stub keeps a call log and a permission state the test can change. document.hidden is made controllable so the
// test can send the app to the background and back.
const STUB = state => `
  window.__perm = ${JSON.stringify(state)}; window.__calls = []; window.__hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__hidden ? 'hidden' : 'visible') });
  window.PocketRTANative = {
    isPro: async () => true, buyPro: async () => true, restorePro: async () => true, prepareAudio: async () => {},
    micPermission: async () => { __calls.push('micPermission'); return __perm; },
    requestMic: async () => { __calls.push('requestMic'); if (__perm === 'undetermined') __perm = 'granted'; return __perm; },
    openSettings: async () => { __calls.push('openSettings'); },
    onInterruption: cb => { window.__interrupt = cb; },
  };`;

const HIDDEN = `window.__hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__hidden ? 'hidden' : 'visible') });`;

async function app(state, fn, opts = {}) {
  // opts.web: a plain browser, no native bridge. opts.deny: the browser blocks the microphone.
  const args = ['--use-fake-device-for-media-stream', ...(opts.deny ? [] : ['--use-fake-ui-for-media-stream']), `--use-file-for-fake-audio-capture=${wav}`,
    `--autoplay-policy=${opts.gesture ? 'user-gesture-required' : 'no-user-gesture-required'}`];
  const b = await chromium.launch({ args });
  try {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, permissions: opts.deny ? [] : ['microphone'] });
    const p = await c.newPage(); const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.addInitScript(opts.web ? HIDDEN : STUB(state));
    // opts.skew: an engine whose AnalyserNode reads that many dB too high (the self-check must find and undo it)
    if (opts.skew) await p.addInitScript(`{ const f = AnalyserNode.prototype.getFloatFrequencyData;
      AnalyserNode.prototype.getFloatFrequencyData = function (d) { f.call(this, d); for (let i = 0; i < d.length; i++) d[i] += ${opts.skew}; }; }`);
    // An engine like WKWebView can be configured to keep audio suspended until the first tap. Chromium lets audio run
    // while the mic is open, so model that engine: contexts start suspended and resume() waits for a tap.
    if (opts.gesture) await p.addInitScript(`
      window.__tapped = false; addEventListener('pointerdown', () => { window.__tapped = true; }, true);
      const AC = window.AudioContext, resume = AC.prototype.resume;
      AC.prototype.resume = function () { return window.__tapped ? resume.call(this) : new Promise(() => {}); };
      window.AudioContext = class extends AC { constructor(o) { super(o); this.suspend(); } };`);
    await p.goto(`http://127.0.0.1:${server.address().port}/index.html?fresh=1&frame=0`);
    await fn(p);
    ok('no page errors', !errs.length, errs.join(' | ') || undefined);
  } finally { await b.close(); }
}
const live = p => p.waitForFunction(() => PocketRTA.A.src === 'mic' && PocketRTA.A.ctx && PocketRTA.A.ctx.state === 'running', null, { timeout: 10000 }).then(() => true, () => false);
const splDb = p => p.evaluate(() => 10 * Math.log10(PocketRTA.L.tw.Zfast));
const rtaDb = p => p.evaluate(() => Number(document.querySelector('#rtaOverall').textContent));
const label = p => p.evaluate(() => document.querySelector('#srcLabel').textContent);
const gate = p => p.evaluate(() => (document.querySelector('#micGate').hidden ? null : document.querySelector('#micGate').dataset.kind));
const setHidden = (p, h) => p.evaluate(h => { window.__hidden = h; document.dispatchEvent(new Event('visibilitychange')); }, h);

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));

  console.log('== permission already granted: opens straight into a live reading, no tap ==');
  await app('granted', async p => {
    ok('listening with no tap', await live(p));
    await p.waitForTimeout(2500);
    ok('no panel over the app', (await gate(p)) === null);
    ok('input button shows LIVE', (await label(p)) === 'LIVE', await label(p));
    const s = await splDb(p); ok('SPL screen reads the tone live (94 dB)', Math.abs(s - 94) < 1, s.toFixed(1));
    ok('SPL meter runs in the AudioWorklet', await p.evaluate(() => !!PocketRTA.A.splNode));
    const r = await rtaDb(p); ok('RTA overall reads the tone live (94 dB)', Math.abs(r - 94) < 1.5, r);
    await p.evaluate(() => PocketRTA.show('spl')); await p.waitForTimeout(400);
    const shown = await p.evaluate(() => Number(document.querySelector('#splValue').textContent));
    ok('SPL readout on screen shows the live level', Math.abs(shown - 94) < 1.5, shown);
    ok('did not ask again', !(await p.evaluate(() => __calls.includes('requestMic'))));
  });

  console.log('\n== first launch: asks for the microphone straight away, then listens ==');
  await app('undetermined', async p => {
    ok('listening after the one permission answer', await live(p));
    ok('asked for permission once, on launch', (await p.evaluate(() => __calls.filter(c => c === 'requestMic').length)) === 1);
  });

  console.log('\n== permission denied: clear message with Open Settings ==');
  await app('denied', async p => {
    await p.waitForFunction(() => !document.querySelector('#micGate').hidden, null, { timeout: 5000 }).catch(() => {});
    ok('denied panel shown', (await gate(p)) === 'denied', await gate(p));
    ok('button says Open Settings', (await p.evaluate(() => document.querySelector('#gateBtn').textContent)) === 'Open Settings');
    ok('mic not started', (await p.evaluate(() => PocketRTA.A.src)) === 'off');
    await p.click('#gateBtn');
    ok('Open Settings goes to the Settings app', await p.evaluate(() => __calls.includes('openSettings')));
    // The user turns the mic on in Settings and comes back.
    await setHidden(p, true); await p.evaluate(() => { __perm = 'granted'; }); await setHidden(p, false);
    ok('listening again on return from Settings', await live(p));
    ok('panel gone', (await gate(p)) === null);
  });

  console.log('\n== audio needs a tap: one full-screen "Tap to start listening" ==');
  await app('granted', async p => {
    await p.waitForFunction(() => !document.querySelector('#micGate').hidden, null, { timeout: 8000 }).catch(() => {});
    ok('tap panel shown', (await gate(p)) === 'tap', await gate(p));
    ok('says Tap to start listening', (await p.evaluate(() => document.querySelector('#gateTitle').textContent)) === 'Tap to start listening');
    await p.click('#gateBtn');
    ok('listening after the one tap', await live(p));
    await p.waitForTimeout(2000);
    const s = await splDb(p); ok('SPL live after the tap (94 dB)', Math.abs(s - 94) < 1, s.toFixed(1));
    ok('panel gone', (await gate(p)) === null);
  }, { gesture: true });

  console.log('\n== input button is pause/resume; background lets go of the mic and takes it back ==');
  await app('granted', async p => {
    await live(p);
    await p.click('#srcChip');
    ok('tap pauses', (await p.evaluate(() => PocketRTA.A.src)) === 'off' && (await label(p)) === 'PAUSED', await label(p));
    ok('paused releases the microphone', await p.evaluate(() => PocketRTA.A.stream === null));
    ok('paused button is marked off', (await p.evaluate(() => document.querySelector('#srcChip').getAttribute('aria-pressed'))) === 'false');
    await setHidden(p, true); await setHidden(p, false); await p.waitForTimeout(800);
    ok('a pause the user chose survives the background', (await p.evaluate(() => PocketRTA.A.src)) === 'off');
    await p.click('#srcChip');
    ok('tap resumes', await live(p));
    ok('resumed button is marked on', (await p.evaluate(() => document.querySelector('#srcChip').getAttribute('aria-pressed'))) === 'true');
    await setHidden(p, true);
    ok('background releases the microphone', await p.evaluate(() => PocketRTA.A.stream === null && PocketRTA.A.src === 'off'));
    await setHidden(p, false);
    ok('foreground starts listening again on its own', await live(p));
    await p.waitForTimeout(2000);
    const s = await splDb(p); ok('SPL live again after the background (94 dB)', Math.abs(s - 94) < 1, s.toFixed(1));
  });

  console.log('\n== switching apps and interruptions: the mic comes back with no restart ==');
  await app('granted', async p => {
    await live(p); await p.waitForTimeout(1000);
    const first = await p.evaluate(() => PocketRTA.A.stream.id);
    // The app's own pause/resume events (what iOS sends when you switch apps), without any visibility change.
    await p.evaluate(() => document.dispatchEvent(new Event('pause')));
    ok('switching away releases the microphone', await p.evaluate(() => PocketRTA.A.stream === null));
    await p.evaluate(() => document.dispatchEvent(new Event('resume')));
    ok('switching back listens again on its own', await live(p));
    ok('with a fresh microphone stream', (await p.evaluate(() => PocketRTA.A.stream && PocketRTA.A.stream.id)) !== first);
    await p.waitForTimeout(2000);
    let s = await splDb(p); ok('SPL live after switching back (94 dB)', Math.abs(s - 94) < 1, s.toFixed(1));
    // A phone call or Siri interrupts the audio session and then ends.
    await p.evaluate(() => __interrupt('began'));
    ok('an interruption releases the microphone', await p.evaluate(() => PocketRTA.A.stream === null && PocketRTA.A.src === 'off'));
    await p.evaluate(() => __interrupt('ended'));
    ok('listening again when the interruption ends', await live(p));
    await p.waitForTimeout(2000);
    s = await splDb(p); ok('SPL live after the interruption (94 dB)', Math.abs(s - 94) < 1, s.toFixed(1));
    // Several round trips in a row, as when flicking between apps.
    for (let i = 0; i < 4; i++) { await setHidden(p, true); await p.waitForTimeout(150); await setHidden(p, false); await p.waitForTimeout(150); }
    ok('still listening after quick back-and-forth', await live(p));
    ok('exactly one open microphone stream', await p.evaluate(() => !!PocketRTA.A.stream && PocketRTA.A.stream.getAudioTracks().every(t => t.readyState === 'live')));
  });

  console.log('\n== SPL never freezes: a worklet that goes quiet hands over to the analyser meter ==');
  await app('granted', async p => {
    await live(p); await p.waitForTimeout(1000);
    await p.evaluate(() => { PocketRTA.A.splNode.port.onmessage = null; });   // the worklet stops reporting
    await p.waitForFunction(() => !PocketRTA.A.splNode && PocketRTA.A.anSpl, null, { timeout: 6000 }).catch(() => {});
    ok('switched to the analyser meter', await p.evaluate(() => !PocketRTA.A.splNode && !!PocketRTA.A.anSpl));
    await p.waitForTimeout(2000);
    const s = await splDb(p); ok('SPL still live (94 dB)', Math.abs(s - 94) < 1.5, s.toFixed(1));
  });

  console.log('\n== analyzer self-check: a normal engine needs no correction ==');
  await app('granted', async p => {
    await live(p);
    await p.waitForFunction(() => PocketRTA.PROBE[8192] !== undefined && PocketRTA.PROBE[2048] !== undefined, null, { timeout: 8000 }).catch(() => {});
    const e = await p.evaluate(() => [PocketRTA.PROBE[8192], PocketRTA.PROBE[2048]]);
    ok('self-check ran for both analyser sizes', e[0] !== undefined && e[1] !== undefined, JSON.stringify(e));
    ok('Chromium analyser reads within 0.5 dB of the expected level', Math.abs(e[0]) <= 0.5 && Math.abs(e[1]) <= 0.5, JSON.stringify(e));
    await p.evaluate(() => PocketRTA.show('settings')); await p.waitForTimeout(200);
    ok('Settings shows the check passed', /^OK/.test(await p.evaluate(() => document.querySelector('#setCheck').textContent)), await p.evaluate(() => document.querySelector('#setCheck').textContent));
    await p.evaluate(() => PocketRTA.show('rta')); await p.waitForTimeout(2500);
    ok('auto scale: top is 100 dB for a 94 dB tone', (await p.evaluate(() => PocketRTA.rtaTopNow())) === 100, await p.evaluate(() => PocketRTA.rtaTopNow()));
  });

  console.log('\n== analyzer self-check: an engine that reads 30 dB high is corrected ==');
  await app('granted', async p => {
    await live(p);
    await p.waitForFunction(() => PocketRTA.PROBE[8192] !== undefined, null, { timeout: 8000 }).catch(() => {});
    const e = await p.evaluate(() => PocketRTA.PROBE[8192]);
    ok('self-check measures the +30 dB error', Math.abs(e - 30) < 0.5, e);
    await p.waitForTimeout(2500);
    const r = await rtaDb(p); ok('RTA overall still reads the true 94 dB', Math.abs(r - 94) < 1.5, r);
    const s = await splDb(p); ok('SPL (time domain) agrees at 94 dB', Math.abs(s - 94) < 1, s.toFixed(1));
    ok('bars do not pin: auto scale top is 100 dB', (await p.evaluate(() => PocketRTA.rtaTopNow())) === 100, await p.evaluate(() => PocketRTA.rtaTopNow()));
    await p.evaluate(() => PocketRTA.show('settings')); await p.waitForTimeout(200);
    const t = await p.evaluate(() => document.querySelector('#setCheck').textContent);
    ok('Settings shows the correction', /Corrected −30\.0 dB/.test(t), t);
  }, { skew: 30 });

  console.log('\n== browser: the same as the app, straight into a live reading ==');
  await app(null, async p => {
    ok('browser listening with no tap', await live(p));
    await p.waitForTimeout(2500);
    ok('browser button shows LIVE', (await label(p)) === 'LIVE', await label(p));
    const s = await splDb(p); ok('browser SPL live (94 dB)', Math.abs(s - 94) < 1, s.toFixed(1));
    const r = await rtaDb(p); ok('browser RTA live (94 dB)', Math.abs(r - 94) < 1.5, r);
    await p.click('#srcChip');
    ok('browser tap pauses', (await label(p)) === 'PAUSED' && await p.evaluate(() => PocketRTA.A.stream === null));
    await p.click('#srcChip');
    ok('browser tap resumes', await live(p));
    await setHidden(p, true);
    ok('browser lets go of the mic when the tab is hidden', await p.evaluate(() => PocketRTA.A.stream === null));
    await setHidden(p, false);
    ok('browser listens again when the tab is back', await live(p));
  }, { web: true });

  console.log('\n== browser: microphone blocked, a clear message with Try again ==');
  await app(null, async p => {
    await p.waitForFunction(() => !document.querySelector('#micGate').hidden, null, { timeout: 8000 }).catch(() => {});
    ok('browser blocked panel shown', (await gate(p)) === 'denied', await gate(p));
    ok('browser panel offers Try again, not Open Settings', (await p.evaluate(() => document.querySelector('#gateBtn').textContent)) === 'Try again');
    ok('browser panel explains where to allow the mic', /browser/.test(await p.evaluate(() => document.querySelector('#gateText').textContent)));
    await p.click('#gateAlt');
    ok('the simulated signal is still one tap away', (await p.evaluate(() => PocketRTA.A.src)) === 'sim' && (await label(p)) === 'SIM' && (await gate(p)) === null);
  }, { web: true, deny: true });

  console.log('\n== ?sim=1 (screenshots and tests only) starts on the simulated signal ==');
  {
    const b = await chromium.launch(); const p = await (await b.newContext()).newPage();
    await p.goto(`http://127.0.0.1:${server.address().port}/index.html?fresh=1&frame=0&sim=1`); await p.waitForTimeout(800);
    ok('?sim=1 starts on the simulated signal', (await p.evaluate(() => PocketRTA.A.src)) === 'sim' && (await label(p)) === 'SIM');
    await b.close();
  }

  server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
