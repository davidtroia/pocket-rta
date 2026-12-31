// Build 28: fixed RTA scale (120 top, 80 range) with a one-time move for old installs, and reopening the mic
// after the app comes back from the background. A leftover TestFlight preview setting must not unlock Pro.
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
const ok = (name, cond, info = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info && !cond ? ': ' + info : ''}`); };

// Native purchase bridge stub. owned: the Apple ID really bought Pro.
const STUB = owned => `window.PocketRTANative = { price: '$1.99', isPro: async () => ${owned}, buyPro: async () => false,
  restorePro: async () => false };`;

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/index.html`;
  // The mic plays steady room-level noise, like a real mic, which is never pure digital silence. Chrome's built-in fake
  // mic is a short beep with exact zeros in between: on a slow host (the Mac build runner, build 35) a stall could miss
  // the beeps for 1.5 s, the app's silence check then rightly reopened the mic, and "a working mic is left alone" failed.
  const os = require('os'), { writeWav, whiteNoise } = require('./wav');
  const wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prta-')), 'room.wav'); writeWav(wav, whiteNoise(-40, 10));
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`] });
  const ctx = async () => b.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] });
  // Opens the app with saved settings (null: a fresh install) and an optional init script.
  const open = async (saved, init, q = '') => {
    const c = await ctx(); const p = await c.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
    if (init) await p.addInitScript(init);
    // Seed the saved settings before the app's script runs, once per tab (later reloads keep what the app saved).
    await p.addInitScript(s => { if (sessionStorage.getItem('seeded')) return; sessionStorage.setItem('seeded', '1'); localStorage.clear(); if (s) localStorage.setItem('pocketrta.v1', JSON.stringify(s)); }, saved);
    await p.goto(url + '?notip=1' + q); await p.waitForTimeout(400); return p;
  };
  const scale = p => p.evaluate(() => { const s = JSON.parse(localStorage.getItem('pocketrta.v1') || '{}'); return { top: PocketRTA.S.rtaTop, range: PocketRTA.S.rtaRange, savedTop: s.rtaTop }; });

  console.log('== RTA scale ==');
  let p = await open(null); let s = await scale(p);
  ok('new install: 120 dB top, 80 dB range (40-120)', s.top === 120 && s.range === 80, JSON.stringify(s));
  await p.close();
  // The reported screen: 1/1 octave, C weighting, 80 dB top.
  p = await open({ rtaTop: 80, rtaRange: 60, weight: 'C', res: 1 }); s = await scale(p);
  ok('old install on an 80 top moves to 120 / 80, and is saved', s.top === 120 && s.range === 80 && s.savedTop === 120, JSON.stringify(s));
  ok('other settings are untouched', await p.evaluate(() => PocketRTA.S.weight) === 'C');
  // The simulated signal (76-84 dB per octave band) pinned every bar at an 80 dB top: now it sits well below the top.
  await p.waitForTimeout(2500);
  const lv = await p.evaluate(() => Array.from(PocketRTA.R.disp).slice(0, 10));
  // The simulated room drifts a few dB from run to run (and between machines): a wide sanity band only.
  ok('simulated signal reads a normal level per band (55-95 dB)', lv.every(v => v > 55 && v < 95), lv.map(v => v.toFixed(0)).join(' '));
  ok('no band reaches the top of the scale (at least 25 dB headroom)', Math.max(...lv) < (await scale(p)).top - 25, lv.map(v => v.toFixed(0)).join(' '));
  // Picking 100 after the move is respected on later launches.
  await p.evaluate(() => PocketRTA.show('settings')); await p.click('[data-key=rtaTop] [data-v="100"]');
  await p.goto(url + '?notip=1'); await p.waitForTimeout(300); s = await scale(p);
  ok('the move happens once: a later pick of 100 is kept', s.top === 100, JSON.stringify(s));
  await p.close();
  p = await open({ rtaTop: 140, rtaRange: 40 }); s = await scale(p);
  ok('a 140 top and 40 range chosen before are kept', s.top === 140 && s.range === 40, JSON.stringify(s));
  await p.close();
  p = await open({ rtaTop: 0 }); s = await scale(p);
  ok('an Auto value left by build 18 becomes 120', s.top === 120, JSON.stringify(s));
  await p.close();

  console.log('\n== Pro stays tied to the purchase ==');
  p = await open({ testerPreview: 'pro' }, STUB(false));
  ok('a leftover preview setting does not unlock Pro', !(await p.evaluate(() => PocketRTA.isPro())));
  ok('the preview row is gone', await p.evaluate(() => !document.getElementById('testerRow') && !document.getElementById('testerNote')));
  await p.goto(url + '?notip=1&tester=1&gate=1'); await p.waitForTimeout(300);
  ok('?tester=1 does not unlock Pro', !(await p.evaluate(() => PocketRTA.isPro())));
  await p.evaluate(() => PocketRTA.show('settings'));
  const links = await p.evaluate(() => [...document.querySelectorAll('.about-links a')].map(a => a.getAttribute('href')));
  ok('About links to Privacy and Support', links.includes('privacy.html') && links.includes('support.html'), links.join(','));
  ok('no page errors', p.errs.length === 0, p.errs.join('|'));
  await p.close();
  for (const page of ['privacy.html', 'support.html']) {
    const c = await ctx(); const pg = await c.newPage();
    const res = await pg.goto(url.replace('index.html', page));
    ok(page + ' is served', res && res.ok() && /Balance Digital LLC/.test(await pg.textContent('body')) && /support@balancedigitalllc\.com/.test(await pg.textContent('body')));
    await pg.close(); await c.close();
  }

  console.log('\n== mic after leaving the app and coming back ==');
  const setHidden = (p, h) => p.evaluate(h => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') }); document.dispatchEvent(new Event('visibilitychange')); }, h);
  const mic = p => p.evaluate(() => ({ src: PocketRTA.A.src, live: !!PocketRTA.A.stream && PocketRTA.A.stream.getAudioTracks()[0].readyState === 'live', toast: document.getElementById('toast').textContent }));
  p = await open({ seenStartTip: true }); await p.evaluate(() => PocketRTA.enableMic()); await p.waitForTimeout(400);
  ok('mic starts', (await mic(p)).src === 'mic');
  // iOS ends capture while the app is in the background.
  await setHidden(p, true);
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; PocketRTA.A.stream.getAudioTracks()[0].dispatchEvent(new Event('ended')); });
  await p.waitForTimeout(100);
  ok('in the background, no "disconnected" message', !/disconnected/.test((await mic(p)).toast));
  await setHidden(p, false); await p.waitForTimeout(1500); let m = await mic(p);
  ok('back in the app: mic reopened (ended in background)', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.stream !== window.oldStream), JSON.stringify(m));
  // iOS stops the track without an event: found and reopened on return.
  await setHidden(p, true);
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; PocketRTA.A.stream.getAudioTracks()[0].stop(); });
  await setHidden(p, false); await p.waitForTimeout(2000); m = await mic(p);
  ok('back in the app: mic reopened (stopped silently)', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.stream !== window.oldStream), JSON.stringify(m));
  // Returning to the app restarts capture the same way the MIC toggle does, even if the old track still looks live.
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; });
  await setHidden(p, true); await setHidden(p, false); await p.waitForTimeout(1200);
  ok('back in the app: mic restarted like the MIC toggle', (await mic(p)).src === 'mic' && (await mic(p)).live && await p.evaluate(() => PocketRTA.A.stream !== window.oldStream));
  // The user's own choice of SIM is respected.
  await p.click('#srcChip'); await setHidden(p, true); await setHidden(p, false); await p.waitForTimeout(1200);
  ok('switched to SIM by the user: stays on SIM', (await mic(p)).src === 'sim');
  // A mic unplugged while the app is open still says so.
  await p.click('#srcChip'); await p.waitForTimeout(400);
  await p.evaluate(() => PocketRTA.A.stream.getAudioTracks()[0].dispatchEvent(new Event('ended'))); await p.waitForTimeout(100); m = await mic(p);
  ok('mic lost while in the app: SIM, with a message', m.src === 'sim' && /disconnected/.test(m.toast), JSON.stringify(m));
  // iOS leaves the audio engine "interrupted" and it never comes back: tapping MIC replaces the engine.
  await p.evaluate(() => { const c = PocketRTA.A.ctx; window.oldCtx = c; Object.defineProperty(c, 'state', { configurable: true, get: () => 'interrupted' }); c.resume = () => new Promise(() => {}); });
  await p.click('#srcChip'); await p.waitForTimeout(1200); m = await mic(p);
  ok('stuck audio engine: tapping MIC still starts the mic', m.src === 'mic' && m.live, JSON.stringify(m));
  ok('stuck audio engine: replaced by a working one', await p.evaluate(() => PocketRTA.A.ctx !== window.oldCtx && PocketRTA.A.ctx.state !== 'interrupted'));
  // The same, found on return to the app with no tap.
  await p.evaluate(() => { const c = PocketRTA.A.ctx; window.oldCtx = c; Object.defineProperty(c, 'state', { configurable: true, get: () => 'interrupted' }); c.resume = () => new Promise(() => {}); });
  await setHidden(p, true); await setHidden(p, false); await p.waitForTimeout(2000); m = await mic(p);
  ok('stuck audio engine on return: mic back without a tap', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.ctx !== window.oldCtx), JSON.stringify(m));
  // iOS refuses the mic once while handing it back ("could not start audio source"): one retry gets it.
  await p.click('#srcChip'); await p.waitForTimeout(200);
  await p.evaluate(() => { const md = navigator.mediaDevices, orig = md.getUserMedia.bind(md); let n = 0;
    md.getUserMedia = c => (n++ === 0 ? Promise.reject(new DOMException('Could not start audio source', 'NotReadableError')) : orig(c)); });
  await p.click('#srcChip'); await p.waitForTimeout(1800); m = await mic(p);
  ok('mic refused once ("could not start audio source"): the retry gets it', m.src === 'mic' && m.live, JSON.stringify(m));
  // The reported case, part 1: the IN meter moves but the graph is blank, because the analysers return "not a number".
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; window.oldAn = PocketRTA.A.anMain;
    PocketRTA.A.anMain.getFloatFrequencyData = a => a.fill(NaN); PocketRTA.A.anSpl.getFloatFrequencyData = a => a.fill(NaN); });
  await p.waitForTimeout(1500);
  const an = await p.evaluate(() => ({ swapped: PocketRTA.A.anMain !== window.oldAn, sameMic: PocketRTA.A.stream === window.oldStream,
    finite: Array.from(PocketRTA.R.avg).every(Number.isFinite), shows: Array.from(PocketRTA.R.disp).some(v => v > -200) }));
  ok('graph blank with the meter moving: fresh analysers swapped in on the same mic', an.swapped && an.sameMic, JSON.stringify(an));
  ok('the graph shows the mic again (no "not a number" left in the averages)', an.finite && an.shows, JSON.stringify(an));
  // Part 2: back in the app, MIC is on but iOS sends pure digital silence. The app reopens the mic itself.
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; PocketRTA.A.anSpl.getFloatTimeDomainData = a => a.fill(0); });
  await p.waitForTimeout(3500); m = await mic(p);
  ok('MIC on but pure silence: the mic is reopened without a tap', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.stream !== window.oldStream), JSON.stringify(m));
  await p.waitForTimeout(2500);
  ok('a working mic after the reopen is left alone', await p.evaluate(() => { const s = PocketRTA.A.stream; return new Promise(r => setTimeout(() => r(PocketRTA.A.stream === s), 2500)); }));
  // A mic that stays silent no matter what: three tries, then the user is told, and no endless restarts.
  await p.evaluate(() => { AnalyserNode.prototype.getFloatTimeDomainData = function (a) { a.fill(0); }; window.opens = 0;
    const md = navigator.mediaDevices, orig = md.getUserMedia.bind(md); md.getUserMedia = c => { window.opens++; return orig(c); }; });
  await p.waitForTimeout(12000); m = await mic(p);
  const opens = await p.evaluate(() => window.opens);
  ok('always silent: at most three automatic reopens', opens <= 3, String(opens));
  ok('always silent: the user is told what to do', /isn't sending any sound/.test(m.toast), m.toast);
  ok('no page errors', p.errs.length === 0, p.errs.join('|'));
  await p.close();

  await b.close(); server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
