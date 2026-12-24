/* Separazione delle tracce nel telefono (Web Worker, modulo).

   Modello: htdemucs_6s (Demucs v4, 6 tracce) esportato in ONNX con STFT/iSTFT dentro il grafo:
   ingresso mix [1, 2, 343980] (7,8 s stereo a 44,1 kHz), uscita [1, 6, 2, 343980] nell'ordine
   drums, bass, other, vocals, guitar, piano.

   Fa quello che faceva il server (server/app.py → demucs.apply.apply_model, split=True,
   overlap=0.25): normalizzazione globale (media/deviazione del mono), blocchi da 7,8 s ogni 5,85 s,
   pesi triangolari, l'ultimo blocco corto completato con l'audio che lo precede; poi lo stesso
   guadagno per tutte le tracce, limitatore morbido e WAV 16 bit.

   Messaggi in arrivo:  {cmd: "prepare", model}   scarica e carica il modello
                        {cmd: "separate", model, chans: [L, R], sr: 44100}
                        model = {url, name, size}: indirizzo, nome del file salvato, byte attesi
   Messaggi in uscita:  {type: "progress", phase, ...}  {type: "done", ...}  {type: "error", message} */
import * as ort from "./vendor/ort/ort.webgpu.min.mjs";

const SR = 44100, SEG = 343980, STRIDE = Math.floor(0.75 * SEG);
const SOURCES = ["drums", "bass", "other", "vocals", "guitar", "piano"];

// il motore WASM/WebGPU (29 MB) arriva da jsDelivr, versione fissa; sw.js lo conserva per l'offline
ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
ort.env.logLevel = "error";

const post = (m, transfer) => self.postMessage(m, transfer || []);
let session = null, backend = null;

/* ---------------------------------------------------------------- modello */
/* Il modello resta nel file system privato del browser (OPFS): scritto a pezzi mentre si scarica
   (niente 285 MB in memoria) e confermato solo a download completo (createWritable scrive su un
   file temporaneo fino a close()). Senza OPFS si scarica ogni volta e resta solo in memoria. */
async function modelBytes(url, name, size) {
  let dir = null;
  try { dir = await navigator.storage.getDirectory(); } catch (e) {}
  if (dir) {
    try {
      const f = await (await dir.getFileHandle(name)).getFile();
      if (f.size === size) return new Uint8Array(await f.arrayBuffer());
    } catch (e) { /* non ancora scaricato */ }
  }
  const r = await fetch(url, { mode: "cors" });
  if (!r.ok) throw new Error("download del modello non riuscito (errore " + r.status + ")");
  const total = +r.headers.get("content-length") || size;
  let out = null, parts = null;
  try { if (dir) out = await (await dir.getFileHandle(name, { create: true })).createWritable(); } catch (e) { out = null; }
  if (!out) parts = [];
  const reader = r.body.getReader();
  let loaded = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (out) await out.write(value); else parts.push(value);
    loaded += value.length;
    const now = Date.now();
    if (now - last > 250) { last = now; post({ type: "progress", phase: "download", loaded, total }); }
  }
  if (loaded !== total) { if (out) await out.abort().catch(() => {}); throw new Error("download del modello interrotto: riprova"); }
  if (out) {
    await out.close();
    const f = await (await dir.getFileHandle(name)).getFile();
    return new Uint8Array(await f.arrayBuffer());
  }
  const bytes = new Uint8Array(loaded);
  let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  return bytes;
}

async function webgpuUsable() {
  try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) { return false; }
}

async function createSession(bytes, ep) {
  return ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: "all" });
}

async function ensureSession(model, forceWasm) {
  if (session && !(forceWasm && backend !== "wasm")) return;
  post({ type: "progress", phase: "load" });
  const bytes = await modelBytes(model.url, model.name, model.size);
  post({ type: "progress", phase: "load" });
  if (session) { try { await session.release(); } catch (e) {} session = null; }
  if (!forceWasm && await webgpuUsable()) {
    try { session = await createSession(bytes, "webgpu"); backend = "webgpu"; return; }
    catch (e) { console.warn("WebGPU non utilizzabile, passo a WASM:", e); }
  }
  session = await createSession(bytes, "wasm"); backend = "wasm";
}

async function runChunk(input) {
  const feeds = { [session.inputNames[0]]: new ort.Tensor("float32", input, [1, 2, SEG]) };
  const out = await session.run(feeds);
  const t = out[session.outputNames[0]];
  const data = t.data instanceof Float32Array ? t.data : await t.getData();
  return data; // [6][2][SEG]
}

/* ---------------------------------------------------------------- utilità */
function percentileAbs(chans, q) {
  // percentile di |x| con un istogramma fine (precisione ~1e-5 del picco)
  let max = 0;
  for (const c of chans) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > max) max = v; }
  if (max <= 0) return 0;
  const B = 100000, h = new Uint32Array(B + 1), k = B / max;
  let n = 0;
  for (const c of chans) { for (let i = 0; i < c.length; i++) h[Math.floor(Math.abs(c[i]) * k)]++; n += c.length; }
  const target = q / 100 * n;
  let acc = 0;
  for (let b = 0; b <= B; b++) { acc += h[b]; if (acc >= target) return (b + 1) / k; }
  return max;
}
function softLimit(v, knee = 0.8) {
  const a = Math.abs(v);
  if (a <= knee) return v;
  return Math.sign(v) * (knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee)));
}
function wavHeader(n, nch, sr) {
  const b = new ArrayBuffer(44), v = new DataView(b), bytes = n * nch * 2;
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + bytes, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nch, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nch * 2, true); v.setUint16(32, nch * 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, bytes, true);
  return b;
}

