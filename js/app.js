/* Pocket RTA 1.0.2 — Balance Digital LLC
   Real-time analyzer, SPL meter, spectrogram and signal generator on the Web Audio API. */
'use strict';
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const Q = new URLSearchParams(location.search);
  const LN10_10 = Math.LN10 / 10;
  const dbToP = db => Math.exp(db * LN10_10);           // dB -> power ratio
  const pToDb = p => (p > 1e-30 ? 10 * Math.log10(p) : -300);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // ---------------- seeded PRNG (simulation only) ----------------
  let seed = Q.has('seed') ? (Number(Q.get('seed')) >>> 0) : (Math.random() * 4294967296) >>> 0;
  function rand() { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  function gauss() { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185307179586 * rand()); }

  // ---------------- settings ----------------
  const DEFAULTS = { res: 3, weight: 'Z', avg: 'fast', splW: 'A', splT: 'fast', calOffset: 120, calRef: 94, calDate: null, pro: false, geqSet: 28, seenStartTip: false, scaleV: 2,
    rtaTop: 120, rtaRange: 80, showLine: true, specSpan: 10, specRange: 60, genType: 'pink', genFreq: 1000, genLevel: -18, sweepDur: 5, deviceId: '' };
  const KEY = 'pocketrta.v1';
  const S = Object.assign({}, DEFAULTS);
  let saved = {};
  if (!Q.has('fresh')) { try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; Object.assign(S, saved); } catch (e) { /* private mode */ } }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* ignore */ } };
  // RTA scale (build 28): fixed, 120 dB top, 80 dB range (40-120). Older installs kept an 80 or 100 dB top, where normal
  // program pins every bar at the ceiling. Move them up once; a 120 or 140 top and a 40 or 80 range are kept as chosen.
  if (Object.keys(saved).length && saved.scaleV !== DEFAULTS.scaleV) {
    if (!(S.rtaTop >= 120)) S.rtaTop = 120;
    if (S.rtaRange !== 40 && S.rtaRange !== 80) S.rtaRange = 80;
    S.scaleV = DEFAULTS.scaleV; save();
  }
  // A calibration offset implies what the input read at the reference level. A calibrator on any working input reads
  // between -60 and -2 dBFS; an offset outside that came from calibrating on room noise (or an overloaded input), so
  // every reading would be wrong by tens of dB. Such an offset is never kept: it goes back to the default.
  const CAL_MIN_DBFS = -60, CAL_MAX_DBFS = -2;
  const calOk = (off, ref) => Number.isFinite(off) && ref - off >= CAL_MIN_DBFS && ref - off <= CAL_MAX_DBFS;
  let calResetFrom = null;
  if (!calOk(S.calOffset, S.calRef)) { calResetFrom = Number.isFinite(S.calOffset) ? S.calOffset : null; S.calOffset = DEFAULTS.calOffset; S.calDate = null; save(); }

  // ---------------- frequency grid: 1/24-octave fine bands, base-2, aligned so 1/1..1/12 bands are exact groups ----------------
  const FINE_LO = -140, NF = 248;
  const fLo = new Float64Array(NF), fHi = new Float64Array(NF), fC = new Float64Array(NF);
  for (let i = 0; i < NF; i++) { fLo[i] = 1000 * 2 ** ((FINE_LO + i) / 24); fHi[i] = 1000 * 2 ** ((FINE_LO + i + 1) / 24); fC[i] = Math.sqrt(fLo[i] * fHi[i]); }
  const F_MIN = fLo[0], F_MAX = fHi[NF - 1], LOG_SPAN = Math.log2(F_MAX / F_MIN);
  const xNorm = f => Math.log2(f / F_MIN) / LOG_SPAN;

  // display bands for 1/N octave
  const NOMINAL = [16, 20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
  function buildBands(N) {
    const per = 24 / N, out = [];
    const nMin = Math.ceil((FINE_LO + per / 2) / per), nMax = Math.floor((FINE_LO + NF - per / 2) / per);
    for (let n = nMin; n <= nMax; n++) {
      const i0 = per * n - per / 2 - FINE_LO, i1 = i0 + per; // fine index range [i0,i1)
      const fc = 1000 * 2 ** (n / N);
      let nominal = fc;
      if (N <= 3) nominal = NOMINAL.reduce((a, b) => (Math.abs(Math.log(b / fc)) < Math.abs(Math.log(a / fc)) ? b : a));
      out.push({ i0, i1, fc, nominal, lo: fLo[i0], hi: fHi[i1 - 1] });
    }
    return out;
  }
  const BANDS = { 1: buildBands(1), 3: buildBands(3), 6: buildBands(6), 12: buildBands(12) };

  function fmtHz(f, nominal) {
    if (nominal && f >= 1000) return (f / 1000).toString().replace(/\.0$/, '') + 'k';
    if (f < 100) return (Math.round(f * 10) / 10).toString();
    if (f < 1000) return Math.round(f).toString();
    if (f < 10000) return (f / 1000).toFixed(2) + 'k';
    return (f / 1000).toFixed(1) + 'k';
  }
  const fmtHzU = f => { const s = fmtHz(f); return s.endsWith('k') ? s.slice(0, -1) + ' kHz' : s + ' Hz'; };

  // ---------------- IEC 61672 frequency weightings ----------------
  function weightDb(type, f) {
    if (type === 'Z') return 0;
    const f2 = f * f, a = 20.598997 ** 2, b = 107.65265 ** 2, c = 737.86223 ** 2, d = 12194.217 ** 2;
    if (type === 'A') return 20 * Math.log10((d * f2 * f2) / ((f2 + a) * Math.sqrt((f2 + b) * (f2 + c)) * (f2 + d))) + 2.0;
    return 20 * Math.log10((d * f2) / ((f2 + a) * (f2 + d))) + 0.062;
  }
  const WFINE = {};
  for (const t of ['Z', 'A', 'C']) { WFINE[t] = new Float64Array(NF); for (let i = 0; i < NF; i++) WFINE[t][i] = dbToP(weightDb(t, fC[i])); }

  // ---------------- FFT bins -> fine band power mapping ----------------
  // AnalyserNode: X[k] = (1/N) Σ x w e^-j..., Blackman window, dB = 20log10|X[k]|.
  // Mean-square of the signal = 2 Σ|X[k]|² / mean(w²);  mean(w²) of Blackman(0.42,0.5,0.08) = 0.3046
  const WIN_K = 2 / 0.3046;
  function buildMap(fftSize, sr) {
    const nb = fftSize / 2, df = sr / fftSize, start = new Int32Array(NF), count = new Int32Array(NF), w = [];
    for (let i = 0; i < NF; i++) {
      const lo = fLo[i], hi = fHi[i];
      let k0 = Math.max(1, Math.floor(lo / df + 0.5)), k1 = Math.min(nb - 1, Math.floor(hi / df + 0.5));
      start[i] = k0; count[i] = Math.max(0, k1 - k0 + 1);
      for (let k = k0; k <= k1; k++) {
        const bl = (k - 0.5) * df, bh = (k + 0.5) * df;
        w.push(Math.max(0, Math.min(hi, bh) - Math.max(lo, bl)) / df * WIN_K);
      }
    }
    // offsets into weights
    const off = new Int32Array(NF); let o = 0; for (let i = 0; i < NF; i++) { off[i] = o; o += count[i]; }
    return { start, count, off, w: Float64Array.from(w), nb, lin: new Float64Array(nb), db: new Float32Array(nb) };
  }
  function analyserToFine(an, map, out, gain) {
    an.getFloatFrequencyData(map.db);
    const db = map.db, lin = map.lin;
    let bad = 0;
    for (let k = 0; k < map.nb; k++) { const v = db[k]; if (v !== v || v === Infinity) { bad++; lin[k] = 0; } else lin[k] = v > -200 ? Math.exp(v * LN10_10) : 0; }
    for (let i = 0; i < NF; i++) {
      let s = 0; const st = map.start[i], o = map.off[i], c = map.count[i];
      for (let j = 0; j < c; j++) s += lin[st + j] * map.w[o + j];
      out[i] = s * gain;
    }
    return bad;
  }

  // ---------------- audio state ----------------
  const A = { ctx: null, src: 'sim', stream: null, micNode: null, anMain: null, anSpl: null, mapMain: null, splW: null, splBuf: null, td: null,
    genAn: null, mapGen: null, genGain: null, genEnv: null, genNode: null, genPlaying: false, genStartedAt: 0, sweepTimer: 0, sweepT0: 0, buffers: {}, deviceLabel: '', trackSettings: null };

  function ensureCtx() {
    if (A.ctx) { if (A.ctx.state !== 'running' && A.ctx.state !== 'closed') A.ctx.resume().catch(() => {}); return A.ctx; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { toast('Web Audio is not available in this browser.'); return null; }
    A.ctx = new AC({ latencyHint: 'interactive' });
    const ctx = A.ctx;
    A.genAn = ctx.createAnalyser(); A.genAn.fftSize = 8192; A.genAn.smoothingTimeConstant = 0;
    A.genAn.minDecibels = -160; A.genAn.maxDecibels = 0;
    A.mapGen = buildMap(8192, ctx.sampleRate);
    A.genTd = new Float32Array(2048);
    A.genGain = ctx.createGain(); A.genGain.gain.value = 0;
    A.genGain.connect(ctx.destination); A.genGain.connect(A.genAn);
    updateInputInfo();
    return ctx;
  }

  // iOS can leave the audio engine "interrupted" after the app was in the background (or after a call, Siri or an
  // alarm), and WebKit does not always bring it back. A stuck engine delivers no sound, so even a fresh mic stays
  // silent on it: replace it with a new one.
  async function liveCtx() {
    let ctx = ensureCtx(); if (!ctx) return null;
    if (ctx.state !== 'running') { try { await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 300))]); } catch (e) { /* checked below */ } }
    if (ctx.state === 'interrupted' || ctx.state === 'closed' || (NATIVE && ctx.state !== 'running')) {
      ctx = replaceCtx(ctx);
    }
    return ctx;
  }
  // Swap a dead or zombie engine for a new one. The generator is started again if it was playing.
  function replaceCtx(ctx) {
    const genWas = A.genPlaying;
    if (A.genPlaying) genStop();
    disableMic(true);
    try { ctx.close(); } catch (e) { /* already closed */ }
    A.ctx = null; A.buffers = {};
    ctx = ensureCtx();
    if (genWas && ctx) genStart();
    return ctx;
  }
  // iOS can report "running" after a return while currentTime stays frozen, so the meters look stuck.
  async function clockStuck(ctx) {
    if (!ctx || ctx.state !== 'running') return false;
    const t0 = ctx.currentTime;
    await new Promise(r => setTimeout(r, 250));
    return A.ctx === ctx && ctx.state === 'running' && ctx.currentTime === t0;
  }
  // Opening the mic right after the app comes back can fail once while iOS hands the mic back ("could not start
  // audio source"). Try once more before giving up. A plain "no" to the permission is not retried when the user tapped.
  async function openMic(constraints, quiet) {
    try { return await navigator.mediaDevices.getUserMedia(constraints); }
    catch (e) {
      if (e && e.name === 'NotAllowedError' && !quiet) throw e;
      if (e && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) throw e;
      await new Promise(r => setTimeout(r, 600));
      return navigator.mediaDevices.getUserMedia(constraints);
    }
  }

  let micOpening = null;
  async function enableMic(quiet) {
    if (micOpening) return micOpening;
    micOpening = openMicSession(quiet).finally(() => { micOpening = null; });
    return micOpening;
  }
  async function openMicSession(quiet) {
    const ctx = await liveCtx(); if (!ctx) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('Microphone access needs HTTPS or localhost. Using the simulated signal.'); return; }
    try {
      const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 } };
      if (NATIVE && NATIVE.prepareAudio) await NATIVE.prepareAudio();   // measurement mode, loudspeaker output
      let stream, lostPick = false;
      if (S.deviceId) {
        // iOS gives microphones new ids after a reinstall or update, so a saved pick can name a mic that no longer
        // exists ("Invalid constraint"). Forget it and fall back to the default mic rather than failing.
        try { stream = await openMic({ audio: { ...audio, deviceId: { exact: S.deviceId } } }, quiet); }
        catch (e) { if (e && e.name === 'NotAllowedError') throw e; S.deviceId = ''; save(); lostPick = true; }
      }
      if (!stream) stream = await openMic({ audio }, quiet);
      if (lostPick) setTimeout(() => toast('The microphone picked in Settings is no longer available. Using the default microphone.'), 1600);
      if (NATIVE && NATIVE.prepareAudio) await NATIVE.prepareAudio();   // WebKit can change the session when capture starts
      disableMic(true);
      A.stream = stream;
      A.micNode = ctx.createMediaStreamSource(stream);
      makeAnalysers(ctx);
      A.mapMain = buildMap(8192, ctx.sampleRate);
      buildSplWeights(ctx.sampleRate);
      const tr = stream.getAudioTracks()[0];
      A.deviceLabel = tr ? tr.label : '';
      A.trackSettings = tr && tr.getSettings ? tr.getSettings() : null;
      if (tr) tr.addEventListener('ended', () => {
        if (A.stream !== stream) return;                       // an older stream we already replaced
        disableMic(true); setSource('sim');
        if (document.hidden) { micResume = true; return; }     // iOS ends capture in the background: reopen on return
        toast('Microphone disconnected. Using the simulated signal.');
      });
      setSource('mic');
      resetAll();
      SIL.t = 0; SIL.ok = 0; if (!quiet) SIL.tries = 0;   // a tap on MIC starts the silence check afresh
      listDevices();
      if (!quiet) toast('Microphone active' + (A.deviceLabel ? ': ' + A.deviceLabel : '') + '.');
    } catch (err) {
      const why = err && err.name === 'NotAllowedError' ? 'permission was denied' : err && err.name === 'NotFoundError' ? 'no input device was found' : (err && err.message) || 'it could not be opened';
      toast('Microphone unavailable: ' + why + '. Using the simulated signal.');
      setSource('sim');
    }
  }
  // Leaving the app: iOS mutes or ends the mic and can leave audio "interrupted" (not "suspended"). On return, resume
  // audio and reopen the mic if it no longer delivers sound, so MIC never sits there showing nothing.
  // visibilitychange alone is not enough: WKWebView can skip it, document.hidden can stay stale, and Control Center,
  // a call, Siri or the mic prompt only resign the scene active state (Capacitor pause/resume fire on background).
  let micResume = false, recovering = null;
  function micNeedsReopen() {
    const tr = A.stream && A.stream.getAudioTracks()[0];
    return A.src === 'mic' && (!tr || tr.readyState !== 'live' || tr.muted || !A.ctx || A.ctx.state !== 'running');
  }
  function onReturn(force) { recoverFromBackground(force === true); }
  async function recoverFromBackground(force) {
    if (!force && document.hidden) return;
    kickFrames();
    if (recovering) return recovering;
    recovering = (async () => {
      const genWas = A.genPlaying;
      const micWas = A.src === 'mic' || micResume;
      if (A.ctx && A.ctx.state !== 'closed') {
        if (A.ctx.state !== 'running') {
          try { await Promise.race([A.ctx.resume().catch(() => {}), new Promise(r => setTimeout(r, 300))]); } catch (e) { /* checked below */ }
        }
        if (A.ctx && (A.ctx.state !== 'running' || await clockStuck(A.ctx))) replaceCtx(A.ctx);
      } else if (micWas || genWas) ensureCtx();
      if (micWas) {
        micResume = false;
        // Same restart as turning MIC off and on: iOS can leave the old capture graph stalled
        // while the track still looks live and the context still says running.
        await enableMic(true);
      }
      if (genWas && !A.genPlaying) genStart();
      kickFrames();
    })().finally(() => { recovering = null; });
    return recovering;
  }
  function makeAnalysers(ctx) {
    A.anMain = ctx.createAnalyser(); A.anMain.fftSize = 8192; A.anMain.smoothingTimeConstant = 0; A.anMain.minDecibels = -160; A.anMain.maxDecibels = 0;
    A.anSpl = ctx.createAnalyser(); A.anSpl.fftSize = 2048; A.anSpl.smoothingTimeConstant = 0; A.anSpl.minDecibels = -160; A.anSpl.maxDecibels = 0;
    A.micNode.connect(A.anMain); A.micNode.connect(A.anSpl);
  }
  function disableMic(silent) {
    if (A.stream) A.stream.getTracks().forEach(t => t.stop());
    if (A.micNode) try { A.micNode.disconnect(); } catch (e) { /* already */ }
    A.stream = null; A.micNode = null; A.anMain = null; A.anSpl = null;
    if (!silent) { setSource('sim'); resetAll(); }
  }
  function buildSplWeights(sr) {
    const nb = 1024, df = sr / 2048;
    A.splW = {}; A.splBuf = new Float32Array(nb); A.td = new Float32Array(2048);
    for (const t of ['Z', 'A', 'C']) {
      const w = new Float64Array(nb);
      for (let k = 1; k < nb; k++) { const f = k * df; w[k] = f < 10 || f > 22400 ? 0 : dbToP(weightDb(t, f)) * WIN_K; }
      A.splW[t] = w;
    }
  }
  async function listDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
      const sel = $('#devSelect');
      sel.innerHTML = '';
      const def = document.createElement('option'); def.value = ''; def.textContent = 'Default microphone'; sel.appendChild(def);
      devs.forEach((d, i) => { if (d.deviceId === 'default' || !d.deviceId) return; const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || 'Input ' + (i + 1); sel.appendChild(o); });
      sel.value = S.deviceId && [...sel.options].some(o => o.value === S.deviceId) ? S.deviceId : '';
    } catch (e) { /* not permitted yet */ }
  }

  // ---------------- signal generator ----------------
  function noiseBuffer(type) {
    if (A.buffers[type]) return A.buffers[type];
    const ctx = A.ctx, len = 1 << 19, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (type === 'white') { d[i] = w; continue; }
      // Paul Kellet's refined pink filter (−3 dB/oct within ±0.05 dB above 9 Hz)
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856; b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
      d[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926;
    }
    // remove DC, normalise to RMS 1, limit crest factor to 4 (12 dB) so −12 dBFS RMS never clips
    let m = 0; for (let i = 0; i < len; i++) m += d[i]; m /= len;
    let e = 0; for (let i = 0; i < len; i++) { d[i] -= m; e += d[i] * d[i]; }
    const g = 1 / Math.sqrt(e / len);
    for (let i = 0; i < len; i++) { let v = d[i] * g; if (v > 3.98) v = 3.98; else if (v < -3.98) v = -3.98; d[i] = v; }
    // crossfade loop seam
    const xf = 2048; for (let i = 0; i < xf; i++) { const a = i / xf; d[i] = d[i] * a + d[len - xf + i] * (1 - a); }
    A.buffers[type] = buf; return buf;
  }
  const genMaxLevel = () => (S.genType === 'sine' || S.genType === 'sweep' ? -3 : -12);
  const genLinear = () => { const rms = dbToP(S.genLevel / 2); return S.genType === 'sine' || S.genType === 'sweep' ? rms * Math.SQRT2 : rms; };
  function buildGenSource() {
    const ctx = A.ctx;
    if (A.genNode) { const old = A.genNode, oldEnv = A.genEnv, t = ctx.currentTime; oldEnv.gain.setTargetAtTime(0, t, 0.01); setTimeout(() => { try { old.stop(); old.disconnect(); oldEnv.disconnect(); } catch (e) { /* stopped */ } }, 120); }
    clearInterval(A.sweepTimer);
    const env = ctx.createGain(); env.gain.value = 0; env.connect(A.genGain);
    let node;
    if (S.genType === 'pink' || S.genType === 'white') {
      node = ctx.createBufferSource(); node.buffer = noiseBuffer(S.genType); node.loop = true;
    } else {
      node = ctx.createOscillator(); node.type = 'sine';
      node.frequency.value = S.genType === 'sine' ? S.genFreq : 20;
    }
    node.connect(env); node.start();
    const t = ctx.currentTime; env.gain.setTargetAtTime(1, t, 0.015);
    A.genNode = node; A.genEnv = env;
    if (S.genType === 'sweep') scheduleSweep(true);
  }
  function scheduleSweep(restart) {
    const ctx = A.ctx, D = S.sweepDur, osc = A.genNode, env = A.genEnv;
    if (restart) { A.sweepT0 = ctx.currentTime + 0.03; A.sweepNext = A.sweepT0; osc.frequency.cancelScheduledValues(0); env.gain.cancelScheduledValues(0); env.gain.setValueAtTime(0, ctx.currentTime); }
    const plan = () => {
      while (A.sweepNext < ctx.currentTime + 1.5) {
        const t0 = A.sweepNext, f = 4e-3;
        osc.frequency.setValueAtTime(20, t0);
        osc.frequency.exponentialRampToValueAtTime(20000, t0 + D);
        env.gain.setValueAtTime(0, t0); env.gain.linearRampToValueAtTime(1, t0 + f);
        env.gain.setValueAtTime(1, t0 + D - f); env.gain.linearRampToValueAtTime(0, t0 + D);
        A.sweepNext = t0 + D;
      }
    };
    plan(); A.sweepTimer = setInterval(plan, 250);
  }
  function applyGenLevel(instant) {
    if (!A.ctx) return;
    const g = A.genPlaying ? genLinear() : 0, t = A.ctx.currentTime;
    A.genGain.gain.cancelScheduledValues(t);
    if (instant) A.genGain.gain.setValueAtTime(g, t); else A.genGain.gain.setTargetAtTime(g, t, 0.02);
  }
  function genStart() {
    const ctx = ensureCtx(); if (!ctx) return;
    A.genPlaying = true; buildGenSource(); applyGenLevel(); uiGen();
  }
  function genStop() {
    A.genPlaying = false; applyGenLevel(); clearInterval(A.sweepTimer);
    const node = A.genNode, env = A.genEnv; A.genNode = null; A.genEnv = null;
    if (node) setTimeout(() => { try { node.stop(); node.disconnect(); env.disconnect(); } catch (e) { /* stopped */ } }, 150);
    uiGen();
  }

  // ---------------- simulation model (used when no microphone is active) ----------------
  // A pink-noise excitation through a typical small-venue response, measured by a phone mic.
  // Values are produced as "dBFS-equivalent" power so the calibration offset applies exactly as for a real input.
  const SIM_BASE = -120;          // model SPL -> input dBFS (matches default 120 dB offset)
  const SIM_BAND_DB = 64.5;       // per 1/24-oct band SPL of the virtual PA (≈ 88 dB SPL Z broadband)
  const SIM_GEN_DB = 108;         // generator loopback: dBFS -> SPL at the virtual mic position
  function roomDb(f) {
    const l2 = Math.log2;
    let d = 4.5 * Math.exp(-((l2(f / 63) / 0.33) ** 2)) - 4 * Math.exp(-((l2(f / 170) / 0.3) ** 2)) + 2 * Math.exp(-((l2(f / 3000) / 0.8) ** 2)) + 3 / (1 + (f / 90) ** 2);
    if (f < 40) d -= 18 * l2(40 / f);
    if (f > 9000) d -= 4.5 * l2(f / 9000);
    return d;
  }
  const SIM = { room: new Float64Array(NF), floor: new Float64Array(NF), dof: new Int32Array(NF), mult: new Float64Array(NF).fill(1), drift: 0, ring: null, nextRing: 4 };
  for (let i = 0; i < NF; i++) {
    SIM.room[i] = dbToP(roomDb(fC[i]));
    SIM.floor[i] = dbToP(SIM_BASE + 6 + 12 / (1 + fC[i] / 150));
    SIM.dof[i] = clamp(Math.round((fHi[i] - fLo[i]) * 0.17), 1, 48);
  }
  const RING_F = [630, 1000, 1600, 2500, 3150, 4000];
  const genTmp = new Float64Array(NF);
  function simStep(dt, out) {
    SIM.drift += -SIM.drift * dt / 5 + gauss() * Math.sqrt(dt) * 0.9;
    SIM.nextRing -= dt;
    if (!SIM.ring && SIM.nextRing <= 0) { const f = RING_F[(rand() * RING_F.length) | 0] * (0.97 + rand() * 0.06); SIM.ring = { i: Math.round(24 * Math.log2(f / 1000) - 0.5 - FINE_LO), t: 0, rise: 1.4, hold: 1.2, fall: 0.6 }; }
    let ringP = 0, ringI = -9;
    if (SIM.ring) {
      const r = SIM.ring; r.t += dt; const T = r.rise + r.hold + r.fall;
      const env = r.t < r.rise ? r.t / r.rise : r.t < r.rise + r.hold ? 1 : Math.max(0, 1 - (r.t - r.rise - r.hold) / r.fall);
      ringP = dbToP(SIM_BASE + SIM_BAND_DB + 15 - (1 - env) * 40) * (env > 0 ? 1 : 0); ringI = r.i;
      if (r.t >= T) { SIM.ring = null; SIM.nextRing = 6 + rand() * 6; }
    }
    const genOn = A.genPlaying && A.ctx && A.ctx.state === 'running';
    if (genOn) analyserToFine(A.genAn, A.mapGen, genTmp, dbToP(SIM_GEN_DB + SIM_BASE));
    const src = genOn ? 0 : dbToP(SIM_BASE + SIM_BAND_DB + SIM.drift);
    const a = 1 - Math.exp(-dt / 0.085);
    for (let i = 0; i < NF; i++) {
      const k = SIM.dof[i]; let x;
      if (k <= 6) { x = 0; for (let j = 0; j < k; j++) x -= Math.log(1 - rand()); x /= k; } else x = Math.max(0.05, 1 + gauss() / Math.sqrt(k));
      SIM.mult[i] += (x - SIM.mult[i]) * a;
      let p = (src * SIM.room[i] + SIM.floor[i]) * SIM.mult[i];
      if (genOn) p += genTmp[i] * SIM.room[i];
      const di = i - ringI; if (!genOn && di >= -1 && di <= 1) p += ringP * (di === 0 ? 1 : 0.18);
      out[i] = p;
    }
  }

  // ---------------- measurement state ----------------
  const RAW = new Float64Array(NF);
  const R = { avg: new Float64Array(NF), sum: new Float64Array(NF), sumT: 0, init: false, disp: new Float64Array(130), peak: new Float64Array(130).fill(-300), frozen: false,
    spec: new Float64Array(NF), rowAcc: new Float64Array(NF), rowT: 0, specPaused: false };
  const TAU = { fast: 0.125, slow: 1.0 };
  const W3 = ['Z', 'A', 'C'], T2 = ['fast', 'slow'];
  const L = { tw: {}, max: {}, min: {}, E: { Z: 0, A: 0, C: 0 }, T: 0, init: false, hist: {}, histN: 1200, histI: 0, histCount: 0, histAcc: 0, inPeak: -120, inst: { Z: 0, A: 0, C: 0 } };
  for (const w of W3) for (const t of T2) { L.hist[w + t] = new Float32Array(L.histN); }
  const CAL = { on: false, t: 0, acc: 0, dur: 3, fine: null };

  function resetRTA() { R.init = false; R.sumT = 0; R.sum.fill(0); R.peak.fill(-300); G.init = false; G.run.fill(0); G.list = []; }

  // ---------------- GEQ Assist: band set of the console's graphic EQ + ring-out detection ----------------
  // res 0 = GEQ view: the 1/3-octave bars restricted to the bands your console's graphic EQ has. The ring-out helper looks for a
  // narrow peak that stays well above its neighbours for a second, and says which fader to pull down and roughly how far.
  const GEQ_RANGE = { 28: [31.5, 16000], 31: [20, 20000] };   // nominal centres, 1/3 octave
  const GEQ_PROM = 10, GEQ_HOLD = 1.0, GEQ_FLOOR = 35, GEQ_NB = 10;   // dB above neighbours, seconds, dB SPL, fine bands each side (about 5/12 octave)
  const G = { pw: new Float64Array(NF), db: new Float64Array(NF), dd: new Float64Array(NF), run: new Float64Array(NF), prom: new Float64Array(NF), init: false, acc: 0, list: [], cache: {} };
  const resEff = () => (S.res === 0 ? 3 : S.res);
  function geqBands() {
    const k = S.geqSet === 31 ? 31 : 28;
    return G.cache[k] || (G.cache[k] = BANDS[3].filter(b => b.nominal >= GEQ_RANGE[k][0] && b.nominal <= GEQ_RANGE[k][1]));
  }
  const curBands = () => (S.res === 0 ? geqBands() : BANDS[S.res]);
  const tmpN = new Float64Array(2 * (GEQ_NB + 16) + 1);
  function geqStep(dt, cal) {
    const a = 1 - Math.exp(-dt / 0.2);
    if (!G.init) { G.pw.set(RAW); G.init = true; G.acc = 0; } else for (let i = 0; i < NF; i++) G.pw[i] += (RAW[i] - G.pw[i]) * a;
    G.acc += dt; if (G.acc < 0.05) return;
    const step = G.acc; G.acc = 0;
    // Work in dB per hertz so a tone is judged against its surroundings at the analyzer's real resolution:
    // at low frequencies one FFT bin spans many 1/24-octave bands, and a plain band level would favour the widest of them.
    for (let i = 0; i < NF; i++) { G.db[i] = pToDb(G.pw[i] * cal); G.dd[i] = G.db[i] - 10 * Math.log10(fHi[i] - fLo[i]); }
    const binHz = (A.ctx ? A.ctx.sampleRate : 48000) / 8192;
    for (let i = 1; i < NF - 1; i++) {
      const ex = Math.min(16, Math.max(2, Math.ceil(binHz / (fC[i] * 0.029)) + 1));   // fine bands one FFT bin spans: keep the reference clear of the peak
      let n = 0;
      for (let j = Math.max(0, i - GEQ_NB - ex); j <= Math.min(NF - 1, i + GEQ_NB + ex); j++) if (Math.abs(j - i) >= ex) tmpN[n++] = G.dd[j];
      const nb = tmpN.subarray(0, n).sort(), prom = G.dd[i] - nb[n >> 1];
      G.prom[i] = prom;
      if (prom >= GEQ_PROM && G.db[i] >= GEQ_FLOOR && G.dd[i] >= G.dd[i - 1] && G.dd[i] >= G.dd[i + 1]) G.run[i] += step;
      else G.run[i] = Math.max(0, G.run[i] - 2 * step);
    }
    // peaks held long enough, grouped when contiguous and placed at their power-weighted centre
    const bands = geqBands(), lo = bands[0].lo, hi = bands[bands.length - 1].hi, found = [], byBand = new Map();
    for (let i = 1; i < NF - 1;) {
      if (G.run[i] < GEQ_HOLD) { i++; continue; }
      let sw = 0, swf = 0, prom = 0;
      for (; i < NF - 1 && G.run[i] >= GEQ_HOLD; i++) { sw += G.pw[i]; swf += G.pw[i] * Math.log2(fC[i]); prom = Math.max(prom, G.prom[i]); }
      found.push({ f: 2 ** (swf / sw), prom, lvl: pToDb(sw * cal) });
    }
    // a weaker peak within the window's main lobe (about 3 bins) of a louder one is that tone's skirt, not a second ring
    found.sort((p, q) => q.lvl - p.lvl);
    const kept = found.filter((c, k) => !found.slice(0, k).some(o => Math.abs(o.f - c.f) < 3.2 * binHz));
    for (const c of kept) {
      if (c.f < lo || c.f > hi) continue;
      let bi = 0, best = 1e9;
      for (let b = 0; b < bands.length; b++) { const d = Math.abs(Math.log2(c.f / bands[b].fc)); if (d < best) { best = d; bi = b; } }
      if (byBand.has(bi)) continue;
      const was = G.list.find(o => o.band === bands[bi].nominal), cut = clamp(Math.round(c.prom / 2), 2, 6);
      byBand.set(bi, { bi, band: bands[bi].nominal, f: c.f, prom: c.prom, lvl: c.lvl, cut: was ? Math.max(was.cut, cut) : cut });   // hold the largest cut while the band stays listed, so the number does not flicker
    }
    G.list = [...byBand.values()].slice(0, 3);   // loudest first
  }
  function resetPeaks() { R.peak.fill(-300); if (S.avg === 'inf') { R.sum.fill(0); R.sumT = 0; } }
  function resetSPL() { L.init = false; L.T = 0; for (const w of W3) L.E[w] = 0; L.histI = 0; L.histCount = 0; L.histAcc = 0; }
  function resetAll() { resetRTA(); resetSPL(); }

  // iOS can hand the mic back after the app was in the background looking "on" but sending pure digital silence
  // (every sample exactly zero). A working microphone never does that, even in a silent room, so after 1.5 s of it
  // the mic is reopened, as turning MIC off and on does. Three tries, then the user is told.
  const SIL = { t: 0, tries: 0, ok: 0, busy: false };
  // A few corrupt samples as iOS hands the mic back can leave WebKit's analysers returning "not a number" for good
  // (each frame is mixed with the last one), while the raw input (the IN meter) is fine: the graph goes blank. Swap in
  // fresh analysers on the same mic, as turning MIC off and on does. If that does not hold, reopen the mic.
  const BAD = { t: 0, swaps: 0, ok: 0 };
  function watchAnalysers(bad, dt) {
    if (!bad) { BAD.t = 0; if ((BAD.ok += dt) > 10) BAD.swaps = 0; return; }
    BAD.ok = 0;
    if ((BAD.t += dt) < 0.25 || SIL.busy) return;
    BAD.t = 0;
    if (BAD.swaps++ < 2 && A.ctx && A.micNode) {
      try { A.micNode.disconnect(); } catch (e) { /* already */ }
      makeAnalysers(A.ctx); resetAll();
    } else { BAD.swaps = 0; SIL.busy = true; enableMic(true).finally(() => { SIL.busy = false; }); }
  }
  function watchSilence(pk, dt) {
    if (document.hidden || SIL.busy) { SIL.t = 0; return; }
    if (pk > 0) { SIL.t = 0; if ((SIL.ok += dt) > 10) SIL.tries = 0; return; }
    SIL.ok = 0;
    if ((SIL.t += dt) < 1.5) return;
    SIL.t = 0;
    if (SIL.tries >= 3) {
      if (SIL.tries++ === 3) toast("The microphone isn't sending any sound. Close other apps that use it, then turn MIC off and on.");
      return;
    }
    SIL.tries++; SIL.busy = true;
    enableMic(true).finally(() => { SIL.busy = false; SIL.t = 0; });
  }

  function process(dt) {
    const cal = dbToP(S.calOffset);
    let pZ, pA, pC;
    if (A.src === 'mic' && A.anMain && A.ctx && A.ctx.state === 'running') {
      let bad = analyserToFine(A.anMain, A.mapMain, RAW, 1);
      A.anSpl.getFloatFrequencyData(A.splBuf);
      let z = 0, a = 0, c = 0; const b = A.splBuf, wz = A.splW.Z, wa = A.splW.A, wc = A.splW.C;
      for (let k = 1; k < b.length; k++) { const v = b[k]; if (v !== v || v === Infinity) { bad++; continue; } if (v < -200) continue; const p = Math.exp(v * LN10_10); z += p * wz[k]; a += p * wa[k]; c += p * wc[k]; }
      watchAnalysers(bad, dt);
      pZ = z; pA = a; pC = c;
      A.anSpl.getFloatTimeDomainData(A.td); let pk = 0; for (let i = 0; i < A.td.length; i++) { const v = Math.abs(A.td[i]); if (v > pk) pk = v; }
      L.inPeak = Math.max(20 * Math.log10(pk + 1e-9), L.inPeak - 30 * dt);
      watchSilence(pk, dt);
    } else if (A.src === 'mic') {
      // Interrupted or not yet resumed: do not call into the audio engine (that can stall the main thread on iOS).
      RAW.fill(0); pZ = 0; pA = 0; pC = 0;
      L.inPeak = Math.max(-100, L.inPeak - 30 * dt);
    } else {
      simStep(dt, RAW);
      pZ = 0; pA = 0; pC = 0;
      for (let i = 0; i < NF; i++) { const p = RAW[i]; pZ += p; pA += p * WFINE.A[i]; pC += p * WFINE.C[i]; }
      L.inPeak = Math.max(pToDb(pZ) + 11, L.inPeak - 30 * dt);
    }
    if (CAL.on) { CAL.acc += pZ * dt; for (let i = 0; i < NF; i++) CAL.fine[i] += RAW[i] * dt; CAL.t += dt; if (CAL.t >= CAL.dur) finishCal(); }

    if (S.res === 0 && !R.frozen) geqStep(dt, cal);
    // ---- RTA averaging (power domain, selected weighting) ----
    const wt = WFINE[S.weight];
    if (!R.frozen) {
      if (!R.init) { for (let i = 0; i < NF; i++) R.avg[i] = RAW[i] * wt[i]; R.init = true; }
      if (S.avg === 'inf') {
        R.sumT += dt; for (let i = 0; i < NF; i++) { R.sum[i] += RAW[i] * wt[i] * dt; R.avg[i] = R.sum[i] / R.sumT; }
      } else {
        const a = 1 - Math.exp(-dt / TAU[S.avg]);
        for (let i = 0; i < NF; i++) R.avg[i] += (RAW[i] * wt[i] - R.avg[i]) * a;
      }
      const bands = curBands();
      for (let b = 0; b < bands.length; b++) {
        let s = 0; for (let i = bands[b].i0; i < bands[b].i1; i++) s += R.avg[i];
        if (!Number.isFinite(s)) { resetRTA(); R.avg.fill(0); break; }
        const db = pToDb(s * cal); R.disp[b] = db; if (db > R.peak[b]) R.peak[b] = db;
      }
    }
    // ---- spectrogram (fast, selected weighting) ----
    if (!R.specPaused) {
      const a = 1 - Math.exp(-dt / 0.06);
      for (let i = 0; i < NF; i++) { R.spec[i] += (RAW[i] * wt[i] - R.spec[i]) * a; R.rowAcc[i] += R.spec[i] * dt; }
      R.rowT += dt;
      const rowDur = S.specSpan / SPEC_ROWS;
      if (R.rowT >= rowDur) {
        let n = Math.min(4, Math.floor(R.rowT / rowDur));
        for (let i = 0; i < NF; i++) R.rowAcc[i] /= R.rowT;
        while (n-- > 0) pushSpecRow(R.rowAcc, cal);
        R.rowAcc.fill(0); R.rowT = 0;
      }
    }
    // ---- SPL ----
    const inst = { Z: pZ * cal, A: pA * cal, C: pC * cal };
    L.inst = inst;
    if (!L.init) { for (const w of W3) for (const t of T2) { L.tw[w + t] = inst[w]; L.max[w + t] = -300; L.min[w + t] = 300; } L.init = true; }
    L.T += dt;
    for (const w of W3) {
      L.E[w] += inst[w] * dt;
      for (const t of T2) {
        const k = w + t; L.tw[k] += (inst[w] - L.tw[k]) * (1 - Math.exp(-dt / TAU[t]));
        const db = pToDb(L.tw[k]);
        if (db > L.max[k]) L.max[k] = db;
        if (L.T > 1.5 && db < L.min[k]) L.min[k] = db;
      }
    }
    L.histAcc += dt;
    while (L.histAcc >= 0.1) {
      L.histAcc -= 0.1;
      for (const w of W3) for (const t of T2) L.hist[w + t][L.histI] = pToDb(L.tw[w + t]);
      L.histI = (L.histI + 1) % L.histN; L.histCount = Math.min(L.histN, L.histCount + 1);
    }
  }

  // ---------------- canvases ----------------
  const DPR = () => Math.min(window.devicePixelRatio || 1, 3);
  function fit(cv) {
    const r = cv.getBoundingClientRect(), d = DPR();
    const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; cv._grad = null; }
    const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0);
    return { g, W: r.width, H: r.height };
  }
  const C = { teal: '#2AA9E0', tealHi: '#5CC4EE', steel: '#8E8E93', lav: '#2AA9E0', lavHi: '#8FDCF8', amber: '#FFD60A', red: '#FF453A', green: '#30D158', grid: '#121214', grid2: '#1D1D20', label: '#6E6E73', ink: '#F5F5F7', pop: 'rgba(28,28,30,.94)', popLine: 'rgba(255,255,255,.12)' };
  const MONO = 'Geist, system-ui, -apple-system, sans-serif';   // chart labels use the UI face (tabular figures come from the font)
  const AXIS_F = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const AXIS_LBL = ['31', '63', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];

  function freqGrid(g, x0, y0, pw, ph) {
    g.lineWidth = 1;
    for (const f of [20, 30, 40, 50, 70, 80, 90, 200, 300, 400, 600, 700, 800, 900, 3000, 5000, 6000, 7000, 9000, 20000]) {
      const x = Math.round(x0 + xNorm(f) * pw) + 0.5; g.strokeStyle = C.grid; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y0 + ph); g.stroke();
    }
    for (const f of AXIS_F) {
      const x = Math.round(x0 + xNorm(f) * pw) + 0.5;
      g.strokeStyle = f === 1000 ? '#2A2A2E' : C.grid2; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y0 + ph); g.stroke();
    }
  }
  function freqLabels(g, x0, y, pw) {
    g.font = `500 10px ${MONO}`; g.textAlign = 'center'; g.textBaseline = 'top';
    AXIS_F.forEach((f, j) => { g.fillStyle = f === 1000 ? '#AEAEB2' : C.label; g.fillText(AXIS_LBL[j], Math.round(x0 + xNorm(f) * pw) + 0.5, y); });
  }

  // cursor (touch / mouse) readout
  const CURSOR = { rta: null, spectro: null };
  function bindCursor(cv, key) {
    const set = e => { const r = cv.getBoundingClientRect(); CURSOR[key] = { x: e.clientX - r.left, y: e.clientY - r.top }; };
    cv.addEventListener('pointerdown', e => { set(e); cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || e.buttons) set(e); });
    cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') CURSOR[key] = null; });
    cv.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') CURSOR[key] = null; });
  }

  function drawRTA() {
    const cv = $('#rtaCanvas'); const { g, W, H } = fit(cv);
    const Lm = 34, Rm = 8, Tm = 10, Bm = 22, pw = W - Lm - Rm, ph = H - Tm - Bm;
    const top = S.rtaTop, range = S.rtaRange, bot = top - range;
    const y = db => Tm + (top - db) / range * ph, x = f => Lm + xNorm(f) * pw;
    g.clearRect(0, 0, W, H);
    // dB grid
    g.font = `500 10px ${MONO}`; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let db = bot; db <= top; db += 5) {
      const yy = Math.round(y(db)) + 0.5, major = db % 10 === 0;
      g.strokeStyle = major ? C.grid2 : C.grid; g.lineWidth = 1; g.beginPath(); g.moveTo(Lm, yy); g.lineTo(Lm + pw, yy); g.stroke();
      if (major) { g.fillStyle = C.label; g.fillText(String(db), Lm - 6, yy); }
    }
    freqGrid(g, Lm, Tm, pw, ph); freqLabels(g, Lm, Tm + ph + 6, pw);
    g.save(); g.beginPath(); g.rect(Lm, Tm, pw, ph); g.clip();
    // bars
    if (!cv._grad || cv._gradKey !== H + ':' + top) {
      const gr = g.createLinearGradient(0, Tm + ph, 0, Tm);
      gr.addColorStop(0, '#021420'); gr.addColorStop(0.42, '#0B4F74'); gr.addColorStop(0.72, '#2AA9E0'); gr.addColorStop(0.9, '#8FDCF8'); gr.addColorStop(1, '#EAF8FF');
      cv._grad = gr; cv._gradKey = H + ':' + top;
    }
    const bands = curBands(), gap = S.res >= 12 ? 1 : S.res >= 6 ? 1.5 : 2, dpr = DPR(), sn = v => Math.round(v * dpr) / dpr;   // snap to device pixels so edges stay crisp
    g.fillStyle = cv._grad;
    for (let b = 0; b < bands.length; b++) {
      const lv = R.disp[b]; if (lv <= bot) continue;
      const x0 = sn(x(bands[b].lo) + gap / 2), x1 = sn(x(bands[b].hi) - gap / 2), yy = sn(y(lv));
      g.fillRect(x0, yy, x1 - x0, Tm + ph - yy);
    }
    g.fillStyle = 'rgba(220,244,255,.75)';
    for (let b = 0; b < bands.length; b++) { const lv = R.disp[b]; if (lv <= bot) continue; const x0 = sn(x(bands[b].lo) + gap / 2), x1 = sn(x(bands[b].hi) - gap / 2); g.fillRect(x0, sn(y(lv)), x1 - x0, 1 / dpr); }
    // peak hold: one device-pixel-thin cap
    g.fillStyle = C.ink;
    for (let b = 0; b < bands.length; b++) { const pk = R.peak[b]; if (pk <= bot) continue; const x0 = sn(x(bands[b].lo) + gap / 2), x1 = sn(x(bands[b].hi) - gap / 2); g.fillRect(x0, sn(y(pk)) - 1, x1 - x0, 2 / dpr * 1.5); }
    // GEQ Assist: suggested fader cut above the offending band
    if (S.res === 0) for (const s of G.list) {
      const b = bands[s.bi]; if (!b) continue;
      const cx = (x(b.lo) + x(b.hi)) / 2, yy = Math.max(y(Math.max(R.disp[s.bi], R.peak[s.bi])) - 6, Tm + 12);
      g.fillStyle = C.red; g.font = `600 11px ${MONO}`; g.textAlign = 'center'; g.textBaseline = 'bottom'; g.fillText('−' + s.cut, cx, yy);
    }
    // smoothed curve: fractional-octave smoothing of the fine data, scaled to the displayed bandwidth
    if (S.showLine) {
      const per = 24 / resEff(), half = Math.max(2, per / 2), cal = dbToP(S.calOffset);
      g.beginPath();
      let started = false, px = 0, py = 0;
      for (let i = 0; i < NF; i++) {
        let s = 0, wsum = 0;
        for (let j = Math.max(0, Math.floor(i - half)); j <= Math.min(NF - 1, Math.ceil(i + half)); j++) { const w = 1 - Math.abs(j - i) / (half + 1); s += R.avg[j] * w; wsum += w; }
        const lv = pToDb(s / wsum * per * cal), xx = x(fC[i]), yy = y(Math.max(lv, bot - 5));
        if (!started) { g.moveTo(xx, yy); started = true; } else g.quadraticCurveTo(px, py, (px + xx) / 2, (py + yy) / 2);
        px = xx; py = yy;
      }
      g.lineTo(px, py);
      g.lineJoin = 'round'; g.lineCap = 'round';
      g.strokeStyle = 'rgba(245,245,247,.9)'; g.lineWidth = 1.4; g.stroke();
    }
    // cursor
    const cur = CURSOR.rta;
    if (cur && cur.x >= Lm && cur.x <= Lm + pw) {
      const f = F_MIN * 2 ** ((cur.x - Lm) / pw * LOG_SPAN);
      let b = bands.findIndex(bd => f >= bd.lo && f < bd.hi); if (b < 0) b = bands.length - 1;
      const bd = bands[b], cx = (x(bd.lo) + x(bd.hi)) / 2;
      g.strokeStyle = 'rgba(245,245,247,.5)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(cx, Tm); g.lineTo(cx, Tm + ph); g.stroke(); g.setLineDash([]);
      const txt = `${fmtHzU(S.res <= 3 ? bd.nominal : bd.fc)}  ${R.disp[b].toFixed(1)} dB`;
      g.font = `600 11px ${MONO}`; const tw = g.measureText(txt).width + 16;
      const bx = clamp(cx - tw / 2, Lm + 2, Lm + pw - tw - 2);
      g.fillStyle = C.pop; roundRect(g, bx, Tm + 6, tw, 22, 11); g.fill(); g.strokeStyle = C.popLine; g.stroke();
      g.fillStyle = C.ink; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(txt, bx + 8, Tm + 17);
    }
    if (R.frozen) badge(g, Lm + pw - 8, Tm + 8, 'FROZEN', C.tealHi);
    g.restore();
  }
  function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function badge(g, xr, yt, txt, col) {
    g.font = `700 10px ${MONO}`; const w = g.measureText(txt).width + 14;
    g.fillStyle = 'rgba(0,0,0,.72)'; roundRect(g, xr - w, yt, w, 20, 10); g.fill(); g.strokeStyle = col; g.lineWidth = 1; g.stroke();
    g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, xr - w / 2, yt + 10.5);
  }

  // ---- spectrogram ring buffer ----
  const SPEC_ROWS = 600;
  const specOff = document.createElement('canvas'); specOff.width = NF; specOff.height = SPEC_ROWS;
  const specG = specOff.getContext('2d');
  specG.fillStyle = '#000'; specG.fillRect(0, 0, NF, SPEC_ROWS);
  const specRow = specG.createImageData(NF, 1);
  let specW = SPEC_ROWS - 1;
  const LUT = (() => {
    const stops = [[0, [0, 0, 0]], [0.16, [4, 18, 36]], [0.36, [9, 64, 104]], [0.54, [22, 128, 190]], [0.7, [42, 169, 224]], [0.84, [143, 220, 248]], [0.94, [214, 242, 255]], [1, [255, 255, 255]]];
    const lut = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = i / 255; let k = 0; while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      const [t0, c0] = stops[k], [t1, c1] = stops[k + 1], u = clamp((t - t0) / (t1 - t0), 0, 1);
      for (let j = 0; j < 3; j++) lut[i * 3 + j] = c0[j] + (c1[j] - c0[j]) * u;
    }
    return lut;
  })();
  function pushSpecRow(pw, cal) {
    const top = S.rtaTop - 9, lo = top - S.specRange, d = specRow.data;  // fine bands sit ~9 dB below 1/3-oct levels
    for (let i = 0; i < NF; i++) {
      const v = clamp((pToDb(pw[i] * cal) - lo) / S.specRange, 0, 1), c = (v * 255) | 0;
      d[i * 4] = LUT[c * 3]; d[i * 4 + 1] = LUT[c * 3 + 1]; d[i * 4 + 2] = LUT[c * 3 + 2]; d[i * 4 + 3] = 255;
    }
    specG.putImageData(specRow, 0, specW);
    specW = (specW - 1 + SPEC_ROWS) % SPEC_ROWS;
  }
  function clearSpec() { specG.fillStyle = '#000'; specG.fillRect(0, 0, NF, SPEC_ROWS); }
  function drawSpec() {
    const cv = $('#specCanvas'); const { g, W, H } = fit(cv);
    const Lm = 34, Rm = 20, Tm = 8, Bm = 22, pw = W - Lm - Rm, ph = H - Tm - Bm;
    g.clearRect(0, 0, W, H);
    g.imageSmoothingEnabled = true;
    const r0 = specW + 1, n1 = SPEC_ROWS - r0, sy = ph / SPEC_ROWS;
    if (n1 > 0) g.drawImage(specOff, 0, r0, NF, n1, Lm, Tm, pw, n1 * sy);
    if (r0 > 0) g.drawImage(specOff, 0, 0, NF, r0, Lm, Tm + n1 * sy, pw, r0 * sy);
    // overlays
    g.save(); g.globalAlpha = 0.12; freqGrid(g, Lm, Tm, pw, ph); g.restore(); freqLabels(g, Lm, Tm + ph + 6, pw);
    // time axis
    g.font = `500 10px ${MONO}`; g.fillStyle = C.label; g.textAlign = 'right'; g.textBaseline = 'middle';
    const span = S.specSpan, step = span <= 10 ? 2 : span <= 30 ? 5 : 10;
    for (let t = 0; t <= span; t += step) { const yy = Tm + t / span * ph; g.fillText((t === 0 ? '0' : '−' + t) + 's', Lm - 5, clamp(yy, Tm + 5, Tm + ph - 5)); g.fillStyle = 'rgba(255,255,255,.07)'; g.fillRect(Lm, Math.round(yy), pw, 1); g.fillStyle = C.label; }
    // colour bar
    const cbx = W - Rm + 6, grd = g.createLinearGradient(0, Tm + ph, 0, Tm);
    for (let i = 0; i <= 8; i++) { const c = Math.round(i / 8 * 255); grd.addColorStop(i / 8, `rgb(${LUT[c * 3]},${LUT[c * 3 + 1]},${LUT[c * 3 + 2]})`); }
    g.fillStyle = grd; roundRect(g, cbx, Tm, 8, ph, 0); g.fill();
    const cur = CURSOR.spectro;
    if (cur && cur.x >= Lm && cur.x <= Lm + pw && cur.y >= Tm && cur.y <= Tm + ph) {
      const f = F_MIN * 2 ** ((cur.x - Lm) / pw * LOG_SPAN), t = (cur.y - Tm) / ph * span;
      g.strokeStyle = 'rgba(245,245,247,.55)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(cur.x, Tm); g.lineTo(cur.x, Tm + ph); g.moveTo(Lm, cur.y); g.lineTo(Lm + pw, cur.y); g.stroke(); g.setLineDash([]);
      const txt = `${fmtHzU(f)}  −${t.toFixed(1)} s`; g.font = `600 11px ${MONO}`; const tw = g.measureText(txt).width + 16;
      const bx = clamp(cur.x + 8, Lm + 2, Lm + pw - tw - 2), by = clamp(cur.y - 30, Tm + 4, Tm + ph - 26);
      g.fillStyle = C.pop; roundRect(g, bx, by, tw, 22, 11); g.fill(); g.fillStyle = C.ink; g.textAlign = 'left'; g.fillText(txt, bx + 8, by + 11);
    }
    if (R.specPaused) badge(g, Lm + pw - 8, Tm + 8, 'PAUSED', C.lavHi);
  }

  function drawSPLHist() {
    const cv = $('#splCanvas'); const { g, W, H } = fit(cv);
    const Lm = 30, Rm = 8, Tm = 22, Bm = 18, pw = W - Lm - Rm, ph = H - Tm - Bm;
    const key = S.splW + S.splT, h = L.hist[key];
    // auto range around data
    let mx = -300, mn = 300;
    for (let j = 0; j < L.histCount; j++) { const v = h[(L.histI - 1 - j + L.histN) % L.histN]; if (v > mx) mx = v; if (v < mn) mn = v; }
    if (L.histCount === 0) { mx = 90; mn = 50; }
    let top = Math.ceil((mx + 5) / 10) * 10, bot = Math.floor((mn - 5) / 10) * 10; if (top - bot < 30) bot = top - 30;
    // A phone mic reads nothing real below ~20 dB SPL; the silent instant as the mic starts must not stretch the scale to −60.
    bot = Math.max(bot, Math.min(20, top - 30)); L.histRange = [bot, top];
    const y = v => Tm + (top - v) / (top - bot) * ph;
    g.clearRect(0, 0, W, H);
    g.font = `600 10px ${MONO}`; g.fillStyle = C.label; g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillText('Level history · 2 min', 10, 7);
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let v = bot; v <= top; v += 10) { const yy = Math.round(y(v)) + 0.5; g.strokeStyle = C.grid2; g.lineWidth = 1; g.beginPath(); g.moveTo(Lm, yy); g.lineTo(Lm + pw, yy); g.stroke(); g.fillText(String(v), Lm - 5, yy); }
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (let s = 0; s <= 120; s += 30) { const xx = Lm + pw - s / 120 * pw; g.fillText(s === 0 ? 'now' : '−' + s + 's', clamp(xx, Lm + 12, Lm + pw - 12), Tm + ph + 5); }
    if (85 > bot && 85 < top) {
      const yy = Math.round(y(85)) + 0.5; g.strokeStyle = 'rgba(245,245,247,.28)'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(Lm, yy); g.lineTo(Lm + pw, yy); g.stroke(); g.setLineDash([]);
      g.fillStyle = '#AEAEB2'; g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText('85 dB', Lm + 4, yy - 2);
    }
    const n = L.histCount; if (n < 2) return;
    g.save(); g.beginPath(); g.rect(Lm, Tm, pw, ph); g.clip();
    g.beginPath();
    for (let j = 0; j < n; j++) { const v = h[(L.histI - 1 - j + L.histN) % L.histN], xx = Lm + pw - j / (L.histN - 1) * pw, yy = y(v); if (j === 0) g.moveTo(xx, yy); else g.lineTo(xx, yy); }
    const xEnd = Lm + pw - (n - 1) / (L.histN - 1) * pw;
    g.strokeStyle = C.tealHi; g.lineWidth = 1.6; g.lineJoin = 'round'; g.stroke();
    g.lineTo(xEnd, Tm + ph); g.lineTo(Lm + pw, Tm + ph); g.closePath();
    const fg = g.createLinearGradient(0, Tm, 0, Tm + ph); fg.addColorStop(0, 'rgba(42,169,224,.30)'); fg.addColorStop(1, 'rgba(42,169,224,0)'); g.fillStyle = fg; g.fill();
    g.restore();
  }

  const genFine = new Float64Array(NF);
  function drawGenSpec() {
    const cv = $('#genCanvas'); const { g, W, H } = fit(cv);
    const Lm = 30, Rm = 4, Tm = 4, Bm = 16, pw = W - Lm - Rm, ph = H - Tm - Bm, top = 0, range = 80;
    const y = db => Tm + (top - db) / range * ph, x = f => Lm + xNorm(f) * pw;
    g.clearRect(0, 0, W, H);
    g.font = `500 9px ${MONO}`; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let db = top; db >= top - range; db -= 20) { const yy = Math.round(y(db)) + 0.5; g.strokeStyle = C.grid2; g.lineWidth = 1; g.beginPath(); g.moveTo(Lm, yy); g.lineTo(Lm + pw, yy); g.stroke(); g.fillStyle = C.label; g.fillText(String(db), Lm - 5, yy); }
    freqGrid(g, Lm, Tm, pw, ph); g.font = `500 9px ${MONO}`;
    g.textAlign = 'center'; g.textBaseline = 'top';
    AXIS_F.forEach((f, j) => { if (j % 2 === 1 || f === 16000) { g.fillStyle = C.label; g.fillText(AXIS_LBL[j], x(f), Tm + ph + 4); } });
    if (!(A.genPlaying && A.ctx && A.ctx.state === 'running')) {
      g.font = `600 11px ${MONO}`; g.fillStyle = C.label; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('Signal off · dBFS', Lm + pw / 2, Tm + ph / 2); return;
    }
    analyserToFine(A.genAn, A.mapGen, genFine, 1);
    const bands = BANDS[3]; g.fillStyle = C.teal;
    const gr = g.createLinearGradient(0, Tm + ph, 0, Tm); gr.addColorStop(0, '#021420'); gr.addColorStop(0.6, '#2AA9E0'); gr.addColorStop(1, '#EAF8FF'); g.fillStyle = gr;
    for (const bd of bands) { let s = 0; for (let i = bd.i0; i < bd.i1; i++) s += genFine[i]; const lv = pToDb(s); if (lv <= top - range) continue; const x0 = x(bd.lo) + 1.5, x1 = x(bd.hi) - 1.5, yy = y(Math.min(lv, top)); g.fillRect(x0, yy, x1 - x0, Tm + ph - yy); }
  }

  // ---------------- UI ----------------
  let screen = Q.get('screen') || 'rta';
  function show(name) {
    if (!isPro() && PRO_TABS.includes(name)) { openPro(() => show(name)); return; }
    if (!$(`.screen[data-screen="${name}"]`)) name = 'rta';
    screen = name;
    $$('.screen').forEach(s => s.classList.toggle('active', s.dataset.screen === name));
    $$('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    if (name === 'settings') updateInputInfo();
  }
  function bindSeg(seg) {
    const key = seg.dataset.key;
    seg.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const raw = b.dataset.v, v = typeof DEFAULTS[key] === 'number' ? Number(raw) : raw;
      if (key === 'res' && !isPro() && PRO_RES.includes(v)) { openPro(() => { S.res = v; save(); syncSegs(); onSetting('res', true); }); return; }
      const changed = S[key] !== v; S[key] = v; save(); syncSegs();
      onSetting(key, changed);
    });
  }
  function syncSegs() { $$('[data-key]').forEach(seg => { const v = String(S[seg.dataset.key]); $$('button', seg).forEach(b => b.classList.toggle('on', b.dataset.v === v)); }); }
  function onSetting(key, changed) {
    if (key === 'res' || key === 'geqSet') { R.peak.fill(-300); G.init = false; G.run.fill(0); G.list = []; }
    if (key === 'weight' && changed) { R.init = false; R.sum.fill(0); R.sumT = 0; R.peak.fill(-300); }
    if (key === 'avg') { R.sum.fill(0); R.sumT = 0; R.init = false; R.peak.fill(-300); }
    if (key === 'genType') {
      S.genLevel = Math.min(S.genLevel, genMaxLevel()); save();
      if (A.genPlaying) { buildGenSource(); applyGenLevel(); }
      uiGen();
    }
    if (key === 'sweepDur' && A.genPlaying && S.genType === 'sweep') { buildGenSource(); }
    if (key === 'specRange' || key === 'rtaTop') clearSpec();
    if (key === 'calRef') uiCal();
  }

  // ---------------- Pro unlock ----------------
  // Free: RTA (1/1 and 1/3 octave), SPL meter, calibration. Pro (one-time purchase): signal generator, waterfall, 1/6 and 1/12 octave.
  // Locking applies only where purchases exist: inside the native app (which defines window.PocketRTANative before this script
  // loads) or when forced with ?gate=1. A browser build cannot enforce a paywall, so it stays fully unlocked.
  // Native bridge: { buyPro(): Promise<boolean>, restorePro(): Promise<boolean>, isPro(): Promise<boolean>, price?: string }
  const NATIVE = window.PocketRTANative || null;
  const GATED = !!NATIVE || Q.get('gate') === '1';
  const PRO_TABS = ['spectro', 'gen'], PRO_RES = [0, 6, 12];   // res 0 is GEQ Assist
  const isPro = () => !GATED || S.pro === true;
  let proAfter = null;
  function uiPro() {
    const pro = isPro(), price = (NATIVE && NATIVE.price) || '$1.99';
    $$('.tabbar button').forEach(b => b.classList.toggle('pro-lock', !pro && PRO_TABS.includes(b.dataset.tab)));
    $$('[data-key=res] button').forEach(b => b.classList.toggle('pro-lock', !pro && PRO_RES.includes(Number(b.dataset.v))));
    $('#proGroup').hidden = !GATED; $('#proStatus').textContent = pro ? 'Pro unlocked' : 'Free';
    $('#proBuyBtn').hidden = pro; $('#proBuyBtn').textContent = 'Unlock Pro · ' + price; $('#proPrice').textContent = price;
  }
  function setPro(v) { S.pro = !!v; save(); applyPro(); }
  function applyPro() {
    if (!isPro()) {   // e.g. the store reports a refund while a Pro setting or screen is active
      if (PRO_RES.includes(S.res)) { S.res = 3; save(); syncSegs(); onSetting('res', true); }
      if (PRO_TABS.includes(screen)) { if (A.genPlaying) genStop(); show('rta'); }
    }
    uiPro();
  }
  function proNote(msg) { const n = $('#proSheetNote'); n.textContent = msg || ''; n.hidden = !msg; }
  function openPro(after) { uiPro(); proNote(''); proAfter = after || null; $('#proSheet').hidden = false; $('#proSheetBuy').focus(); }
  function closePro() { $('#proSheet').hidden = true; proNote(''); proAfter = null; }
  function proUnlocked() { const after = proAfter; setPro(true); closePro(); toast('Pro unlocked. Thank you!'); if (after) after(); }
  // The purchase sheet covers the toast, so a failed buy or restore also writes the result on the sheet.
  function proSay(msg) { if (!$('#proSheet').hidden) proNote(msg); toast(msg); }
  // Buying: Apple can finish a purchase after the sheet closes (a slow confirmation, Ask to Buy, a password prompt), so after
  // every attempt the app keeps asking the store for a minute, and asks again each time it comes back to the foreground.
  // Every outcome gets a message: nothing happens silently.
  let buying = false, proWatchT = 0;
  function buyBusy(on) {
    buying = on; const b = $('#proSheetBuy');
    b.disabled = on; b.setAttribute('aria-busy', String(on)); b.textContent = on ? 'Contacting the App Store…' : 'Unlock Pro';
  }
  function watchPro(ms) {
    if (!NATIVE || !NATIVE.isPro) return;
    clearInterval(proWatchT); const end = Date.now() + (ms || 60000);
    proWatchT = setInterval(() => {
      if (isPro() || Date.now() > end) { clearInterval(proWatchT); return; }
      NATIVE.isPro().then(v => { if (v && !isPro()) { clearInterval(proWatchT); proUnlocked(); } }).catch(() => {});
    }, 3000);
  }
  function checkPro() {
    if (!NATIVE || !NATIVE.isPro) return;
    NATIVE.isPro().then(v => { if (v && !isPro()) proUnlocked(); else if (!v && S.pro) setPro(false); }).catch(() => {});
  }
  async function buyPro() {
    if (!NATIVE || !NATIVE.buyPro) { toast('Purchases are available in the iOS app.'); return; }
    if (buying) return;
    buyBusy(true); proNote('');
    try {
      const r = await NATIVE.buyPro();
      const status = r === true ? 'purchased' : r && typeof r === 'object' ? (r.pro ? 'purchased' : r.status || 'cancelled') : 'cancelled';
      if (status === 'purchased') { proUnlocked(); return; }
      if (status === 'pending') proSay('Waiting for Apple to approve the purchase. Pro unlocks by itself as soon as it goes through.');
      else if (status === 'unavailable') proSay('Pro can\'t be bought from the App Store right now. Please try again later.');
      else if (status === 'unverified') proSay('Apple could not confirm the purchase yet. Give it a minute, or tap Restore purchase.');
      else proSay('Pro did not unlock. You were not charged. If you already bought Pro, tap Restore purchase.');
      watchPro();
    } catch (e) {
      proSay('The purchase did not go through. Try again, or tap Restore purchase if you were charged.');
      watchPro();
    } finally { buyBusy(false); }
  }
  async function restorePro() {
    if (!NATIVE || !NATIVE.restorePro) { toast('Purchases are available in the iOS app.'); return; }
    proNote('');
    try {
      const r = await NATIVE.restorePro();
      const owned = r === true || !!(r && typeof r === 'object' && r.pro);
      if (owned) proUnlocked(); else proSay('No previous purchase was found for this Apple ID.');
    } catch (e) { proSay('Could not reach the App Store. Try again.'); }
  }

  let toastT = 0;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3600); }

  // ---- start tip: points at the MIC/SIM button each time the app opens on SIM, until the person starts the mic or taps anywhere ----
  function placeStartTip() {
    const tip = $('#startTip'); if (tip.hidden) return;
    const app = tip.offsetParent || document.body, a = app.getBoundingClientRect(), c = $('#srcChip').getBoundingClientRect();
    const w = tip.offsetWidth, left = Math.max(16, Math.min(a.width - w - 16, c.right - a.left - w + 6));
    tip.style.top = (c.bottom - a.top + 11) + 'px'; tip.style.left = left + 'px';
    $('#startTipArrow').style.left = (c.left + c.width / 2 - a.left - left - 6) + 'px';
  }
  function showStartTip() {
    if (A.src === 'mic' || Q.has('shot') || Q.has('notip')) return;   // every launch that starts on SIM
    $('#startTip').hidden = false; $('#srcChip').classList.add('tip-on'); placeStartTip();
  }
  function hideStartTip() {
    const tip = $('#startTip'); if (tip.hidden) return;
    tip.hidden = true; $('#srcChip').classList.remove('tip-on'); S.seenStartTip = true; save();
  }
  function setSource(src) {
    A.src = src; if (src === 'mic') hideStartTip();
    const chip = $('#srcChip'); chip.classList.toggle('mic', src === 'mic');
    $('#srcLabel').textContent = 'MIC';   // one button: gray and unlit when off, lit green when on
    chip.setAttribute('aria-pressed', String(src === 'mic'));
    chip.setAttribute('aria-label', src === 'mic' ? 'Microphone on. Tap to turn it off.' : 'Microphone off. Tap to turn it on.');
    $('#micToggle').textContent = src === 'mic' ? 'Turn off microphone' : 'Turn on microphone';
    $('#micToggle').classList.toggle('accent', src !== 'mic');
    updateInputInfo(); uiCal();
  }
  function updateInputInfo() {
    const mic = A.src === 'mic';
    $('#setSource').textContent = mic ? (A.deviceLabel || 'Microphone') : 'Simulated signal';
    $('#setRate').textContent = A.ctx ? (A.ctx.sampleRate / 1000).toFixed(1).replace(/\.0$/, '') + ' kHz' : '48 kHz (simulated)';
    const sr = A.ctx ? A.ctx.sampleRate : 48000;
    $('#setFFT').textContent = `8192-pt FFT · ${(8192 / sr * 1000).toFixed(0)} ms · Blackman`;
    $('#setCh').textContent = mic && A.trackSettings && A.trackSettings.channelCount ? String(A.trackSettings.channelCount) + (A.trackSettings.channelCount === 1 ? ' (mono)' : '') : mic ? '1 (mono)' : '1 (simulated)';
  }

  // ---- generator UI ----
  const sliderToHz = v => 20 * 1000 ** (v / 1000), hzToSlider = f => Math.round(1000 * Math.log(f / 20) / Math.log(1000));
  function setRangeFill(el) { const p = (el.value - el.min) / (el.max - el.min) * 100; el.style.setProperty('--p', p + '%'); }
  function uiGen() {
    $$('.gen-card').forEach(c => c.classList.toggle('show', c.dataset.for === S.genType));
    const fr = $('#genFreq'); fr.value = hzToSlider(S.genFreq); setRangeFill(fr);
    $('#genFreqTxt').textContent = fmtHzU(S.genFreq);
    $$('[data-preset]').forEach(b => b.classList.toggle('on', Math.abs(Number(b.dataset.preset) - S.genFreq) < 0.5));
    const lv = $('#genLevel'); lv.max = genMaxLevel(); lv.value = S.genLevel; setRangeFill(lv);
    $('#genLevelTxt').textContent = (S.genLevel < 0 ? '−' : '') + Math.abs(S.genLevel).toFixed(1) + ' dBFS';
    $('#genLevelKind').textContent = 'RMS';
    const p = $('#genPlay'); p.classList.toggle('on', A.genPlaying); $('#genPlayTxt').textContent = A.genPlaying ? 'Stop signal' : 'Start signal';
  }
  function setGenFreq(f) {
    S.genFreq = clamp(Math.round(f * 100) / 100, 20, 20000); save();
    if (A.genPlaying && S.genType === 'sine' && A.genNode) A.genNode.frequency.setTargetAtTime(S.genFreq, A.ctx.currentTime, 0.008);
    uiGen();
  }

  // ---- calibration ----
  function startCal() {
    if (A.src !== 'mic') { toast('Switch to the microphone first, then calibrate with your reference source.'); return; }
    CAL.on = true; CAL.t = 0; CAL.acc = 0; CAL.fine = new Float64Array(NF); $('#calProg').classList.add('on'); $('#calBtn').textContent = 'Measuring…';
  }
  function finishCal() {
    CAL.on = false; $('#calProg').classList.remove('on'); $('#calBtn').textContent = 'Calibrate to reference';
    const meanDb = pToDb(CAL.acc / CAL.t), chk = calCheck(meanDb, CAL.fine, S.calRef);
    if (!chk.ok) { toast(chk.msg); return; }
    const off = chk.off;
    S.calOffset = Math.round(off * 10) / 10; S.calDate = new Date().toISOString(); save(); resetAll(); uiCal();
    toast(`Calibrated: offset ${S.calOffset.toFixed(1)} dB (input read ${meanDb.toFixed(1)} dBFS at ${S.calRef} dB SPL).`);
  }
  // Accept a calibration only from a calibrator: loud enough, not overloaded, and a steady tone (most of the sound
  // within about 1/3 octave of one frequency, as a 1 kHz calibrator or 250 Hz pistonphone gives). Room noise fails.
  function calCheck(meanDb, fine, ref) {
    const keep = ' Calibration not changed.';
    if (!(meanDb >= CAL_MIN_DBFS)) return { ok: false, msg: `Too quiet for a calibrator (input ${meanDb < -200 ? 'silent' : meanDb.toFixed(1) + ' dBFS'}). Fit the calibrator to the mic and switch it on.` + keep };
    if (meanDb > CAL_MAX_DBFS) return { ok: false, msg: `Input overloaded (${meanDb.toFixed(1)} dBFS). Lower the input gain and try again.` + keep };
    let tot = 0, pk = 0; for (let i = 0; i < fine.length; i++) { tot += fine[i]; if (fine[i] > fine[pk]) pk = i; }
    let near = 0; for (let i = Math.max(0, pk - 4); i <= Math.min(fine.length - 1, pk + 4); i++) near += fine[i];
    const share = tot > 0 ? near / tot : 0;
    if (share < 0.8) return { ok: false, share, msg: `That is not a steady calibrator tone (${Math.round(share * 100)}% at one frequency). Use a ${ref} dB calibrator on the mic, in a quiet room.` + keep };
    return { ok: true, share, off: Math.round((ref - meanDb) * 10) / 10 };
  }
  function uiCal() {
    $('#calOffTxt').textContent = S.calOffset.toFixed(1) + ' dB';
    const st = $('#calStatus'), sc = $('#splCal');
    if (S.calDate) {
      const d = new Date(S.calDate);
      st.textContent = 'Calibrated ' + d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      sc.textContent = 'Calibrated'; sc.classList.add('ok');
    } else if (S.calOffset !== DEFAULTS.calOffset) { st.textContent = 'Manual offset'; sc.textContent = 'Manual offset'; sc.classList.remove('ok'); }
    else { st.textContent = 'Uncalibrated (default offset)'; sc.textContent = A.src === 'mic' ? 'Uncalibrated' : 'Simulated input'; sc.classList.remove('ok'); }
  }

  // ---- per-frame text readouts (throttled for legibility) ----
  const fmtBand = f => (f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz');
  // Ring-out tips: one slim line of chips under the graph (never over the bars), e.g. "250 Hz −6 dB".
  function renderGeq() {
    const on = S.res === 0; $('#geqPanel').hidden = !on; if (!on) return;
    $('#geqSetTxt').textContent = (S.geqSet === 31 ? '31' : '28') + '-band';
    const body = $('#geqBody'), key = G.list.map(s => s.band + ':' + s.cut).join('|');
    if (body._key === key) return; body._key = key;
    body.textContent = '';
    if (!G.list.length) { const p = document.createElement('p'); p.textContent = 'Raise the level slowly. Ringing bands show here.'; body.appendChild(p); return; }
    for (const s of G.list) {
      const chip = document.createElement('span'); chip.className = 'geq-chip';
      chip.setAttribute('aria-label', fmtBand(s.band) + ': pull the fader down about ' + s.cut + ' dB');
      const f = document.createElement('b'); f.textContent = fmtBand(s.band);
      const c = document.createElement('i'); c.textContent = '\u2212' + s.cut + ' dB';
      chip.append(f, c); body.appendChild(chip);
    }
  }
  // ---- Export for Smaart ----
  // Writes the RTA as it is on screen (each band's level in dB SPL with the current weighting, averaging and
  // calibration; the frozen trace when frozen) as a Smaart spectrum target curve (.crv). Rational Acoustics' format:
  // four header lines (Line, Color, Show, Band), a blank line, then one "frequency<TAB>dB" row per band.
  // Import it in Smaart v9 with Options > Target Curves > Import (Spectrum tab).
  const SMAART_BAND = { 0: 3, 1: 1, 3: 3, 6: 6, 12: 12 };   // GEQ view uses the 1/3-octave bands
  function smaartCurve() {
    const bands = curBands(), res = S.res === 0 ? 3 : S.res, rows = [];   // GEQ view: its 1/3-octave bands
    for (let b = 0; b < bands.length; b++) {
      const db = R.disp[b];
      if (!(db > -200)) continue;
      const f = res <= 3 ? bands[b].nominal : Math.round(bands[b].fc * 10) / 10;
      rows.push(f + '\t' + db.toFixed(1));
    }
    return { band: SMAART_BAND[S.res] || 3, rows };
  }
  function smaartFile() {
    const c = smaartCurve();
    return 'Line: 2\nColor: FF2AA9E0\nShow: 1\nBand: ' + c.band + '\n\n' + c.rows.join('\n') + '\n';
  }
  const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()); };
  async function exportSmaart() {
    const c = smaartCurve();
    if (c.rows.length < 2) { toast('Nothing to export yet. Let the RTA run for a moment first.'); return; }
    const name = 'PocketRTA-' + stamp() + '.crv', text = smaartFile();
    const C = window.Capacitor;
    try {
      if (C && C.isNativePlatform && C.isNativePlatform() && typeof C.nativePromise === 'function') {   // the iPhone share sheet
        await C.nativePromise('Share', 'share', { files: [{ name, data: btoa(unescape(encodeURIComponent(text))) }] });
        return;
      }
      const file = typeof File === 'function' ? new File([text], name, { type: 'text/plain' }) : null;
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Pocket RTA for Smaart' }); return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      toast('Saved ' + name + '. In Smaart: Options > Target Curves > Import.');
    } catch (e) { if (!e || e.name !== 'AbortError') toast('Could not export: ' + ((e && e.message) || 'unknown error')); }
  }
  let lastText = 0;
  const f1 = v => (v < -200 ? '--.-' : v.toFixed(1));
  function updateText(now) {
    // input meter
    const inDb = clamp(L.inPeak, -60, 0); $('#inFill').style.width = ((inDb + 60) / 60 * 100).toFixed(1) + '%';
    if (now - lastText < 110) return; lastText = now;
    if (screen === 'rta') {
      let tot = 0; for (let i = 0; i < NF; i++) tot += R.avg[i];
      $('#rtaOverall').textContent = f1(pToDb(tot * dbToP(S.calOffset)));
      $('#rtaOverallU').textContent = `dB(${S.weight})`;
      const bands = curBands(); let bi = 0; for (let b = 1; b < bands.length; b++) if (R.disp[b] > R.disp[bi]) bi = b;
      $('#rtaPeakF').textContent = fmtHzU(S.res <= 3 ? bands[bi].nominal : bands[bi].fc);
      $('#rtaPeakL').textContent = f1(R.disp[bi]) + ' dB';
      renderGeq();
      $('#rtaAvgK').textContent = S.avg === 'inf' ? 'Inf' : S.avg === 'fast' ? 'Fast' : 'Slow';
      $('#rtaAvgT').textContent = S.avg === 'inf' ? fmtDur(R.sumT) : S.avg === 'fast' ? 'τ 125 ms' : 'τ 1 s';
    } else if (screen === 'spl') {
      const k = S.splW + S.splT, lv = pToDb(L.tw[k]);
      $('#splValue').textContent = f1(lv);
      const T = S.splT === 'fast' ? 'F' : 'S';
      $('#splTag').textContent = 'L' + S.splW + T;
      $('#kLeq').textContent = 'L' + S.splW + 'eq'; $('#kMax').textContent = 'L' + S.splW + T + 'max'; $('#kMin').textContent = 'L' + S.splW + T + 'min';
      $('#sLeq').textContent = f1(L.T > 0 ? pToDb(L.E[S.splW] / L.T) : -300);
      $('#sMax').textContent = f1(L.max[k]); $('#sMin').textContent = L.min[k] > 299 ? '--.-' : f1(L.min[k]);
      $('#sDur').textContent = fmtDur(L.T, true);
    } else if (screen === 'spectro') {
      let bi = 0; for (let i = 1; i < NF; i++) if (R.spec[i] > R.spec[bi]) bi = i;
      // parabolic interpolation on dB for a finer frequency estimate
      let f = fC[bi];
      if (bi > 0 && bi < NF - 1) { const a = pToDb(R.spec[bi - 1]), b = pToDb(R.spec[bi]), c = pToDb(R.spec[bi + 1]), den = a - 2 * b + c; if (den < 0) f = fC[bi] * 2 ** (clamp(0.5 * (a - c) / den, -0.5, 0.5) / 24); }
      $('#spF').textContent = fmtHzU(f);
      $('#spL').textContent = f1(pToDb(R.spec[bi] * dbToP(S.calOffset))) + ' dB';
      $('#spSpan').textContent = S.specSpan + ' s';
      const top = S.rtaTop - 9; $('#spScale').textContent = `${top - S.specRange}–${top}`; $('#spScaleU').textContent = `dB(${S.weight})`;
    } else if (screen === 'gen') {
      if (A.genPlaying && A.ctx) {
        A.genAn.getFloatTimeDomainData(A.genTd); let e = 0; for (let i = 0; i < A.genTd.length; i++) e += A.genTd[i] * A.genTd[i];
        const db = pToDb(e / A.genTd.length);
        $('#outFill').style.width = clamp((db + 60) / 60 * 100, 0, 100).toFixed(1) + '%';
        $('#outTxt').textContent = 'Output ' + (db < -100 ? '−∞' : '−' + Math.abs(db).toFixed(1)) + ' dBFS RMS';
      } else { $('#outFill').style.width = '0%'; $('#outTxt').textContent = 'Output off'; }
    }
    if (screen === 'gen' && S.genType === 'sweep') {
      let f = 20;
      if (A.genPlaying && A.ctx) { const t = A.ctx.currentTime - A.sweepT0; if (t >= 0) f = 20 * 1000 ** ((t % S.sweepDur) / S.sweepDur); }
      $('#sweepNow').textContent = fmtHzU(f);
      $('#sweepPos').style.left = `calc(${(Math.log(f / 20) / Math.log(1000) * 100).toFixed(2)}% - 2px)`;
    }
    if (screen === 'spl') { const k = S.splW + S.splT, lv = pToDb(L.tw[k]); setMeter(lv, L.max[k]); }
  }
  function setMeter(lv, mx) {
    const pos = v => clamp((v - 30) / 100, 0, 1) * 100;
    $('#splFill').style.width = pos(lv).toFixed(2) + '%';
    $('#splPeak').style.left = `calc(${pos(mx).toFixed(2)}% - 1px)`;
  }
  function fmtDur(s, hours) { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; const p = n => String(n).padStart(2, '0'); return hours || h ? `${p(h)}:${p(m)}:${p(x)}` : `${p(m)}:${p(x)}`; }

  // ---------------- main loop ----------------
  let last = performance.now(), lastFrameWall = 0, loopId = 0, loopStarted = false;
  const CLOCK = { t: 0, wall: 0 };
  function watchClock() {
    if (!loopStarted || document.hidden || !A.ctx || A.ctx.state !== 'running') { CLOCK.wall = 0; return; }
    const t = A.ctx.currentTime, w = performance.now();
    if (!CLOCK.wall || t !== CLOCK.t) { CLOCK.t = t; CLOCK.wall = w; return; }
    if (w - CLOCK.wall > 1200) { CLOCK.wall = w; recoverFromBackground(true); }
  }
  function frame(now, id) {
    if (id !== loopId) return;
    lastFrameWall = performance.now();
    let dt = (now - last) / 1000; last = now;
    if (!(dt > 0)) dt = 1 / 60; if (dt > 0.2) dt = 0.2;
    try {
      process(dt);
      if (screen === 'rta') drawRTA(); else if (screen === 'spectro') drawSpec(); else if (screen === 'spl') drawSPLHist(); else if (screen === 'gen') drawGenSpec();
      updateText(now);
      watchClock();
    } catch (err) { console.error(err); }
    requestAnimationFrame(t => frame(t, id));
  }
  function startLoop() {
    loopStarted = true;
    const id = ++loopId;
    last = performance.now(); lastFrameWall = last;
    requestAnimationFrame(t => frame(t, id));
  }
  function kickFrames() {
    if (!loopStarted) return;
    if (performance.now() - lastFrameWall < 400) return;
    startLoop();
  }

  // ---------------- wiring ----------------
  function init() {
    const C0 = window.Capacitor, IN_APP = !!(NATIVE || (C0 && C0.isNativePlatform && C0.isNativePlatform()));   // the app fills the screen on iPhone and iPad
    const framed = !IN_APP && (Q.get('frame') === '1' || (Q.get('frame') !== '0' && window.innerWidth > 520 && window.innerHeight > 600));
    document.body.classList.toggle('framed', framed);
    if (Q.get('status') === '1') document.body.classList.add('status');
    if (Q.has('shot')) document.body.classList.add('shot');
    const fitDevice = () => { if (!document.body.classList.contains('framed')) return; const s = Math.min(1, (window.innerHeight - 70) / 868, (window.innerWidth - 24) / 414); $('#device').style.transform = `scale(${s})`; };
    fitDevice(); window.addEventListener('resize', fitDevice);

    $$('.seg, .seg-tiles').forEach(bindSeg); syncSegs();
    $$('.tabbar button').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));
    $('#srcChip').addEventListener('click', () => { hideStartTip(); (A.src === 'mic' ? disableMic() : enableMic()); });
    $('#startTipOk').addEventListener('click', hideStartTip);
    document.addEventListener('pointerdown', () => { if (!$('#startTip').hidden) hideStartTip(); }, true);
    window.addEventListener('resize', placeStartTip);
    $('#micToggle').addEventListener('click', () => (A.src === 'mic' ? disableMic() : enableMic()));
    $('#freezeBtn').addEventListener('click', () => { R.frozen = !R.frozen; $('#freezeBtn').classList.toggle('on', R.frozen); $('#freezeBtn span').textContent = R.frozen ? 'Frozen' : 'Freeze'; });
    $('#peakResetBtn').addEventListener('click', resetPeaks);
    $('#smaartBtn').addEventListener('click', exportSmaart);
    const lineBtn = $('#lineBtn'); lineBtn.setAttribute('aria-pressed', String(S.showLine));
    lineBtn.addEventListener('click', () => { S.showLine = !S.showLine; save(); lineBtn.setAttribute('aria-pressed', String(S.showLine)); });
    $('#splReset').addEventListener('click', resetSPL);
    $('#specPause').addEventListener('click', () => { R.specPaused = !R.specPaused; $('#specPause').classList.toggle('on', R.specPaused); $('#specPause span').textContent = R.specPaused ? 'Resume' : 'Pause'; });
    $('#specClear').addEventListener('click', clearSpec);
    const fr = $('#genFreq'); fr.addEventListener('input', () => setGenFreq(sliderToHz(Number(fr.value))));
    $$('[data-preset]').forEach(b => b.addEventListener('click', () => setGenFreq(Number(b.dataset.preset))));
    $$('[data-step]').forEach(b => b.addEventListener('click', () => {
      const n = Math.round(3 * Math.log2(S.genFreq / 1000)) + Number(b.dataset.step);
      const f = 1000 * 2 ** (n / 3); const nom = NOMINAL.find(v => Math.abs(Math.log(v / f)) < 0.03); setGenFreq(nom || f);
    }));
    const lv = $('#genLevel'); lv.addEventListener('input', () => { S.genLevel = Number(lv.value); save(); applyGenLevel(); uiGen(); });
    $('#genPlay').addEventListener('click', () => (A.genPlaying ? genStop() : genStart()));
    $$('[data-cal]').forEach(b => b.addEventListener('click', () => { S.calOffset = clamp(Math.round((S.calOffset + Number(b.dataset.cal)) * 10) / 10, S.calRef - CAL_MAX_DBFS, S.calRef - CAL_MIN_DBFS); S.calDate = null; save(); uiCal(); resetPeaks(); }));
    $('#calBtn').addEventListener('click', startCal);
    $('#calResetBtn').addEventListener('click', () => { S.calOffset = DEFAULTS.calOffset; S.calDate = null; save(); uiCal(); resetAll(); toast('Default offset restored (120.0 dB).'); });
    $('#devSelect').addEventListener('change', e => { S.deviceId = e.target.value; save(); if (A.src === 'mic') enableMic(); });
    bindCursor($('#rtaCanvas'), 'rta'); bindCursor($('#specCanvas'), 'spectro');
    window.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      const tabs = ['rta', 'spl', 'spectro', 'gen', 'settings'];
      if (e.key >= '1' && e.key <= '5') show(tabs[Number(e.key) - 1]);
      else if (e.key === 'f' || e.key === 'F') $('#freezeBtn').click();
      else if (e.key === 'r' || e.key === 'R') resetPeaks();
      else if (e.key === 'm' || e.key === 'M') $('#srcChip').click();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) onReturn(false); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkPro(); });
    window.addEventListener('pageshow', () => onReturn(false));
    window.addEventListener('focus', () => onReturn(false));
    document.addEventListener('resume', () => onReturn(true));          // Capacitor: scene entered foreground
    window.addEventListener('pocket-foreground', () => onReturn(true)); // native: scene became active, or an interruption ended
    setInterval(() => { if (loopStarted && performance.now() - lastFrameWall > 1000) kickFrames(); }, 1000);
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => {
      listDevices();
      if (!document.hidden && micNeedsReopen()) enableMic(true);
    });

    // screenshot / demo parameters
    for (const k of Object.keys(DEFAULTS)) if (Q.has(k) && k !== 'calDate' && k !== 'deviceId' && k !== 'pro' && k !== 'scaleV') { const v = Q.get(k); S[k] = typeof DEFAULTS[k] === 'number' ? Number(v) : typeof DEFAULTS[k] === 'boolean' ? v === '1' : v; }
    if (!isPro() && PRO_RES.includes(S.res)) S.res = 3;
    if (!isPro() && PRO_TABS.includes(screen)) screen = 'rta';
    syncSegs(); $('#lineBtn').setAttribute('aria-pressed', String(S.showLine));
    setSource('sim'); uiGen(); uiCal(); uiPro(); show(screen);
    $('#proSheetBuy').addEventListener('click', buyPro); $('#proBuyBtn').addEventListener('click', () => openPro(null));
    $('#proSheetRestore').addEventListener('click', restorePro); $('#proRestoreBtn').addEventListener('click', restorePro);
    $('#proSheetClose').addEventListener('click', closePro); $('#proSheet').addEventListener('click', e => { if (e.target.id === 'proSheet') closePro(); });
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#proSheet').hidden) closePro(); });
    if (NATIVE && NATIVE.isPro) NATIVE.isPro().then(setPro).catch(() => {});
    const warm = Number(Q.get('prewarm') || 0);
    if (Q.get('play') === '1' && isPro()) genStart();
    if (warm > 0) { for (let t = 0; t < warm; t += 1 / 60) process(1 / 60); if (Q.has('freeze')) $('#freezeBtn').click(); }
    if (Q.get('mic') === '1') enableMic();
    requestAnimationFrame(() => requestAnimationFrame(showStartTip));
    if (calResetFrom !== null) setTimeout(() => toast(`Calibration reset to default. The saved offset (${calResetFrom.toFixed(1)} dB) came from a reading that was not a calibrator. Recalibrate in Settings.`), 600);
    startLoop();
  }
  window.PocketRTA = { calCheck, smaartFile, S, A, R, L, G, BANDS, isPro, show, enableMic, genStart, genStop, resetAll, recoverFromBackground };
  init();
})();
