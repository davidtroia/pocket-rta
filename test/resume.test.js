// Coming back to the app: RTA, SPL, waterfall and generator must resume live, with no freeze.
// Covers Capacitor resume, a stale document.hidden, Control Center / interruption (pocket-foreground),
// a zombie clock, a route change, a delayed mic permission prompt, and toast stacking over the Pro sheet.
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

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/index.html?notip=1&gate=1`;
  const os = require('os'), { writeWav, whiteNoise } = require('./wav');
  const wav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prta-')), 'room.wav'); writeWav(wav, whiteNoise(-40, 10));
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`] });
  const open = async () => {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] });
    const p = await c.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
    await p.addInitScript(() => { localStorage.setItem('pocketrta.v1', JSON.stringify({ seenStartTip: true, pro: true })); });
    await p.goto(url); await p.waitForTimeout(300); return p;
  };
  const snap = p => p.evaluate(() => ({
    src: PocketRTA.A.src,
    live: !!(PocketRTA.A.stream && PocketRTA.A.stream.getAudioTracks()[0] && PocketRTA.A.stream.getAudioTracks()[0].readyState === 'live'),
    ctx: PocketRTA.A.ctx && PocketRTA.A.ctx.state,
    t: PocketRTA.A.ctx && PocketRTA.A.ctx.currentTime,
    gen: PocketRTA.A.genPlaying,
    overall: document.getElementById('rtaOverall').textContent,
    spl: document.getElementById('splValue') && document.getElementById('splValue').textContent,
  }));
  const moving = async p => {
    const a = await p.evaluate(() => document.getElementById('rtaOverall').textContent);
    await p.waitForTimeout(400);
    const b = await p.evaluate(() => ({ overall: document.getElementById('rtaOverall').textContent, t: PocketRTA.A.ctx && PocketRTA.A.ctx.currentTime, wall: performance.now() }));
    await p.waitForTimeout(300);
    const c = await p.evaluate(() => PocketRTA.A.ctx && PocketRTA.A.ctx.currentTime);
    return { ui: a !== b.overall || b.overall !== '--.-', clock: c > b.t };
  };
  const interrupt = p => p.evaluate(() => {
    const c = PocketRTA.A.ctx; window.oldCtx = c;
    Object.defineProperty(c, 'state', { configurable: true, get: () => 'interrupted' });
    c.resume = () => new Promise(() => {});
  });
  const setHidden = (p, h) => p.evaluate(h => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, h);

  console.log('== resume paths ==');
  let p = await open();
  await p.evaluate(() => PocketRTA.enableMic()); await p.waitForTimeout(500);
  ok('mic starts', (await snap(p)).src === 'mic' && (await snap(p)).live);

  // Quick switch: hide, stop the track as iOS does, show. visibilitychange is enough here.
  await setHidden(p, true);
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; PocketRTA.A.stream.getAudioTracks()[0].stop(); });
  await setHidden(p, false); await p.waitForTimeout(1800);
  let m = await snap(p);
  ok('quick switch: mic live again', m.src === 'mic' && m.live, JSON.stringify(m));
  let mv = await moving(p);
  ok('quick switch: RTA is live (clock advancing)', mv.clock, JSON.stringify(mv));

  // Long background: same path, longer wait while hidden.
  await setHidden(p, true); await p.waitForTimeout(1500);
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; if (PocketRTA.A.stream) PocketRTA.A.stream.getAudioTracks()[0].stop(); });
  await setHidden(p, false); await p.waitForTimeout(1800); m = await snap(p);
  ok('long background: mic live again', m.src === 'mic' && m.live, JSON.stringify(m));

  // Capacitor resume with no visibilitychange (the dropped PR 31 listener).
  await interrupt(p);
  await p.evaluate(() => document.dispatchEvent(new Event('resume')));
  await p.waitForTimeout(2000); m = await snap(p);
  ok('Capacitor resume: stuck engine replaced, mic live', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.ctx !== window.oldCtx && PocketRTA.A.ctx.state !== 'interrupted'), JSON.stringify(m));

  // Control Center / call / Siri: scene becomes active, document never hidden.
  await interrupt(p);
  await p.evaluate(() => window.dispatchEvent(new Event('pocket-foreground')));
  await p.waitForTimeout(2000); m = await snap(p);
  ok('Control Center / interruption end: mic live without a visibility change', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.ctx !== window.oldCtx), JSON.stringify(m));

  // Stale document.hidden after native foreground.
  await interrupt(p);
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    window.dispatchEvent(new Event('pocket-foreground'));
  });
  await p.waitForTimeout(2000); m = await snap(p);
  ok('stale hidden: native foreground still recovers', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.ctx !== window.oldCtx), JSON.stringify(m));
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); });

  // Zombie clock: state stays running but currentTime does not advance.
  await p.evaluate(() => {
    const c = PocketRTA.A.ctx; window.oldCtx = c; const frozen = c.currentTime;
    Object.defineProperty(c, 'currentTime', { configurable: true, get: () => frozen });
  });
  await p.evaluate(() => document.dispatchEvent(new Event('resume')));
  await p.waitForTimeout(2000); m = await snap(p);
  ok('zombie clock: engine replaced and mic live', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.ctx !== window.oldCtx), JSON.stringify(m));
  mv = await moving(p);
  ok('zombie clock: new engine clock advances', mv.clock, JSON.stringify(mv));

  // Headphones / route change while backgrounded: track ends, devicechange, then return.
  await setHidden(p, true);
  await p.evaluate(() => { window.oldStream = PocketRTA.A.stream; PocketRTA.A.stream.getAudioTracks()[0].stop(); navigator.mediaDevices.dispatchEvent(new Event('devicechange')); });
  await setHidden(p, false); await p.waitForTimeout(1800); m = await snap(p);
  ok('route change while backgrounded: mic reopened on return', m.src === 'mic' && m.live && await p.evaluate(() => PocketRTA.A.stream !== window.oldStream), JSON.stringify(m));

  // Mic permission prompt: getUserMedia delayed, foreground event during the prompt, one live stream after.
  await p.evaluate(() => PocketRTA.A.src === 'mic' && document.getElementById('srcChip').click());
  await p.waitForTimeout(200);
  await p.evaluate(() => {
    const md = navigator.mediaDevices, orig = md.getUserMedia.bind(md);
    md.getUserMedia = async c => { await new Promise(r => setTimeout(r, 400)); window.dispatchEvent(new Event('pocket-foreground')); return orig(c); };
  });
  await p.evaluate(() => PocketRTA.enableMic()); await p.waitForTimeout(1500); m = await snap(p);
  ok('permission prompt: mic live after the delayed grant', m.src === 'mic' && m.live, JSON.stringify(m));

  // Generator + waterfall resume after an interruption.
  await p.evaluate(() => { PocketRTA.show('gen'); PocketRTA.genStart(); });
  await p.waitForTimeout(300);
  ok('generator starts', (await snap(p)).gen);
  await interrupt(p);
  await p.evaluate(() => window.dispatchEvent(new Event('pocket-foreground')));
  await p.waitForTimeout(2000); m = await snap(p);
  ok('generator resumes after interruption', m.gen && m.ctx === 'running', JSON.stringify(m));
  await p.evaluate(() => PocketRTA.show('spectro')); await p.waitForTimeout(400);
  const spec = await p.evaluate(() => PocketRTA.R.specPaused === false && PocketRTA.A.ctx && PocketRTA.A.ctx.state === 'running');
  ok('waterfall screen stays live after return', spec);

  // SPL screen updates after return.
  await p.evaluate(() => PocketRTA.show('spl')); await p.waitForTimeout(200);
  const spl0 = await p.evaluate(() => document.getElementById('splValue').textContent);
  await p.waitForTimeout(600);
  const spl1 = await p.evaluate(() => document.getElementById('splValue').textContent);
  ok('SPL meter is live after return', spl1 !== '--.-' && spl1.length > 0, spl0 + ' -> ' + spl1);

  // UI loop still drawing: last frame wall clock recent.
  ok('no page errors', p.errs.length === 0, p.errs.join('|'));
  await p.close();

  console.log('\n== status messages over the Pro sheet ==');
  p = await open();
  await p.evaluate(() => {
    document.getElementById('proSheet').hidden = false;
    const t = document.getElementById('toast'); t.textContent = 'Could not reach the App Store. Try again.'; t.classList.add('on');
  });
  await p.waitForTimeout(250);
  const stack = await p.evaluate(() => {
    const t = document.getElementById('toast'), r = t.getBoundingClientRect();
    const sheet = document.getElementById('proSheet');
    // The toast ignores taps (pointer-events: none), so hit-testing has to turn that off for a moment.
    const prev = t.style.pointerEvents; t.style.pointerEvents = 'auto';
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    t.style.pointerEvents = prev;
    const cs = getComputedStyle(t);
    return { toastZ: cs.zIndex, sheetZ: getComputedStyle(sheet).zIndex, opacity: cs.opacity, onTop: hit === t || t.contains(hit),
      visible: r.width > 0 && r.height > 0 && cs.opacity !== '0', text: t.textContent };
  });
  ok('toast z-index is above the sheet', Number(stack.toastZ) > Number(stack.sheetZ), JSON.stringify(stack));
  ok('status message renders on top of the Pro sheet', stack.onTop && stack.visible && /Could not reach the App Store/.test(stack.text), JSON.stringify(stack));
  await p.close();
  {
    const c = await b.newContext({ viewport: { width: 390, height: 844 } });
    p = await c.newPage();
    await p.addInitScript(() => { localStorage.setItem('pocketrta.v1', JSON.stringify({ seenStartTip: true, pro: false })); });
    await p.goto(url); await p.waitForTimeout(300);
  }
  await p.click('[data-tab=gen]'); await p.waitForTimeout(200);
  ok('purchase screen still opens', await p.evaluate(() => !document.getElementById('proSheet').hidden));
  await p.evaluate(() => {
    const t = document.getElementById('toast'); t.textContent = 'Pro did not unlock. You were not charged.'; t.classList.add('on');
    document.getElementById('proSheetNote').hidden = false;
    document.getElementById('proSheetNote').textContent = 'Pro did not unlock. You were not charged.';
  });
  const sheetNote = await p.evaluate(() => {
    const n = document.getElementById('proSheetNote'), r = n.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { onTop: hit === n || n.contains(hit), text: n.textContent };
  });
  ok('purchase screen message is on top of the sheet', sheetNote.onTop && /did not unlock/.test(sheetNote.text), JSON.stringify(sheetNote));
  await p.close();

  await b.close(); server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
