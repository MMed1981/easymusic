/* Trascrizione delle note di una traccia di basso (monofonica), nel telefono.
   Traduzione fedele di server/transcribe.py (VERSION 8), senza i suggerimenti di Basic Pitch:
   1. altezza fotogramma per fotogramma con YIN (11025 Hz, passo 64 campioni ≈ 5,8 ms);
   2. attacchi dal flusso spettrale sulle frequenze gravi, più i cambi di altezza senza attacco;
   3. ogni nota = tratto tra due attacchi; correzione degli errori d'ottava.

   Messaggio in arrivo: {id, y: Float32Array mono a 11025 Hz}
   Messaggio in uscita: {id, result: {version, notes, engine}} oppure {id, error} */
"use strict";

const SR = 11025, HOP = 64, W_INT = 400, FMIN = 36.0, FMAX = 420.0;
const TAU_MAX = Math.trunc(SR / FMIN) + 2, TAU_MIN = Math.trunc(SR / FMAX);
const FRAME = W_INT + TAU_MAX, VERSION = 8;
const RISE_HI = 2.5, RISE_LO = 0.6, STR_LO = 0.45, STR_HI = 0.9;
const fr2 = s => Math.trunc(s * SR / HOP); // secondi → fotogrammi, come int(s * SR / HOP)

/* ---------------------------------------------------------------- utilità numeriche (come numpy) */
function percentile(arr, q) {
  const a = Float64Array.from(arr).sort();
  if (!a.length) return NaN;
  const pos = (a.length - 1) * q / 100, lo = Math.floor(pos), hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}
function median(arr) {
  const a = Float64Array.from(arr).sort(), n = a.length;
  if (!n) return NaN;
  return n % 2 ? a[(n - 1) / 2] : 0.5 * (a[n / 2 - 1] + a[n / 2]);
}
function roundEven(x) { // np.round / round() di Python: metà verso il pari
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
const r4 = x => Math.round(x * 1e4) / 1e4, r2 = x => Math.round(x * 100) / 100, r1 = x => Math.round(x * 10) / 10;
function hanning(n) { // np.hanning (simmetrica)
  const w = new Float64Array(n);
  if (n === 1) { w[0] = 1; return w; }
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
  return w;
}

/* FFT complessa radix-2 sul posto; `n` potenza di 2 */
const fftTables = {};
function fftTable(n) {
  if (fftTables[n]) return fftTables[n];
  const rev = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
  return (fftTables[n] = { rev, cos, sin });
}
function fft(re, im) {
  const n = re.length, { rev, cos, sin } = fftTable(n);
  for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= n; size <<= 1) {
    const h = size >> 1, step = n / size;
    for (let s = 0; s < n; s += size) for (let k = 0; k < h; k++) {
      const wr = cos[k * step], wi = sin[k * step], a = s + k, b = a + h;
      const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
    }
  }
}
/* |rfft(x, n)|: x già finestrata; se più lunga di n viene troncata (come numpy) */
function rfftMag(x, n) {
  const re = new Float64Array(n), im = new Float64Array(n), m = Math.min(n, x.length);
  for (let i = 0; i < m; i++) re[i] = x[i];
  fft(re, im);
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) out[k] = Math.hypot(re[k], im[k]);
  return out;
}

