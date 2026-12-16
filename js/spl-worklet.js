/* Pocket RTA SPL meter, on the audio thread.
   Every input sample is weighted (A, C: IEC 61672-1 filters as a cascade of biquads; Z: unweighted), squared, and run
   through Fast (125 ms) and Slow (1 s) exponential time weighting. The levels, their max and min since the last report,
   the energy for Leq and the input peak go to the main thread about every 20 ms, so the reading does not depend on how
   often the screen draws. Levels are mean-square relative to full scale: 1 = 0 dBFS RMS; the calibration offset is
   applied on the main thread.
   This file also loads in Node (module.exports) so the filter design can be tested without a browser. */
'use strict';

// IEC 61672-1 pole frequencies (Hz) of the A and C weightings.
const F1 = 20.598997, F2 = 107.65265, F3 = 737.86223, F4 = 12194.217;

// Analog reference response in dB, as the standard defines it (A1000 = -2.000 dB, C1000 = -0.062 dB).
function weightDb(type, f) {
  if (type === 'Z') return 0;
  const f2 = f * f, a = F1 * F1, b = F2 * F2, c = F3 * F3, d = F4 * F4;
  if (type === 'A') return 20 * Math.log10((d * f2 * f2) / ((f2 + a) * Math.sqrt((f2 + b) * (f2 + c)) * (f2 + d))) + 2.0;
  return 20 * Math.log10((d * f2) / ((f2 + a) * (f2 + d))) + 0.062;
}

// Bilinear transform of an analog biquad (b0 s^2 + b1 s + b2) / (a0 s^2 + a1 s + a2) -> [b0, b1, b2, a1, a2], a0 = 1.
function bilinear(b, a, fs) {
  const K = 2 * fs, K2 = K * K;
  const d = a[0] * K2 + a[1] * K + a[2];
  return [(b[0] * K2 + b[1] * K + b[2]) / d, (2 * b[2] - 2 * b[0] * K2) / d, (b[0] * K2 - b[1] * K + b[2]) / d,
    (2 * a[2] - 2 * a[0] * K2) / d, (a[0] * K2 - a[1] * K + a[2]) / d];
}

// The 12.2 kHz double pole as a magnitude-matched biquad (M. Vicanek, "Matched Second Order Digital Filters", 2016):
// poles by impulse invariance, zeros chosen so the magnitude matches the analog section at DC and at the pole frequency.
// The bilinear transform would put a zero at Nyquist and pull 10 kHz down 1.2 dB and 16 kHz down 6 dB at 48 kHz.
function matchedLowpass(f0, fs) {
  const w0 = 2 * Math.PI * f0 / fs, a1 = -2 * Math.exp(-w0), a2 = Math.exp(-2 * w0);   // critically damped, Q = 0.5
  const A0 = (1 + a1 + a2) ** 2, A1 = (1 - a1 + a2) ** 2, A2 = -4 * a2;
  const p1 = Math.sin(w0 / 2) ** 2, p0 = 1 - p1, p2 = 4 * p0 * p1;
  const R1 = (A0 * p0 + A1 * p1 + A2 * p2) * 0.25;                                     // |H(f0)|^2 = Q^2
  const B1 = (R1 - A0 * p0) / p1, b0 = 0.5 * (Math.sqrt(A0) + Math.sqrt(B1));
  return [b0, Math.sqrt(A0) - b0, 0, a1, a2];
}

// Magnitude in dB of a biquad cascade at f.
function cascadeDb(secs, f, fs) {
  const t = 2 * Math.PI * f / fs, c1 = Math.cos(t), s1 = Math.sin(t), c2 = Math.cos(2 * t), s2 = Math.sin(2 * t);
  let m2 = 1;
  for (const [b0, b1, b2, a1, a2] of secs) {
    const nr = b0 + b1 * c1 + b2 * c2, ni = b1 * s1 + b2 * s2, dr = 1 + a1 * c1 + a2 * c2, di = a1 * s1 + a2 * s2;
    m2 *= (nr * nr + ni * ni) / (dr * dr + di * di);
  }
  return 10 * Math.log10(m2);
}

