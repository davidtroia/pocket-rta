// Unit checks of the SPL meter's DSP (js/spl-worklet.js), run in Node without a browser:
// the A and C weighting filters against IEC 61672-1, and the time weighting, max and Leq on synthetic signals.
const { weightDb, weightingSections, cascadeDb, SplMeter } = require('../js/spl-worklet.js');
const { sine, concat } = require('./wav');

let pass = 0, fail = 0;
const chk = (name, got, want, tol) => { const ok = Number.isFinite(got) && Math.abs(got - want) <= tol; ok ? pass++ : fail++; if (!ok || process.env.VERBOSE) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${Number(got).toFixed(3)} (expected ${want.toFixed(3)} ±${tol})`); };
const db = p => 10 * Math.log10(p);

console.log('== weighting filters vs IEC 61672-1 (digital response minus the standard, dB) ==');
// Within 0.1 dB of the standard to 12.5 kHz; above that the 16 and 20 kHz points stay inside Class 1 (+3.5/-17, +4/-inf).
const FR = [10, 12.5, 16, 20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500];
for (const fs of [44100, 48000]) for (const t of ['A', 'C']) {
  const s = weightingSections(t, fs);
  let worst = 0; for (const f of FR) { const d = cascadeDb(s, f, fs) - weightDb(t, f); if (Math.abs(d) > Math.abs(worst)) worst = d; chk(`${t} @ ${fs} Hz, ${f} Hz`, d, 0, 0.1); }
  const hi = [16000, 20000].filter(f => f < fs / 2).map(f => (cascadeDb(s, f, fs) - weightDb(t, f)).toFixed(2) + ` at ${f / 1000}k`);
  chk(`${t} @ ${fs} Hz, 16 kHz (Class 1: +3.5/-17)`, cascadeDb(s, 16000, fs) - weightDb(t, 16000), 0, 1.5);
  console.log(`      ${t} at ${fs} Hz: worst ${worst.toFixed(3)} dB from 10 Hz to 12.5 kHz; ${hi.join(', ')}`);
}

console.log('\n== time weighting, max and Leq on synthetic input (48 kHz, 128-sample blocks as on the audio thread) ==');
function run(x, fs = 48000) {
  const m = new SplMeter(fs), out = { tw: null, max: new Float64Array(6).fill(0), E: new Float64Array(3), n: 0 };
  for (let i = 0; i + 128 <= x.length; i += 128) {
    const r = m.push(x.subarray(i, i + 128)); if (!r) continue;
    out.tw = r.slice(0, 6); for (let k = 0; k < 6; k++) out.max[k] = Math.max(out.max[k], r[6 + k]);
    for (let w = 0; w < 3; w++) out.E[w] += r[18 + w]; out.n += r[21];
  }
  return out;
}
// Steady tones at -26 dBFS RMS: the Fast level reads -26 dB plus the weighting. [Zf, Zs, Af, As, Cf, Cs]
for (const f of [1000, 63, 4000, 125]) {
  const o = run(sine(f, -26, 3));
  chk(`${f} Hz: LZF`, db(o.tw[0]), -26, 0.05); chk(`${f} Hz: LAF`, db(o.tw[2]), -26 + weightDb('A', f), 0.1); chk(`${f} Hz: LCF`, db(o.tw[4]), -26 + weightDb('C', f), 0.1);
  chk(`${f} Hz: LAS`, db(o.tw[3]), -26 + weightDb('A', f), 0.1);
}
// Leq is the energy mean: 1 s at -26 dBFS then 1 s at -46 dBFS -> 10log10((10^-2.6 + 10^-4.6) / 2).
{ const o = run(concat(sine(1000, -26, 1), sine(1000, -46, 1))); chk('LZeq of 1 s at -26 then 1 s at -46', db(o.E[0] / o.n), db((10 ** -2.6 + 10 ** -4.6) / 2), 0.05); }
// 100 ms burst at -30 dBFS over a -60 dBFS bed: Fast max = 10log10(1e-6 + (1e-3 - 1e-6)(1 - e^-0.8)) = -32.59 dBFS (87.41 dB at 120 dB offset).
{ const o = run(concat(sine(1000, -60, 2), sine(1000, -30, 0.1), sine(1000, -60, 2))), want = db(1e-6 + (1e-3 - 1e-6) * (1 - Math.exp(-0.8)));
  chk('LAFmax of 100 ms burst', db(o.max[2]), want, 0.05); chk('LZFmax of 100 ms burst', db(o.max[0]), want, 0.05); }

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