/* ---------------------------------------------------------------- YIN */
function yinTrack(x) {
  const pad = new Float64Array(W_INT / 2 + x.length + FRAME);
  pad.set(x, W_INT / 2);
  const n = 1 + Math.floor((pad.length - FRAME) / HOP);
  const f0 = new Float32Array(n), ap = new Float32Array(n).fill(1), ap2 = new Float32Array(n).fill(1), apd = new Float32Array(n).fill(1);
  const r = new Float64Array(TAU_MAX + 1), sq = new Float64Array(FRAME + 1);
  const d = new Float64Array(TAU_MAX + 1), L = TAU_MAX + 1 - TAU_MIN, c = new Float64Array(L);
  for (let f = 0; f < n; f++) {
    const o = f * HOP;
    // r(tau) = sum_{j < W_INT} x[j] x[j + tau]
    for (let tau = 0; tau <= TAU_MAX; tau++) {
      let s = 0;
      for (let j = 0, p = o, q = o + tau; j < W_INT; j++, p++, q++) s += pad[p] * pad[q];
      r[tau] = s;
    }
    sq[0] = 0;
    for (let j = 0; j < FRAME; j++) sq[j + 1] = sq[j] + pad[o + j] * pad[o + j];
    const e0 = sq[W_INT];
    for (let tau = 0; tau <= TAU_MAX; tau++) d[tau] = Math.max(e0 + sq[tau + W_INT] - sq[tau] - 2 * r[tau], 0);
    d[0] = 0;
    // differenza cumulata normalizzata, dal ritardo TAU_MIN in poi
    let cum = 0;
    for (let tau = 1; tau <= TAU_MAX; tau++) {
      cum += d[tau];
      if (tau >= TAU_MIN) c[tau - TAU_MIN] = d[tau] / Math.max(cum / tau, 1e-12);
    }
    let k = -1;
    for (let i = 0; i < L; i++) if (c[i] < 0.2) { k = i; break; }
    if (k >= 0) { while (k + 1 < L && c[k + 1] < c[k]) k++; }
    else { k = 0; for (let i = 1; i < L; i++) if (c[i] < c[k]) k = i; }
    const v = c[k];
    let off = 0;
    if (k > 0 && k < L - 1) {
      const a = c[k - 1], b = c[k], cc = c[k + 1], den = a - 2 * b + cc;
      off = den > 0 ? 0.5 * (a - cc) / den : 0;
    }
    const tau = TAU_MIN + k + off;
    f0[f] = tau > 0 ? SR / tau : 0;
    ap[f] = v;
    let h = tau / 2 - TAU_MIN;
    let lo = Math.trunc(h * 0.92), hi = Math.ceil(h * 1.08) + 1;
    if (lo >= 0 && hi > lo) { let mn = Infinity; for (let i = lo; i < Math.min(hi, L); i++) mn = Math.min(mn, c[i]); if (mn < Infinity) ap2[f] = mn; }
    h = tau * 2 - TAU_MIN;
    lo = Math.trunc(h * 0.96); hi = Math.min(L, Math.ceil(h * 1.04) + 1);
    if (hi > lo) { let mn = Infinity; for (let i = Math.max(0, lo); i < hi; i++) mn = Math.min(mn, c[i]); apd[f] = mn; }
  }
  return { f0, ap, ap2, apd };
}

/* ---------------------------------------------------------------- attacchi */
function onsetStrength(x) {
  const N = 512, pad = new Float64Array(N / 2 + x.length + N);
  pad.set(x, N / 2);
  const n = 1 + Math.floor((pad.length - N) / HOP), win = hanning(N);
  const k0 = Math.ceil(30 * N / SR), k1 = Math.floor(1500 * N / SR), B = k1 - k0 + 1;
  const mags = new Float64Array(n * B), rowMax = new Float64Array(n);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < n; f++) {
    const o = f * HOP;
    for (let i = 0; i < N; i++) { re[i] = pad[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let mx = 0;
    for (let b = 0; b < B; b++) { const m = Math.hypot(re[k0 + b], im[k0 + b]); mags[f * B + b] = m; if (m > mx) mx = m; }
    rowMax[f] = mx;
  }
  const ref = percentile(rowMax, 99) + 1e-9;
  const S = new Float64Array(n * B);
  for (let i = 0; i < S.length; i++) S[i] = Math.log1p(100 * mags[i] / ref);
  const out = new Float64Array(n), lag = 2;
  for (let f = 0; f < n; f++) {
    const p = Math.max(0, f - lag) * B; // prev: S[f-2], i primi due = S[0]
    let s = 0;
    for (let b = 0; b < B; b++) {
      const pm = Math.max(S[p + b], S[p + (b - 1 + B) % B], S[p + (b + 1) % B]); // np.roll: circolare
      s += Math.max(S[f * B + b] - pm, 0);
    }
    out[f] = s;
  }
  return out;
}

function pickPeaks(o, minGap) {
  const n = o.length, w = fr2(0.03), wm = fr2(0.12);
  const c = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) c[i + 1] = c[i] + o[i];
  const delta = 0.15 * percentile(o, 99), pk = [];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - wm), hi = Math.min(n, i + wm + 1), mean = (c[hi] - c[lo]) / (hi - lo);
    let mx = 0; // finestra ±w con zeri fuori dai bordi
    for (let j = i - w; j <= i + w; j++) if (j >= 0 && j < n && o[j] > mx) mx = o[j];
    if (o[i] >= mx && o[i] > mean + delta) {
      if (pk.length && i - pk[pk.length - 1] < minGap) continue;
      pk.push(i);
    }
  }
  return pk;
}