/* ---------------------------------------------------------------- separazione */
async function separate({ model, chans }) {
  const t0 = performance.now();
  const L = chans[0], R = chans[1] || chans[0], N = L.length;
  await ensureSession(model, false);

  // normalizzazione globale (come run_model sul server: media e deviazione standard del mono)
  let s = 0;
  for (let i = 0; i < N; i++) s += 0.5 * (L[i] + R[i]);
  const mu = s / N;
  let ss = 0;
  for (let i = 0; i < N; i++) { const d = 0.5 * (L[i] + R[i]) - mu; ss += d * d; }
  const sd = Math.sqrt(ss / Math.max(1, N - 1)) + 1e-8;

  // stesso guadagno per tutte le tracce: porta i picchi del mix (99,99%) a -1 dBFS, max +40 dB, mai attenuare
  let inPeak = 0;
  for (let i = 0; i < N; i++) { const v = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (v > inPeak) inPeak = v; }
  const ref = percentileAbs([L, R], 99.99);
  const gain = ref > 0 ? Math.max(1, Math.min(100, 0.89 / ref)) : 1;

  // pesi triangolari di demucs.apply (transition_power = 1)
  const half = Math.floor(SEG / 2), weight = new Float32Array(SEG);
  for (let i = 0; i < half; i++) weight[i] = i + 1;
  for (let i = half; i < SEG; i++) weight[i] = SEG - i;
  let wmax = 0; for (let i = 0; i < SEG; i++) if (weight[i] > wmax) wmax = weight[i];
  for (let i = 0; i < SEG; i++) weight[i] /= wmax;

  const offsets = []; for (let o = 0; o < N; o += STRIDE) offsets.push(o);
  const acc = SOURCES.map(() => [new Float32Array(SEG), new Float32Array(SEG)]);
  const wsum = new Float32Array(SEG);
  const parts = SOURCES.map(() => []), sumSq = new Float64Array(SOURCES.length);
  const input = new Float32Array(2 * SEG);
  let emitted = 0;

  const emit = count => { // scrive `count` campioni finiti (dall'inizio degli accumulatori)
    for (let k = 0; k < SOURCES.length; k++) {
      const pcm = new Int16Array(count * 2), a0 = acc[k][0], a1 = acc[k][1];
      let q = 0;
      let sq = 0;
      const conv = v => {
        v = softLimit(v * gain);
        v = v > 1 ? 1 : v < -1 ? -1 : v;
        sq += v * v;
        return v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
      };
      for (let i = 0; i < count; i++) {
        const w = wsum[i] || 1;
        pcm[q++] = conv((a0[i] / w) * sd + mu);
        pcm[q++] = conv((a1[i] / w) * sd + mu);
      }
      sumSq[k] += sq;
      parts[k].push(new Blob([pcm]));
    }
    emitted += count;
  };

  for (let ci = 0; ci < offsets.length; ci++) {
    const off = offsets[ci], len = Math.min(SEG, N - off);
    // blocco (eventualmente corto) completato ai lati con l'audio vero, zeri oltre i bordi (TensorChunk.padded)
    const start = off - Math.floor((SEG - len) / 2);
    for (let i = 0; i < SEG; i++) {
      const p = start + i, inside = p >= 0 && p < N;
      input[i] = inside ? (L[p] - mu) / sd : 0;
      input[SEG + i] = inside ? (R[p] - mu) / sd : 0;
    }
    let out;
    try { out = await runChunk(input); }
    catch (e) {
      if (backend !== "webgpu") throw e;
      console.warn("Errore su WebGPU, riprovo con WASM:", e);
      await ensureSession(model, true);
      out = await runChunk(input);
    }
    const trim = Math.floor((SEG - len) / 2); // center_trim
    for (let k = 0; k < SOURCES.length; k++) for (let c = 0; c < 2; c++) {
      const src = (k * 2 + c) * SEG + trim, a = acc[k][c];
      for (let i = 0; i < len; i++) a[i] += weight[i] * out[src + i];
    }
    for (let i = 0; i < len; i++) wsum[i] += weight[i];

    const last = ci === offsets.length - 1;
    const fin = last ? len : STRIDE;
    emit(fin);
    if (!last) { // scorre gli accumulatori di STRIDE campioni
      for (const pair of acc) for (const a of pair) { a.copyWithin(0, STRIDE); a.fill(0, SEG - STRIDE); }
      wsum.copyWithin(0, STRIDE); wsum.fill(0, SEG - STRIDE);
    }
    post({ type: "progress", phase: "separate", done: ci + 1, total: offsets.length, backend,
           elapsed: (performance.now() - t0) / 1000 });
  }
  if (emitted !== N) throw new Error("lunghezza delle tracce non coerente (" + emitted + " / " + N + ")");

  const header = wavHeader(N, 2, SR);
  const stems = SOURCES.map((name, k) => ({
    name, blob: new Blob([header, ...parts[k]], { type: "audio/wav" }),
    rms: Math.round(Math.sqrt(sumSq[k] / (2 * N)) * 1e5) / 1e5 }));
  post({ type: "done", stems, backend, seconds: Math.round((performance.now() - t0) / 100) / 10,
         duration: Math.round(N / SR * 100) / 100, gain_db: Math.round(200 * Math.log10(gain)) / 10,
         input_peak_db: Math.round(200 * Math.log10(Math.max(inPeak, 1e-9))) / 10 });
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.cmd === "prepare") { await ensureSession(m.model, false); post({ type: "ready", backend }); }
    else if (m.cmd === "separate") await separate(m);
  } catch (err) {
    post({ type: "error", message: (err && err.message) || String(err) });
  }
};