// Second-order sections of the A or C weighting at sample rate fs, with the gain folded into the first section so the
// cascade matches the standard exactly at 1 kHz. Z gets a DC blocker only (first order at 2 Hz: -0.17 dB at 10 Hz).
function weightingSections(type, fs) {
  const w = f => 2 * Math.PI * f;
  if (type === 'Z') { const p = Math.exp(-w(2) / fs), g = (1 + p) / 2; return [[g, -g, 0, -p, 0]]; }
  const secs = [bilinear([1, 0, 0], [1, 2 * w(F1), w(F1) ** 2], fs)];                    // s^2 / (s + w1)^2
  if (type === 'A') secs.push(bilinear([1, 0, 0], [1, w(F2) + w(F3), w(F2) * w(F3)], fs)); // s^2 / ((s + w2)(s + w3))
  secs.push(matchedLowpass(F4, fs));                                                      // w4^2 / (s + w4)^2
  const g = 10 ** ((weightDb(type, 1000) - cascadeDb(secs, 1000, fs)) / 20);
  secs[0] = [secs[0][0] * g, secs[0][1] * g, secs[0][2] * g, secs[0][3], secs[0][4]];
  return secs;
}

const WEIGHTS = ['Z', 'A', 'C'];
const TAUS = [0.125, 1.0];   // Fast, Slow

// The meter itself, independent of the Web Audio API: feed it blocks, read reports.
class SplMeter {
  constructor(fs, reportEvery) {
    this.fs = fs; this.every = reportEvery || Math.round(fs * 0.02);
    this.secs = WEIGHTS.map(t => weightingSections(t, fs).map(c => Float64Array.from(c)));
    this.st = this.secs.map(s => s.map(() => new Float64Array(2)));   // transposed direct form II state per section
    this.alpha = TAUS.map(tau => 1 - Math.exp(-1 / (tau * fs)));
    this.tw = new Float64Array(6); this.init = false;            // [Zf, Zs, Af, As, Cf, Cs]
    this.clear();
  }
  clear() { this.mx = new Float64Array(6); this.mn = new Float64Array(6).fill(Infinity); this.e = new Float64Array(3); this.n = 0; this.pk = 0; }
  // Returns a report (Float64Array) when one is due after this block, else null.
  push(x) {
    const N = x.length, tw = this.tw, mx = this.mx, mn = this.mn, e = this.e, aF = this.alpha[0], aS = this.alpha[1];
    let pk = this.pk;
    for (let w = 0; w < 3; w++) {
      const secs = this.secs[w], st = this.st[w], ns = secs.length;
      let tf = tw[2 * w], ts = tw[2 * w + 1], mf = mx[2 * w], ms = mx[2 * w + 1], nf = mn[2 * w], nl = mn[2 * w + 1], en = 0;
      if (!this.init) { // start the time weighting at this block's level rather than rising from silence
        let s = 0; for (let i = 0; i < N; i++) { let y = x[i]; for (let k = 0; k < ns; k++) { const c = secs[k], z = st[k], o = c[0] * y + z[0]; z[0] = c[1] * y - c[3] * o + z[1]; z[1] = c[2] * y - c[4] * o; y = o; } s += y * y; }
        for (const z of st) z.fill(0);
        tf = ts = s / N;
      }
      for (let i = 0; i < N; i++) {
        let y = x[i];
        for (let k = 0; k < ns; k++) { const c = secs[k], z = st[k], o = c[0] * y + z[0]; z[0] = c[1] * y - c[3] * o + z[1]; z[1] = c[2] * y - c[4] * o; y = o; }
        const p = y * y; en += p;
        tf += (p - tf) * aF; ts += (p - ts) * aS;
        if (tf > mf) mf = tf; if (tf < nf) nf = tf; if (ts > ms) ms = ts; if (ts < nl) nl = ts;
      }
      tw[2 * w] = tf; tw[2 * w + 1] = ts; mx[2 * w] = mf; mx[2 * w + 1] = ms; mn[2 * w] = nf; mn[2 * w + 1] = nl; e[w] += en;
    }
    this.init = true;
    for (let i = 0; i < N; i++) { const v = x[i] < 0 ? -x[i] : x[i]; if (v > pk) pk = v; }
    this.pk = pk; this.n += N;
    if (this.n < this.every) return null;
    // [tw x6, max x6, min x6, energy x3 (sum of squares), samples, input peak]
    const r = new Float64Array(23); r.set(tw, 0); r.set(mx, 6); r.set(mn, 12); r.set(e, 18); r[21] = this.n; r[22] = pk;
    this.clear(); return r;
  }
}

if (typeof AudioWorkletProcessor === 'function' && typeof registerProcessor === 'function') {
  registerProcessor('spl-meter', class extends AudioWorkletProcessor {
    constructor() { super(); this.m = new SplMeter(sampleRate); }
    process(inputs) {
      const ch = inputs[0] && inputs[0][0];
      if (ch) { const r = this.m.push(ch); if (r) this.port.postMessage(r, [r.buffer]); }
      return true;
    }
  });
}
if (typeof module === 'object' && module.exports) module.exports = { weightDb, weightingSections, cascadeDb, SplMeter, F1, F2, F3, F4 };