/* ---------------------------------------------------------------- armoniche */
function peakIn(X, n, f, h) {
  let mx = -1;
  const lo = h * f * 0.97, hi = h * f * 1.03;
  for (let k = Math.max(0, Math.floor(lo * n / SR)); k < X.length; k++) {
    const fq = k * SR / n;
    if (fq >= hi) break;
    if (fq > lo && X[k] > mx) mx = X[k];
  }
  return mx;
}
function oddEvenDb(y, a, b, f) {
  const seg = y.subarray(a, Math.min(b, y.length));
  if (seg.length < 256) return 0;
  const n = 1 << (Math.ceil(Math.log2(Math.max(seg.length, 4096))) + 1);
  const w = hanning(seg.length), xw = new Float64Array(seg.length);
  for (let i = 0; i < seg.length; i++) xw[i] = seg[i] * w[i];
  const X = rfftMag(xw, n);
  const pk = h => { const m = peakIn(X, n, f, h); return m < 0 ? 0 : m * m; };
  const odd = pk(1) + pk(3) + pk(5) + pk(7), even = pk(2) + pk(4) + pk(6) + pk(8);
  return 10 * Math.log10((odd + 1e-12) / (even + 1e-12));
}
function subOddDb(y, nt) {
  const a = Math.trunc((nt.t + 0.015) * SR), b = Math.trunc((nt.t + nt.d) * SR);
  const seg = y.subarray(Math.max(0, a), Math.min(Math.max(0, b), y.length));
  if (seg.length < 256) return -60;
  const N = 1 << 14, w = hanning(seg.length), xw = new Float64Array(seg.length);
  for (let i = 0; i < seg.length; i++) xw[i] = seg[i] * w[i];
  const X = rfftMag(xw, N);
  for (let k = 0; k < X.length; k++) X[k] *= X[k];
  const f = 440 * 2 ** ((nt.midi - 69) / 12);
  const pk = h => { const m = peakIn(X, N, f, h); return m < 0 ? 0 : m; };
  return 10 * Math.log10((pk(1.5) + pk(2.5) + 1e-12) / (pk(1) + pk(2) + 1e-12));
}

function fixOctaves(y, notes, lowest = 28) {
  const clean = () => notes.forEach(n => { delete n._ap; delete n._apd; delete n._A; delete n._S; delete n._down; });
  if (notes.length < 2) { clean(); return; }
  for (const n of notes) {
    n._down = n.midi - 12 >= lowest;
    n._A = n._down && n._apd < 0.5 * n._ap && n._ap - n._apd > 0.02;
  }
  const cand = notes.filter(n => n._down && n.midi >= 40);
  const noLows = cand.length >= 12 && cand.filter(n => n._A).length / cand.length > 0.06;
  for (const n of notes) n._S = noLows && n._down && !n._A ? subOddDb(y, n) : -99;
  const acost = (n, o) => {
    if (o === 0) return n._A ? 0.6 : 0;
    if (!n._down) return 99;
    if (n._A) return 0;
    if (!noLows) return 99;
    return n._S > -14 ? 0.25 : n._S < -30 ? 2.0 : 0.35;
  };
  const tcost = (p, q, mp, mq) => {
    if (q.t - (p.t + p.d) > 0.6) return 0;
    const j = Math.abs(mq - mp);
    return j <= 7 ? 0 : j <= 10 ? 0.4 : j === 11 ? 0.6 : j === 12 ? 0.8 : 1.2 + 0.1 * (j - 12);
  };
  const opts = [0, -12];
  const D = [opts.map(o => acost(notes[0], o))], back = [];
  for (let i = 1; i < notes.length; i++) {
    const p = notes[i - 1], q = notes[i], row = [], bk = [];
    for (const o of opts) {
      const c = [0, 1].map(k => D[D.length - 1][k] + tcost(p, q, p.midi + opts[k], q.midi + o));
      const k = c[1] < c[0] ? 1 : 0;
      row.push(c[k] + acost(q, o)); bk.push(k);
    }
    D.push(row); back.push(bk);
  }
  let k = D[D.length - 1][1] < D[D.length - 1][0] ? 1 : 0;
  for (let i = notes.length - 1; i >= 0; i--) {
    notes[i].midi += opts[k];
    if (i) k = back[i - 1][k];
  }
  clean();
}

