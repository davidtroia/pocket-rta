// Build 28: fixed RTA scale (120 top, 80 range) with a one-time move for old installs, the TestFlight-only
// Free / Pro preview, and reopening the mic after the app comes back from the background.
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

// Native purchase bridge stub. owned: the Apple ID really bought Pro. tf: running from TestFlight.
const STUB = (owned, tf) => `window.PocketRTANative = { price: '$1.99', isPro: async () => ${owned}, buyPro: async () => false,
  restorePro: async () => false, isTestFlight: async () => ${tf} };`;

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/index.html`;
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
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

  console.log('\n== TestFlight Free / Pro preview ==');
  const st = p => p.evaluate(() => ({ pro: PocketRTA.isPro(), owned: PocketRTA.S.pro, row: !document.getElementById('testerRow').hidden,
    status: document.getElementById('proStatus').textContent, screen: document.querySelector('.screen.active').dataset.screen }));
  p = await open({}, STUB(false, false)); let t = await st(p);
  ok('App Store install: no preview row', !t.row);
  await p.close();
  p = await open({ testerPreview: 'pro' }, STUB(false, false)); t = await st(p);
  ok('App Store install: a saved "pro" preview unlocks nothing', !t.pro && !t.row, JSON.stringify(t));
  await p.close();

  p = await open({}, STUB(false, true)); await p.evaluate(() => PocketRTA.show('settings')); t = await st(p);
  ok('TestFlight: preview row shows', t.row);
  ok('TestFlight, not bought, Real: free', !t.pro && t.status === 'Free', JSON.stringify(t));
  await p.click('#testerSeg [data-v="pro"]'); t = await st(p);
  ok('Pro preview unlocks without buying', t.pro && t.status === 'Pro unlocked (preview)', JSON.stringify(t));
  ok('Pro preview never records a purchase', t.owned === false);
  await p.click('[data-tab=gen]'); ok('Pro preview: generator opens', (await st(p)).screen === 'gen');
  await p.evaluate(() => PocketRTA.show('settings')); await p.click('[data-tab=rta]');
  await p.click('[data-key=res] [data-v="12"]'); ok('Pro preview: 1/12 octave selectable', await p.evaluate(() => PocketRTA.S.res) === 12);
  await p.evaluate(() => PocketRTA.show('settings')); await p.click('#testerSeg [data-v="free"]'); t = await st(p);
  ok('Free preview locks Pro again', !t.pro && t.status === 'Free (preview)', JSON.stringify(t));
  ok('switching to Free drops the Pro resolution back to 1/3', await p.evaluate(() => PocketRTA.S.res) === 3);
  await p.click('[data-tab=gen]'); ok('Free preview: generator is locked', (await st(p)).screen !== 'gen' && await p.evaluate(() => !document.getElementById('proSheet').hidden));
  await p.keyboard.press('Escape');
  await p.goto(url + '?notip=1'); await p.waitForTimeout(400); t = await st(p);
  ok('the preview choice survives a relaunch', !t.pro && t.status === 'Free (preview)', JSON.stringify(t));
  ok('no page errors', p.errs.length === 0, p.errs.join('|'));
  await p.close();

  p = await open({ testerPreview: 'free' }, STUB(true, true)); t = await st(p);
  ok('TestFlight, bought, Free preview: shows the free version', !t.pro && t.owned === true, JSON.stringify(t));
  await p.evaluate(() => PocketRTA.show('settings')); await p.click('#testerSeg [data-v="real"]'); t = await st(p);
  ok('Real: back to the real purchase (Pro)', t.pro && t.status === 'Pro unlocked', JSON.stringify(t));
  await p.close();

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
  await setHidden(p, false); await p.waitForTimeout(800); let m = await mic(p);
  ok('back in the app: mic reopened (ended in background)', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.stream !== window.oldStream), JSON.stringify(m));
  // iOS stops the track without an event: found and reopened on return.
  await setHidden(p, true);
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; PocketRTA.A.stream.getAudioTracks()[0].stop(); });
  await setHidden(p, false); await p.waitForTimeout(1500); m = await mic(p);
  ok('back in the app: mic reopened (stopped silently)', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.stream !== window.oldStream), JSON.stringify(m));
  // A working mic is left alone.
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; });
  await setHidden(p, true); await setHidden(p, false); await p.waitForTimeout(1200);
  ok('a mic that still works is not restarted', await p.evaluate(() => PocketRTA.A.stream === window.oldStream));
  // The user's own choice of SIM is respected.
  await p.click('#srcChip'); await setHidden(p, true); await setHidden(p, false); await p.waitForTimeout(1200);
  ok('switched to SIM by the user: stays on SIM', (await mic(p)).src === 'sim');
  // A mic unplugged while the app is open still says so.
  await p.click('#srcChip'); await p.waitForTimeout(400);
  await p.evaluate(() => PocketRTA.A.stream.getAudioTracks()[0].dispatchEvent(new Event('ended'))); await p.waitForTimeout(100); m = await mic(p);
  ok('mic lost while in the app: SIM, with a message', m.src === 'sim' && /disconnected/.test(m.toast), JSON.stringify(m));
  ok('no page errors', p.errs.length === 0, p.errs.join('|'));
  await p.close();

  await b.close(); server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
