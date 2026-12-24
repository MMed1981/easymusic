/* EasyMusic senza server: separazione, trascrizione e archivio nel telefono.

   - Le separazioni ("lavori") hanno la stessa forma di quelle del vecchio server
     ({id, status, meta, stems: [{name, file, rms, url}], duration, gain_db, ...}), così mixer e
     spartito non cambiano; le tracce sono WAV salvati in IndexedDB e `url` è un indirizzo blob:.
   - Il modello di separazione (285 MB) si scarica una volta da Hugging Face e resta nel file
     system privato del browser (OPFS). */
const Local = (() => {
  const MODEL_URL = "https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/0c850a01007f48d94900b21b49a0d0ae1a17239f/htdemucs_6s.onnx";
  const MODEL = { url: MODEL_URL, name: "htdemucs_6s-0c850a0.onnx", size: 284797240 };
  const MODEL_MB = 285;
  const SR = 44100;

  /* ---------------------------------------------------------------- IndexedDB */
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open("easymusic", 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore("jobs", { keyPath: "id" });
        d.createObjectStore("blobs");
        d.createObjectStore("notes");
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function tx(stores, mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(stores, mode);
      let out;
      Promise.resolve(fn(...[].concat(stores).map(s => t.objectStore(s)))).then(v => { out = v; });
      t.oncomplete = () => res(out);
      t.onerror = t.onabort = () => rej(t.error || new Error("archivio non disponibile"));
    });
  }
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  const urls = new Map(); // "id/nome" → blob: URL (creati una volta per sessione)
  async function withUrls(job) {
    const j = JSON.parse(JSON.stringify(job));
    for (const s of j.stems) {
      const key = j.id + "/" + s.name;
      if (!urls.has(key)) {
        const blob = await tx("blobs", "readonly", st => req(st.get(key)));
        if (!blob) throw new Error("traccia mancante: " + s.name);
        urls.set(key, URL.createObjectURL(blob));
      }
      s.url = urls.get(key);
    }
    return j;
  }

  async function list() {
    const all = await tx("jobs", "readonly", st => req(st.getAll()));
    all.sort((a, b) => (b.finished || 0) - (a.finished || 0));
    return Promise.all(all.map(withUrls));
  }
  async function get(id) {
    const j = await tx("jobs", "readonly", st => req(st.get(id)));
    return j ? withUrls(j) : null;
  }
  async function remove(id) {
    const j = await tx("jobs", "readonly", st => req(st.get(id)));
    if (!j) return;
    await tx(["jobs", "blobs", "notes"], "readwrite", (jobs, blobs, notes) => {
      jobs.delete(id);
      j.stems.forEach(s => { blobs.delete(id + "/" + s.name); notes.delete(id + "/" + s.name); });
    });
    j.stems.forEach(s => { const k = id + "/" + s.name; if (urls.has(k)) { URL.revokeObjectURL(urls.get(k)); urls.delete(k); } });
  }

  /* ---------------------------------------------------------------- stato */
  async function modelCached() {
    try {
      const dir = await navigator.storage.getDirectory();
      return (await (await dir.getFileHandle(MODEL.name)).getFile()).size === MODEL.size;
    } catch (e) { return false; }
  }
  caches.delete("easymusic-model-v1").catch(() => {}); // vecchio tentativo di salvataggio nella Cache
  async function status() {
    let gpu = false;
    try { gpu = !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) {}
    let free = null;
    try { const e = await navigator.storage.estimate(); free = (e.quota - e.usage) / 1e6; } catch (e) {}
    return { ok: typeof WebAssembly === "object" && "caches" in self && "indexedDB" in self,
             gpu, cached: await modelCached(), modelMB: MODEL_MB, freeMB: free };
  }

  /* ---------------------------------------------------------------- audio */
  async function resample(chans, sr, outSr, outCh) {
    const n = chans[0].length, len = Math.max(1, Math.round(n * outSr / sr));
    if (sr === outSr && chans.length === outCh) return chans.map(c => c.slice());
    const oc = new OfflineAudioContext(outCh, len, outSr);
    const b = oc.createBuffer(chans.length, n, sr);
    chans.forEach((c, i) => b.copyToChannel(c, i));
    const s = oc.createBufferSource(); s.buffer = b; s.connect(oc.destination); s.start();
    const out = await oc.startRendering();
    return Array.from({ length: outCh }, (_, i) => out.getChannelData(i).slice());
  }

  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && "wakeLock" in navigator && !wakeLock) wakeLock = await navigator.wakeLock.request("screen");
      if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* non disponibile: pazienza */ }
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && sepWorker && !wakeLock) keepAwake(true); });

  /* ---------------------------------------------------------------- separazione */
  let sepWorker = null;
  function cancel() {
    if (sepWorker) { sepWorker.terminate(); sepWorker = null; }
    keepAwake(false);
  }
  /* p = {chans, sr, meta}; onProgress({phase, frac, text}) */
  async function separate(p, onProgress) {
    if (sepWorker) throw new Error("c'è già una separazione in corso");
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
    onProgress({ frac: 0, text: "Preparo l'audio…" });
    const chans = await resample(p.chans, p.sr, SR, 2);
    await keepAwake(true);
    const w = sepWorker = new Worker("sep-worker.js", { type: "module" });
    const t0 = Date.now();
    try {
      const res = await new Promise((resolve, reject) => {
        w.onerror = e => reject(new Error(e.message || "errore nel motore di separazione"));
        w.onmessage = e => {
          const m = e.data;
          if (m.type === "error") reject(new Error(m.message));
          else if (m.type === "done") resolve(m);
          else if (m.phase === "download") onProgress({ frac: 0.25 * m.loaded / m.total,
            text: "Scarico il modello di separazione (solo la prima volta): " + Math.round(m.loaded / 1e6) + " di " + Math.round(m.total / 1e6) + " MB" });
          else if (m.phase === "load") onProgress({ frac: null, text: "Carico il modello di separazione…" });
          else if (m.phase === "separate") {
            const left = m.done ? m.elapsed / m.done * (m.total - m.done) : 0;
            onProgress({ frac: 0.25 + 0.75 * m.done / m.total, backend: m.backend,
              text: "Separo le tracce… " + Math.round(100 * m.done / m.total) + "%" +
                (m.done < m.total ? " · mancano circa " + fmtLeft(left) : "") +
                (m.backend === "wasm" ? " · senza GPU (più lento)" : "") });
          }
        };
        w.postMessage({ cmd: "separate", model: MODEL, chans, sr: SR }, chans.map(c => c.buffer));
      });
      onProgress({ frac: 1, text: "Salvo le tracce nel telefono…" });
      const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, "0")).join("");
      const now = Date.now() / 1000;
      const job = { id, status: "done", progress: 1, meta: p.meta, model: "htdemucs_6s", quality: "standard",
        created: t0 / 1000, finished: now, seconds: Math.round((Date.now() - t0) / 1000), duration: res.duration,
        gain_db: res.gain_db, input_peak_db: res.input_peak_db, backend: res.backend,
        stems: res.stems.map(s => ({ name: s.name, file: s.name + ".wav", rms: s.rms })) };
      await tx(["jobs", "blobs"], "readwrite", (jobs, blobs) => {
        res.stems.forEach(s => blobs.put(s.blob, id + "/" + s.name));
        jobs.put(job);
      });
      return withUrls(job);
    } finally {
      if (sepWorker === w) { w.terminate(); sepWorker = null; }
      keepAwake(false);
    }
  }
  function fmtLeft(s) {
    s = Math.max(0, Math.round(s));
    return s < 90 ? s + " s" : Math.round(s / 60) + " min";
  }

  /* ---------------------------------------------------------------- trascrizione */
  let trWorker = null, trSeq = 0;
  const trWait = new Map();
  function trRun(y, onProgress) {
    if (!trWorker) {
      trWorker = new Worker("transcribe-worker.js");
      trWorker.onmessage = e => {
        const { id, result, error, progress } = e.data, w = trWait.get(id);
        if (!w) return;
        if (progress != null) { w.onProgress && w.onProgress(progress); return; }
        trWait.delete(id);
        error ? w.reject(new Error(error)) : w.resolve(result);
      };
      trWorker.onerror = e => { trWait.forEach(w => w.reject(new Error(e.message || "errore nella trascrizione"))); trWait.clear(); trWorker = null; };
    }
    const id = ++trSeq;
    return new Promise((resolve, reject) => {
      trWait.set(id, { resolve, reject, onProgress });
      trWorker.postMessage({ id, y }, [y.buffer]);
    });
  }
  /* campioni mono (Float32Array) a frequenza sr → {version, notes} */
  async function transcribe(x, sr, onProgress) {
    const [y] = await resample([x], sr, 11025, 1);
    return trRun(y, onProgress);
  }
  /* note di una traccia di una separazione salvata (calcolate una volta e conservate) */
  async function notes(job, stem, onProgress) {
    const key = job.id + "/" + stem;
    const cached = await tx("notes", "readonly", st => req(st.get(key)));
    if (cached && cached.version === 8) return cached;
    const blob = await tx("blobs", "readonly", st => req(st.get(key)));
    if (!blob) throw new Error("traccia non trovata");
    const buf = await audio().decodeAudioData(await blob.arrayBuffer());
    const ch = [buf.getChannelData(0)]; if (buf.numberOfChannels > 1) ch.push(buf.getChannelData(1));
    const [y] = await resample(ch, buf.sampleRate, 11025, 1); // OfflineAudioContext mescola L e R a metà
    const res = await trRun(y, onProgress);
    await tx("notes", "readwrite", st => st.put(res, key));
    return res;
  }

  return { status, separate, cancel, list, get, remove, transcribe, notes, MODEL_MB };
})();