/* ---------------------------------------------------------------- trascrizione */
function transcribe(y, progress) {
  const { f0, ap, ap2, apd } = yinTrack(y);
  progress && progress(0.7);
  const n = f0.length;
  // volume per fotogramma (finestra W_INT, stessa imbottitura di YIN)
  const pad = new Float64Array(W_INT / 2 + y.length + FRAME);
  pad.set(y, W_INT / 2);
  const cs = new Float64Array(pad.length + 1);
  for (let i = 0; i < pad.length; i++) cs[i + 1] = cs[i] + pad[i] * pad[i];
  const db = new Float64Array(n);
  for (let i = 0; i < n; i++) db[i] = 20 * Math.log10(Math.sqrt(Math.max(0, cs[i * HOP + W_INT] - cs[i * HOP]) / W_INT) + 1e-9);
  const ref = percentile(db, 95), floor = ref - 32;
  const midi = new Float64Array(n), voiced = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    midi[i] = f0[i] > 0 ? 69 + 12 * Math.log2(Math.max(f0[i], 1e-6) / 440) : NaN;
    voiced[i] = ap[i] < 0.3 && db[i] > floor && f0[i] >= FMIN && f0[i] <= FMAX ? 1 : 0;
  }
  const tAt = i => i * HOP / SR;

  const oAll = onsetStrength(y), o = new Float64Array(n);
  o.set(oAll.subarray(0, n));
  progress && progress(0.85);
  let ons = [];
  const g = fr2(0.02), o99 = percentile(o, 99) + 1e-12;
  for (const k of pickPeaks(o, fr2(0.055))) {
    let before = Infinity, after = -Infinity;
    for (let i = Math.max(0, k - 3 * g); i <= k; i++) before = Math.min(before, db[i]);
    for (let i = k; i <= Math.min(n - 1, k + 2 * g); i++) after = Math.max(after, db[i]);
    const rise = after - before, strength = o[k] / o99;
    if (after > floor && (rise > RISE_HI || (rise > RISE_LO && strength > STR_LO) || strength > STR_HI)) ons.push(k);
  }

  // cambi di altezza senza nuovo attacco (legato/slide)
  const st = fr2(0.045), near = fr2(0.06), known = ons.slice(), extra = [];
  let cur = null, runStart = 0, runVal = -1;
  for (let i = 0; i < n; i++) {
    const rm = voiced[i] ? roundEven(Number.isNaN(midi[i]) ? 0 : midi[i]) : -1;
    if (rm !== runVal) { runVal = rm; runStart = i; }
    if (runVal >= 0 && i - runStart + 1 === st) {
      let dist = Infinity;
      for (const q of known) dist = Math.min(dist, Math.abs(q - runStart));
      if (cur !== null && runVal !== cur && dist >= near) extra.push(runStart);
      cur = runVal;
    }
  }
  ons = [...new Set([...ons, ...extra])].sort((a, b) => a - b);

  let notes = [];
  const skip = fr2(0.012), att = fr2(0.08), unvMax = fr2(0.035), minLen = fr2(0.04);
  for (let j = 0; j < ons.length; j++) {
    const a = ons[j], b = j + 1 < ons.length ? ons[j + 1] : n;
    let peak = -Infinity;
    for (let i = a; i <= Math.min(b, a + att, n - 1); i++) peak = Math.max(peak, db[i]);
    if (peak < floor + 6) continue;
    let end = b, unv = 0;
    for (let i = a + skip; i < b; i++) {
      if (db[i] < peak - 18) { end = i; break; }
      unv = voiced[i] ? 0 : unv + 1;
      if (unv > unvMax) { end = i - unv + 1; break; }
    }
    if (end - a < minLen) continue;
    const m = [], apv = [], apdv = [];
    let vs = 0;
    for (let i = a + skip; i < end; i++) if (voiced[i]) { vs++; m.push(midi[i]); apv.push(ap[i]); apdv.push(apd[i]); }
    if (vs < Math.max(4, 0.5 * (end - a - skip))) continue;
    const cnt = new Map();
    for (const v of m) { const r = roundEven(v); cnt.set(r, (cnt.get(r) || 0) + 1); }
    let best = null, bc = -1;
    for (const [v, c] of [...cnt.entries()].sort((p, q) => p[0] - q[0])) if (c > bc) { bc = c; best = v; }
    const okm = m.filter(v => Math.abs(v - best) < 0.6);
    let pitch = median(okm);
    if (median(ap2.subarray(a + skip, end)) < 0.3 &&
        oddEvenDb(y, (a + skip) * HOP, end * HOP, 440 * 2 ** ((pitch - 69) / 12)) < -3) pitch += 12;
    const pr = roundEven(pitch);
    notes.push({ t: r4(tAt(a)), d: r4((end - a) * HOP / SR), midi: pr, cents: roundEven(100 * (pitch - pr)),
                 conf: r2(okm.length / Math.max(1, end - a - skip)), db: r1(peak - ref), peak,
                 _ap: median(apv), _apd: median(apdv) });
  }
  fixOctaves(y, notes);
  const pk = notes.map(x => x.peak), tt = notes.map(x => x.t);
  for (const x of notes) {
    const nb = pk.filter((_, i) => Math.abs(tt[i] - x.t) < 4);
    x.rel = r1(x.peak - percentile(nb, 90));
  }
  notes.forEach(x => { delete x.peak; });
  const out = [];
  for (const nt of notes) {
    const p = out[out.length - 1];
    if (p && nt.midi === p.midi && nt.t - (p.t + p.d) < 0.01 && nt.t - p.t < 0.07) { p.d = r4(nt.t + nt.d - p.t); continue; }
    out.push(nt);
  }
  return { version: VERSION, notes: out, engine: "yin" };
}

self.onmessage = e => {
  const { id, y } = e.data;
  try {
    const result = transcribe(y, p => self.postMessage({ id, progress: p }));
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: (err && err.message) || String(err) });
  }
};
