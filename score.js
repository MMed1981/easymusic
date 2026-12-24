/* ---------- Spartito e tab del basso ----------
   Note: calcolate nel telefono (Local.notes, transcribe-worker.js), tempi in secondi della traccia.
   Battute: battiti trovati nella traccia della batteria (analyzeBeats), uno per uno,
   così le note restano allineate anche se la band accelera o rallenta.
   Unità ritmica: il sedicesimo. Il basso si scrive un'ottava sopra i suoni reali
   (chiave di Fa, come negli spartiti per basso elettrico). */
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const TUNINGS = { 4: [28, 33, 38, 43], 5: [23, 28, 33, 38, 43] };
  const STR_IT = { 23: "Si", 28: "Mi", 33: "La", 38: "Re", 43: "Sol" };
  const LETTERS = ["C", "D", "E", "F", "G", "A", "B"], LET_IT = ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si"];
  const NAT = [0, 2, 4, 5, 7, 9, 11];
  const SHARPS = [3, 0, 4, 1, 5, 2, 6], FLATS = [6, 2, 5, 1, 4, 0, 3];      // indici di lettera (F C G D A E B / B E A D G C F)
  const KEY_SIG_D = { s: [24, 21, 25, 22, 19, 23, 20], f: [20, 23, 19, 22, 18, 21, 17] }; // posizioni in chiave di Fa
  const KEY_NAMES = ["Do", "Do♯", "Re", "Mi♭", "Mi", "Fa", "Fa♯", "Sol", "La♭", "La", "Si♭", "Si"];
  const WEAK_DB = -12;
  let sc = null;

  const median = a => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
  const mod = (a, n) => ((a % n) + n) % n;
  const cfgKey = id => "score:" + id;
  const loadCfg = id => Object.assign({ tempo: null, shift: 0, strings: 4, weak: false, edits: {}, follow: true },
    JSON.parse(localStorage.getItem(cfgKey(id)) || "{}"));
  const saveCfg = () => localStorage.setItem(cfgKey(sc.job.id), JSON.stringify(sc.cfg));

  /* ---------- apertura ---------- */
  async function openScore() {
    if (!mix) return;
    const job = mix.job, bass = job.stems.find(s => s.name === "bass");
    if (!bass) { $("mixMsg").textContent = "In questa separazione non c'è la traccia del basso."; return; }
    const drums = job.stems.find(s => s.name === "drums");
    $("scoreCard").hidden = false; $("scEdit").hidden = true;
    $("scoreTitle").textContent = (job.meta && job.meta.title) || "Basso";
    $("scoreInfo").textContent = ""; $("scoreView").innerHTML = "";
    $("scoreMsg").textContent = "Riconosco le note del basso e le battute…";
    $("scoreCard").scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const [res, beats] = await Promise.all([
        Local.notes(job, "bass", p => { if (mix && mix.job.id === job.id) $("scoreMsg").textContent = "Riconosco le note del basso… " + Math.round(p * 100) + "%"; }),
        beatsFrom(drums || bass)]);
      if (!mix || mix.job.id !== job.id) return;
      sc = { job, raw: res.notes.map(n => Object.assign({ id: "t" + Math.round(n.t * 1000) }, n)), beats, cfg: loadCfg(job.id), sel: null, curId: null };
      $("scoreMsg").textContent = beats.fallback
        ? "Nella batteria non trovo un ritmo regolare: uso il BPM del metronomo (" + Math.round(st.bpm) + "). Le battute potrebbero non essere allineate." : "";
      $("scStrings").value = String(sc.cfg.strings); $("scWeak").checked = sc.cfg.weak; $("scFollow").checked = sc.cfg.follow;
      pcDevices(false); $("pcFrom").value = 1; $("pcTo").value = 8;
      build();
    } catch (e) { $("scoreMsg").textContent = "Trascrizione non riuscita: " + e.message; }
  }

  async function beatsFrom(stem) {
    const buf = await audio().decodeAudioData(await (await fetch(stem.url)).arrayBuffer());
    const a = buf.getChannelData(0), b = buf.numberOfChannels > 1 ? buf.getChannelData(1) : a, x = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) x[i] = 0.5 * (a[i] + b[i]);
    const bpb = st.beats || 4;
    const r = analyzeBeats(x, buf.sampleRate, s => s / buf.sampleRate, bpb);
    if (r) return { bt: r.bt, k: r.k, kb: r.kb, bpb, dur: buf.duration };
    const per = 60 / (st.bpm || 120), bt = [];
    for (let t = 0; t < buf.duration; t += per) bt.push(t);
    return { bt, k: bt.map((_, i) => i), kb: 0, bpb, dur: buf.duration, fallback: true };
  }

  /* ---------- griglia dei battiti ---------- */
  function makeGrid(tempo) {
    const b = sc.beats, bpb = b.bpb, bt = b.bt;
    const diffs = bt.slice(1).map((t, i) => t - bt[i]), per = median(diffs);
    // numerazione incrementale: un battito saltato dal rilevatore non sposta tutti i successivi
    const kk = [0];
    for (let i = 1; i < bt.length; i++) kk.push(kk[i - 1] + Math.max(1, Math.round((bt[i] - bt[i - 1]) / per)));
    let T = new Array(kk[kk.length - 1] + 1);
    bt.forEach((t, i) => { T[kk[i]] = t; });
    for (let i = 1; i < bt.length; i++)
      for (let j = kk[i - 1] + 1; j < kk[i]; j++) T[j] = T[kk[i - 1]] + (T[kk[i]] - T[kk[i - 1]]) * (j - kk[i - 1]) / (kk[i] - kk[i - 1]);
    // fase del battere nella nuova numerazione (voto di maggioranza)
    const votes = new Array(bpb).fill(0);
    bt.forEach((_, i) => votes[mod(kk[i] - (b.k[i] - b.kb), bpb)]++);
    let ph = votes.indexOf(Math.max(...votes));
    // estende la griglia fino all'inizio e alla fine della traccia
    const p0 = median(diffs.slice(0, 8)) || per, p1 = median(diffs.slice(-8)) || per;
    while (T[0] > 0) { T.unshift(T[0] - p0); ph++; }
    while (T[T.length - 1] < b.dur + p1) T.push(T[T.length - 1] + p1);
    // correzioni dell'utente: tempo doppio / metà, battere spostato
    if (tempo > 0) {
      const T2 = []; T.forEach((t, i) => { T2.push(t); if (i + 1 < T.length) T2.push((t + T[i + 1]) / 2); });
      T = T2; ph *= 2;
    } else if (tempo < 0) {
      const par = mod(ph, 2); T = T.filter((_, i) => mod(i, 2) === par); ph = Math.floor(ph / 2);
    }
    T = refineGrid(T);
    ph = bassDownbeat(T, ph, bpb);
    ph = mod(ph + sc.cfg.shift, bpb);
    return { T, ph, bpb, bpm: 60 / median(T.slice(1).map((t, i) => t - T[i])) };
  }
  /* Battere dal basso: i cambi di nota (di accordo) cadono soprattutto sul primo tempo.
     Si usa solo se l'indizio è netto; altrimenti resta la stima dalla cassa della batteria. */
  function bassDownbeat(T, ph0, bpb) {
    const on = sc.raw.filter(n => n.rel > WEAK_DB).sort((a, b) => a.t - b.t), g = { T };
    const ch = new Array(bpb).fill(0), cnt = new Array(bpb).fill(0);
    let prevPc = null;
    on.forEach(n => {
      const p = posOf(g, n.t), b = Math.round(p), pc = mod(n.midi, 12);
      if (Math.abs(p - b) < 0.15) { const f = mod(b, bpb); cnt[f]++; if (prevPc != null && pc !== prevPc) ch[f]++; }
      prevPc = pc;
    });
    const score = ch.map((c, f) => c / (cnt[f] + 2)), best = score.indexOf(Math.max(...score));
    const second = Math.max(...score.filter((_, f) => f !== best), 0);
    sc.downFromBass = score[best] > 1.25 * second && ch[best] >= 4;
    return sc.downFromBass ? best : ph0;
  }
  /* Affina la griglia sul tempo del bassista: per ogni battito, scarto mediano delle note
     vicine dalla croma più vicina (solo note chiaramente "in croma", non i sedicesimi in levare),
     smussato su 7 battiti. La batteria dà la struttura, il basso la posizione fine. */
  function refineGrid(T) {
    const on = sc.raw.filter(n => n.rel > WEAK_DB).map(n => n.t).sort((a, b) => a - b);
    for (let pass = 0; pass < 2; pass++) {
      const g = { T }, corr = new Array(T.length).fill(null);
      let start = 0;
      for (let i = 0; i < T.length - 1; i++) {
        const per = T[i + 1] - T[i], lo = T[i] - 1.5 * per, hi = T[i] + 1.5 * per, devs = [];
        while (start < on.length && on[start] < lo) start++;
        for (let k = start; k < on.length && on[k] <= hi; k++) {
          const p = posOf(g, on[k]) * 2, d = (p - Math.round(p)) / 2;
          if (Math.abs(d) < 0.09) devs.push(d * per);
        }
        if (devs.length >= 3) corr[i] = median(devs);
      }
      const sm = T.map((_, i) => { const w = [];
        for (let k = i - 3; k <= i + 3; k++) if (k >= 0 && k < T.length && corr[k] != null) w.push(corr[k]);
        return w.length ? median(w) : 0; });
      T = T.map((t, i) => t + sm[i]);
    }
    return T;
  }
  function posOf(g, t) {              // tempo (s) → posizione in battiti
    const T = g.T; let lo = 0, hi = T.length - 1;
    if (t <= T[0]) return (t - T[0]) / (T[1] - T[0]);
    if (t >= T[hi]) return hi + (t - T[hi]) / (T[hi] - T[hi - 1]);
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
    return lo + (t - T[lo]) / (T[lo + 1] - T[lo]);
  }
  function timeOf(g, p) {             // posizione in battiti → tempo (s)
    const T = g.T, i = Math.max(0, Math.min(T.length - 2, Math.floor(p)));
    return T[i] + (p - i) * (T[i + 1] - T[i]);
  }

  /* ---------- note: correzioni, quantizzazione, tab ---------- */
  function currentNotes() {
    const E = sc.cfg.edits;
    return sc.raw.filter(n => !(E[n.id] && E[n.id].del) && (sc.cfg.weak || n.rel > WEAK_DB || E[n.id]))
      .map(n => { const e = E[n.id] || {}; return { id: n.id, t: n.t, d: n.d, rel: n.rel, midi: e.midi != null ? e.midi : n.midi,
        forced: e.str, weak: n.rel <= WEAK_DB, edited: !!E[n.id] }; });
  }
  function quantize(notes, g) {
    const out = [];
    notes.sort((a, b) => a.t - b.t).forEach(n => {
      const p = posOf(g, n.t) * 4;
      n.q = Math.round(p); n.qe = Math.round(posOf(g, n.t + n.d) * 4);
      const prev = out[out.length - 1];
      if (prev && n.q <= prev.q) {
        if (p > prev.q + 0.25 && !out.some(o => o.q === prev.q + 1)) n.q = prev.q + 1;
        else { if (n.rel > prev.rel) out[out.length - 1] = n; return; }   // due note nello stesso sedicesimo: tiene la più forte
      }
      out.push(n);
    });
    out.forEach((n, i) => {
      let len = Math.max(1, n.qe - n.q);
      const nx = out[i + 1];
      // una pausa di un sedicesimo prima della nota seguente si legge meglio come nota più lunga (staccato)
      if (nx) { len = Math.min(len, nx.q - n.q); if (nx.q - (n.q + len) === 1) len++; }
      n.len = len;
    });
    return out;
  }
  function assignTab(notes, nStr) {
    const tun = TUNINGS[nStr];
    const opts = notes.map(n => {
      let m = n.midi; n.oct = 0;
      while (m < tun[0]) { m += 12; n.oct++; }                       // fuori estensione: un'ottava sopra
      while (m > tun[tun.length - 1] + 24) { m -= 12; n.oct--; }
      n.play = m;
      const all = tun.map((o, s) => ({ s, f: m - o })).filter(o => o.f >= 0 && o.f <= 24);
      const forced = all.filter(o => o.s === n.forced);
      return forced.length ? forced : all;
    });
    const cost = o => 0.06 * o.f + (o.f > 12 ? 0.15 * (o.f - 12) : 0) + (o.f === 0 ? -0.05 : 0);
    const move = (a, b, gap) => (a.f && b.f ? 0.25 * Math.abs(a.f - b.f) : 0) * (gap > 1 ? 0.4 : 1) + 0.08 * Math.abs(a.s - b.s);
    let D = opts[0] ? opts[0].map(cost) : [], back = [];
    for (let i = 1; i < notes.length; i++) {
      const gap = notes[i].t - (notes[i - 1].t + notes[i - 1].d);
      const nd = [], bk = [];
      opts[i].forEach(o => {
        let best = Infinity, bj = 0;
        opts[i - 1].forEach((p, j) => { const v = D[j] + move(p, o, gap); if (v < best) { best = v; bj = j; } });
        nd.push(best + cost(o)); bk.push(bj);
      });
      D = nd; back.push(bk);
    }
    if (!notes.length) return;
    let j = D.indexOf(Math.min(...D));
    for (let i = notes.length - 1; i >= 0; i--) {
      const o = opts[i][j]; notes[i].str = o.s; notes[i].fret = o.f; notes[i].alts = opts[i].length;
      if (i > 0) j = back[i - 1][j];
    }
  }

  /* ---------- tonalità e nomi delle note ---------- */
  function estimateKey(notes) {
    const maj = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    const min = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
    const h = new Array(12).fill(0); notes.forEach(n => { h[mod(n.midi, 12)] += Math.min(n.d, 1); });
    const corr = (p, r) => { const mh = h.reduce((a, b) => a + b) / 12, mp = p.reduce((a, b) => a + b) / 12;
      let num = 0, da = 0, db = 0; for (let i = 0; i < 12; i++) { const x = h[mod(i + r, 12)] - mh, y = p[i] - mp; num += x * y; da += x * x; db += y * y; }
      return num / Math.sqrt(da * db || 1); };
    let best = { s: -2 };
    for (let r = 0; r < 12; r++) { const a = corr(maj, r), b = corr(min, r);
      if (a > best.s) best = { s: a, tonic: r, minor: false }; if (b > best.s) best = { s: b, tonic: r, minor: true }; }
    const relMaj = best.minor ? mod(best.tonic + 3, 12) : best.tonic;
    const FIFTHS = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };
    return { fifths: FIFTHS[relMaj], tonic: best.tonic, minor: best.minor };
  }
  function speller(fifths) {
    const keyAlt = new Array(7).fill(0);
    if (fifths > 0) SHARPS.slice(0, fifths).forEach(l => { keyAlt[l] = 1; });
    if (fifths < 0) FLATS.slice(0, -fifths).forEach(l => { keyAlt[l] = -1; });
    const table = {};
    for (let l = 0; l < 7; l++) table[mod(NAT[l] + keyAlt[l], 12)] = [l, keyAlt[l]];
    const C0 = { 1: [0, 1], 3: [2, -1], 6: [3, 1], 8: [4, 1], 10: [6, -1] };
    for (let pc = 0; pc < 12; pc++) {
      if (table[pc]) continue;
      const nat = NAT.indexOf(pc);
      if (nat >= 0) table[pc] = [nat, 0];                                   // es. Fa naturale in Sol maggiore
      else if (fifths === 0) table[pc] = C0[pc];
      else if (fifths > 0) table[pc] = [NAT.indexOf(mod(pc - 1, 12)), 1];
      else table[pc] = [NAT.indexOf(mod(pc + 1, 12)), -1];
    }
    return { keyAlt, spell: w => { const [l, alt] = table[mod(w, 12)]; const oct = Math.floor((w - alt) / 12) - 1;
      return { l, alt, oct, d: oct * 7 + l }; } };
  }
  const nameIt = midi => { const sp = sc.sp.spell(midi); return LET_IT[sp.l] + (sp.alt > 0 ? "♯" : sp.alt < 0 ? "♭" : "") + (sp.oct); };

  /* ---------- battute ed eventi ritmici ---------- */
  const NV = [16, 12, 8, 6, 4, 3, 2, 1], NALIGN = { 16: 16, 12: 4, 8: 4, 6: 2, 4: 2, 3: 1, 2: 1, 1: 1 };
  function splitNote(s, len, M) {
    const out = [];
    while (len > 0) { const v = NV.find(v => v <= len && v <= M - s && s % NALIGN[v] === 0); out.push([s, v]); s += v; len -= v; }
    return out;
  }
  function splitRest(s, len) {
    const out = [];
    while (len > 0) { const v = [8, 4, 2, 1].find(v => v <= len && s % v === 0); out.push([s, v]); s += v; len -= v; }
    return out;
  }
  function makeBars(notes, g) {
    const M = g.bpb * 4;
    if (!notes.length) return { bars: [], M, b0: 0 };
    let b0 = Math.floor(notes[0].q / 4); while (mod(b0 - g.ph, g.bpb)) b0--;
    const q0 = b0 * 4, last = notes[notes.length - 1];
    const nBars = Math.floor((last.q + last.len - 1 - q0) / M) + 1;
    const bars = Array.from({ length: nBars }, (_, i) => ({ i, q: q0 + i * M, ev: [] }));
    notes.forEach(n => {
      let s = n.q - q0, len = n.len, first = true;
      while (len > 0) {
        const bi = Math.floor(s / M), rs = s - bi * M, take = Math.min(len, M - rs);
        const parts = splitNote(rs, take, M);
        parts.forEach(([ps, v], k) => bars[bi].ev.push({ type: "n", s: ps, v, n, first: first && k === 0,
          tieIn: !(first && k === 0), tieOut: k < parts.length - 1 || take < len }));
        first = false; s += take; len -= take;
      }
    });
    bars.forEach(b => {
      b.ev.sort((x, y) => x.s - y.s);
      const ev = []; let at = 0;
      if (!b.ev.length) { b.ev = [{ type: "r", s: 0, v: M, whole: true }]; return; }
      b.ev.forEach(e => { if (e.s > at) splitRest(at, e.s - at).forEach(([s, v]) => ev.push({ type: "r", s, v })); ev.push(e); at = e.s + e.v; });
      if (at < M) splitRest(at, M - at).forEach(([s, v]) => ev.push({ type: "r", s, v }));
      b.ev = ev;
    });
    return { bars, M, b0 };
  }

  /* ---------- disegno ---------- */
  function el(tag, attrs, parent, text) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  const LG = 8, TG = 11, STEM = 26;
  function evWidth(e) { return e.type === "r" ? (e.whole ? 40 : 14) : 17 + (e.acc ? 7 : 0) + ([12, 6, 3].includes(e.v) ? 4 : 0) + (e.v === 1 ? 2 : 0); }

  function render() {
    const view = $("scoreView"), W = Math.max(300, view.clientWidth - 8);
    const scrollKeep = view.scrollTop;
    view.innerHTML = "";
    const { bars } = sc.model, nStr = sc.cfg.strings, fifths = sc.key.fifths, bpb = sc.grid.bpb;
    sc.els = {};
    // alterazioni: in chiave, poi valide fino a fine battuta
    bars.forEach(b => {
      const cur = {};
      b.ev.forEach(e => {
        if (e.type !== "n") return;
        e.sp = sc.sp.spell(e.n.midi + 12 * (1 + (e.n.oct || 0)));
        const kAlt = sc.sp.keyAlt[e.sp.l], have = cur[e.sp.d] != null ? cur[e.sp.d] : kAlt;
        e.acc = e.first || !e.tieIn ? (have !== e.sp.alt ? (e.sp.alt > 0 ? "♯" : e.sp.alt < 0 ? "♭" : "♮") : null) : null;
        cur[e.sp.d] = e.sp.alt;
      });
      b.w = 14 + b.ev.reduce((a, e) => a + evWidth(e), 0);
    });
    // righe: intestazione (chiave, armatura, tempo) + battute
    const headW = first => 30 + 8 * Math.abs(fifths) + (first ? 20 : 0);
    const systems = []; let line = null;
    bars.forEach(b => {
      if (!line || line.w + b.w > W - 6) { line = { bars: [], w: headW(!systems.length) }; systems.push(line); }
      line.bars.push(b); line.w += b.w;
    });
    systems.forEach((sy, si) => {
      const isLast = si === systems.length - 1;
      const avail = W - 6 - headW(si === 0), natural = sy.bars.reduce((a, b) => a + b.w, 0);
      const stretch = isLast && natural < avail * 0.6 ? 1 : avail / natural;
      // estensione verticale: note molto acute o gravi
      let maxD = 30, minD = 14;
      sy.bars.forEach(b => b.ev.forEach(e => { if (e.sp) { maxD = Math.max(maxD, e.sp.d); minD = Math.min(minD, e.sp.d); } }));
      const top = 22 + (maxD - 30) * LG / 2 + 10;
      const yOf = d => top + (26 - d) * LG / 2;
      const tabTop = Math.max(top + 4 * LG + 36, yOf(minD) + 26), H = tabTop + (nStr - 1) * TG + 16;
      const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, height: H }, view);
      const ink = "#1d1d1f";
      const x0 = 4, x1 = stretch === 1 ? headW(si === 0) + natural + 4 : W - 4;
      for (let i = 0; i < 5; i++) el("line", { x1: x0, x2: x1, y1: top + i * LG, y2: top + i * LG, stroke: ink, "stroke-width": 0.8 }, svg);
      for (let i = 0; i < nStr; i++) el("line", { x1: x0, x2: x1, y1: tabTop + i * TG, y2: tabTop + i * TG, stroke: "#777", "stroke-width": 0.8 }, svg);
      [[x0, top, top + 4 * LG], [x0, tabTop, tabTop + (nStr - 1) * TG]].forEach(([x, a, b]) => el("line", { x1: x, x2: x, y1: a, y2: b, stroke: ink, "stroke-width": 1 }, svg));
      // chiave di Fa
      const fy = yOf(24);
      el("path", { d: `M ${x0 + 6} ${fy} C ${x0 + 6} ${fy - 7} ${x0 + 19} ${fy - 8} ${x0 + 19} ${fy + 2} C ${x0 + 19} ${fy + 11} ${x0 + 11} ${fy + 18} ${x0 + 3} ${fy + 22}`, fill: "none", stroke: ink, "stroke-width": 2.2 }, svg);
      el("circle", { cx: x0 + 7, cy: fy, r: 2.6, fill: ink }, svg);
      el("circle", { cx: x0 + 24, cy: fy - 4, r: 1.4, fill: ink }, svg); el("circle", { cx: x0 + 24, cy: fy + 4, r: 1.4, fill: ink }, svg);
      el("text", { x: x0 + 5, y: tabTop + (nStr - 1) * TG / 2 + 4, "font-size": 9, "font-weight": 700, fill: ink }, svg, "TAB");
      let x = x0 + 30;
      const ks = fifths > 0 ? KEY_SIG_D.s.slice(0, fifths) : KEY_SIG_D.f.slice(0, -fifths);
      ks.forEach(d => { el("text", { x, y: yOf(d) + 4, "font-size": 13, fill: ink }, svg, fifths > 0 ? "♯" : "♭"); x += 8; });
      if (si === 0) {
        el("text", { x: x + 6, y: top + 2 * LG - 1, "font-size": 17, "font-weight": 800, "text-anchor": "middle", fill: ink }, svg, String(bpb));
        el("text", { x: x + 6, y: top + 4 * LG - 1, "font-size": 17, "font-weight": 800, "text-anchor": "middle", fill: ink }, svg, "4");
        x += 20;
      }
      sy.bars.forEach(b => {
        const bw = b.w * stretch, bx = x;
        el("text", { x: bx + 2, y: top - 6, "font-size": 9, fill: "#888" }, svg, String(b.i + 1));
        let ex = bx + 10;
        const pts = [];
        b.ev.forEach(e => {
          const w = evWidth(e) * stretch, cx = ex + (e.acc ? 7 : 0) + 5;
          e.x = e.whole ? bx + bw / 2 : cx; ex += w;
          if (e.type === "r") drawRest(svg, e, yOf, top, ink);
          else pts.push(e);
        });
        drawNotes(svg, pts, yOf, ink, tabTop, nStr, bx + bw);
        x += bw;
        [[top, top + 4 * LG], [tabTop, tabTop + (nStr - 1) * TG]].forEach(([a, c]) => el("line", { x1: x, x2: x, y1: a, y2: c, stroke: ink, "stroke-width": 1 }, svg));
        b.svg = svg; b.x0 = bx; b.x1 = x;
      });
    });
    view.scrollTop = scrollKeep;
    markSel(); sc.curId = null; applyResults();
  }

  function drawRest(svg, e, yOf, top, ink) {
    const x = e.x, mid = top + 2 * LG;
    if (e.whole) { el("rect", { x: x - 6, y: top + LG, width: 12, height: 4.5, fill: ink }, svg); return; }
    if (e.v === 8) { el("rect", { x: x - 6, y: mid - 4.5, width: 12, height: 4.5, fill: ink }, svg); return; }
    if (e.v === 4) { el("path", { d: `M ${x - 2} ${mid - 11} l 5 6 l -5 5 l 5 6 c -5 -2 -7 2 -3 6`, fill: "none", stroke: ink, "stroke-width": 2 }, svg); return; }
    el("line", { x1: x + 3, y1: mid - 5, x2: x - 1, y2: mid + (e.v === 1 ? 11 : 7), stroke: ink, "stroke-width": 1.3 }, svg);
    el("circle", { cx: x - 2, cy: mid - 4, r: 2, fill: ink }, svg);
    if (e.v === 1) el("circle", { cx: x - 3.5, cy: mid + 2, r: 2, fill: ink }, svg);
  }

  function drawNotes(svg, pts, yOf, ink, tabTop, nStr, barEnd) {
    const midD = 22;
    // gruppi da unire con la travatura: crome e semicrome nello stesso battito, senza pause in mezzo
    const groups = []; let g = null;
    pts.forEach((e, i) => {
      const beamable = e.v < 4, beat = Math.floor(e.s / 4), prev = pts[i - 1];
      if (beamable && g && prev && prev.s + prev.v === e.s && Math.floor(prev.s / 4) === beat && e.s + e.v <= (beat + 1) * 4) g.push(e);
      else { g = beamable ? [e] : null; if (g) groups.push(g); }
    });
    pts.forEach(e => { e.group = null; });
    groups.filter(gr => gr.length > 1).forEach(gr => gr.forEach(e => { e.group = gr; }));
    pts.forEach(e => {
      const y = yOf(e.sp.d), n = e.n;
      const gEl = el("g", { class: "nt" + (n.weak ? " weak" : "") + (n.edited ? " edited" : ""), "data-id": n.id, fill: "currentColor", color: ink }, svg);
      (sc.els[n.id] = sc.els[n.id] || []).push(gEl);
      // tagli addizionali
      for (let d = 16; d >= e.sp.d; d -= 2) el("line", { x1: e.x - 8, x2: e.x + 8, y1: yOf(d), y2: yOf(d), stroke: ink, "stroke-width": 0.9 }, gEl);
      for (let d = 28; d <= e.sp.d; d += 2) el("line", { x1: e.x - 8, x2: e.x + 8, y1: yOf(d), y2: yOf(d), stroke: ink, "stroke-width": 0.9 }, gEl);
      const hollow = e.v >= 8;
      el("ellipse", { cx: e.x, cy: y, rx: 5.2, ry: 3.9, transform: `rotate(-20 ${e.x} ${y})`, fill: hollow ? "none" : "currentColor", stroke: "currentColor", "stroke-width": hollow ? 1.6 : 0.5 }, gEl);
      if (e.acc) el("text", { x: e.x - 15, y: y + 4.5, "font-size": 13 }, gEl, e.acc);
      if ([12, 6, 3].includes(e.v)) el("circle", { cx: e.x + 9, cy: y - (e.sp.d % 2 ? 0 : 3), r: 1.6 }, gEl);
      e.up = e.group ? e.group.reduce((a, o) => a + o.sp.d, 0) / e.group.length < midD : e.sp.d < midD;
      // tab: solo sull'attacco (le parti legate non si ripetono)
      if (e.first) {
        const ty = tabTop + (nStr - 1 - n.str) * TG, txt = String(n.fret) + (n.oct ? "*" : "");
        el("rect", { class: "tabbg", x: e.x - 3.5 * txt.length - 1, y: ty - 6, width: 7 * txt.length + 2, height: 12 }, gEl);
        el("text", { class: "tabn", x: e.x, y: ty }, gEl, txt);
      }
      e.gEl = gEl; e.y = y;
      gEl.addEventListener("click", ev => { ev.stopPropagation(); select(n.id); });
    });
    // gambi, code e travature
    pts.forEach(e => {
      if (e.v === 16) return;
      const sx = e.up ? e.x + 4.8 : e.x - 4.8;
      let ey;
      if (e.group) {
        const gr = e.group, up = gr[0].up;
        ey = up ? Math.min(...gr.map(o => o.y)) - STEM : Math.max(...gr.map(o => o.y)) + STEM;
      } else ey = e.up ? e.y - STEM : e.y + STEM;
      e.sx = sx; e.ey = ey;
      el("line", { x1: sx, x2: sx, y1: e.y, y2: ey, stroke: "currentColor", "stroke-width": 1.1 }, e.gEl);
      if (!e.group && e.v < 4) {
        const nf = e.v === 1 ? 2 : 1, dir = e.up ? 1 : -1;
        for (let k = 0; k < nf; k++) {
          const yy = ey + dir * k * 6;
          el("path", { d: `M ${sx} ${yy} c 0 ${dir * 6} 8 ${dir * 8} 7 ${dir * 17}`, fill: "none", stroke: "currentColor", "stroke-width": 1.4 }, e.gEl);
        }
      }
    });
    new Set(pts.filter(e => e.group).map(e => e.group)).forEach(gr => {
      const up = gr[0].up, y = gr[0].ey, h = 3.6, dir = up ? 1 : -1;
      const by = up ? y : y - h;
      el("rect", { x: gr[0].sx - 0.5, y: by, width: gr[gr.length - 1].sx - gr[0].sx + 1, height: h, fill: ink }, svg);
      gr.forEach((e, i) => {
        if (e.v !== 1) return;
        const y2 = by + dir * 6, nx = gr[i + 1], pv = gr[i - 1];
        if (nx && nx.v === 1) el("rect", { x: e.sx - 0.5, y: y2, width: nx.sx - e.sx + 1, height: h, fill: ink }, svg);
        else if (!(pv && pv.v === 1)) {
          const right = !nx ? -7 : 7;
          el("rect", { x: right > 0 ? e.sx : e.sx - 7, y: y2, width: 7, height: h, fill: ink }, svg);
        }
      });
    });
    // legature di valore
    pts.forEach((e, i) => {
      if (!e.tieOut) return;
      const nx = pts[i + 1], dir = e.up ? 1 : -1, y = e.y + dir * 6;
      const xa = e.x + 4, xb = nx && nx.n === e.n ? nx.x - 4 : barEnd + 4;
      el("path", { d: `M ${xa} ${y} Q ${(xa + xb) / 2} ${y + dir * 7} ${xb} ${y}`, fill: "none", stroke: ink, "stroke-width": 1.1 }, svg);
    });
  }

  /* ---------- costruzione completa ---------- */
  function build() {
    if (!sc) return;
    // tempo: scelto dall'utente, altrimenti automatico. Se a un tempo lento quasi tutto risulta in
    // sedicesimi, è più leggibile come ottavi a tempo doppio (tipico di punk e rock veloci).
    let tempo = sc.cfg.tempo;
    sc.autoTempo = false;
    if (tempo == null) {
      const g0 = makeGrid(0), q0 = quantize(currentNotes(), g0);
      const short = q0.filter(n => n.len === 1).length / Math.max(1, q0.length);
      tempo = short > 0.5 && g0.bpm < 110 ? 1 : 0;
      sc.autoTempo = tempo !== 0;
    }
    sc.tempoEff = tempo;
    sc.grid = makeGrid(tempo);
    const notes = quantize(currentNotes(), sc.grid);
    assignTab(notes, sc.cfg.strings);
    sc.notes = notes;
    sc.byId = {}; notes.forEach(n => { sc.byId[n.id] = n; });
    sc.key = estimateKey(notes); sc.sp = speller(sc.key.fifths);
    sc.model = makeBars(notes, sc.grid);
    const nEd = Object.keys(sc.cfg.edits).length;
    $("scoreInfo").textContent = "≈ " + Math.round(sc.grid.bpm) + " BPM" + (sc.autoTempo ? " (raddoppiato in automatico per leggere ottavi invece di sedicesimi: ÷2 per tornare indietro)" : "") + " · " + sc.grid.bpb + "/4 · " +
      KEY_NAMES[sc.key.tonic] + (sc.key.minor ? " minore" : " maggiore") + " (stima) · " + sc.model.bars.length + " battute · " +
      notes.length + " note" + (nEd ? " · " + nEd + " corrette a mano" : "") +
      (notes.some(n => n.oct) ? " · * = suonata un'ottava sopra (fuori dall'estensione del basso)" : "");
    $("scUndoAll").hidden = !nEd;
    if (take && take.jobId === sc.job.id) compare(); else { take = null; $("pcResult").hidden = true; }
    render();
  }

  /* ---------- selezione, correzioni ---------- */
  function markSel() {
    if (!sc || !sc.els) return;
    Object.values(sc.els).forEach(a => a.forEach(e => e.classList.remove("sel")));
    if (sc.sel != null && sc.els[sc.sel]) sc.els[sc.sel].forEach(e => e.classList.add("sel"));
  }
  function select(id) {
    sc.sel = id; markSel();
    const n = sc.byId[id];
    if (!n) { $("scEdit").hidden = true; return; }
    const tun = TUNINGS[sc.cfg.strings];
    $("scEdit").hidden = false;
    $("scNoteName").textContent = nameIt(n.midi) + " · corda " + STR_IT[tun[n.str]] + ", tasto " + n.fret +
      " · battuta " + (Math.floor((n.q - sc.model.b0 * 4) / sc.model.M) + 1) + (n.weak ? " · incerta" : "");
    $("scString").disabled = n.alts < 2 && n.forced == null;
    $("scReset").hidden = !sc.cfg.edits[id];
    $("scNoteName").textContent += resultText(id);
  }
  function edit(fn) {
    const id = sc.sel; if (id == null) return;
    const e = Object.assign({}, sc.cfg.edits[id] || {});
    fn(e, sc.byId[id]);
    sc.cfg.edits[id] = e; saveCfg(); build(); select(id);
  }
  function playFrom(t) {
    if (!mix || mix.job.id !== sc.job.id) { $("scoreMsg").textContent = "Riapri il mixer di questa separazione per ascoltare."; return; }
    audio();
    if (mix.follow) { player.seekTo(mix.job.meta.v0 + t, true); player.playVideo(); return; }
    mixSeekTo(Math.max(0, t)); mix.stems.forEach(s => s.el.play().catch(() => {}));
  }
  $("scPlay").onclick = () => { const n = sc && sc.byId[sc.sel]; if (n) playFrom(n.t - 0.4); };
  $("scLoopBar").onclick = () => {
    const n = sc && sc.byId[sc.sel]; if (!n || !mix) return;
    const bar = Math.floor((n.q - sc.model.b0 * 4) / sc.model.M), q0 = sc.model.b0 * 4 + bar * sc.model.M;
    const A = timeOf(sc.grid, q0 / 4), B = timeOf(sc.grid, (q0 + sc.model.M) / 4);
    if (mix.follow) { st.A = mix.job.meta.v0 + A; st.B = mix.job.meta.v0 + B; loopOn = true; save(); renderAB(); }
    else { mix.A = A; mix.B = B; mix.loop = true; renderMixAB(); }
    playFrom(A);
  };
  $("scUp").onclick = () => edit((e, n) => { e.midi = n.midi + 1; delete e.str; });
  $("scDown").onclick = () => edit((e, n) => { e.midi = n.midi - 1; delete e.str; });
  $("scOctUp").onclick = () => edit((e, n) => { e.midi = n.midi + 12; delete e.str; });
  $("scOctDown").onclick = () => edit((e, n) => { e.midi = n.midi - 12; delete e.str; });
  $("scString").onclick = () => edit((e, n) => {
    const tun = TUNINGS[sc.cfg.strings], ok = tun.map((o, s) => s).filter(s => n.play - tun[s] >= 0 && n.play - tun[s] <= 24);
    e.str = ok[(ok.indexOf(n.str) - 1 + ok.length) % ok.length]; e.midi = n.midi;   // corda vicina più grave, poi si ricomincia
  });
  $("scDel").onclick = () => { if (sc.sel == null) return; sc.cfg.edits[sc.sel] = { del: true }; saveCfg(); sc.sel = null; $("scEdit").hidden = true; build(); };
  $("scReset").onclick = () => { const id = sc.sel; delete sc.cfg.edits[id]; saveCfg(); build(); select(id); };
  $("scDeselect").onclick = () => { sc.sel = null; markSel(); $("scEdit").hidden = true; };
  $("scUndoAll").onclick = () => { if (!confirm("Annullare tutte le correzioni fatte a mano?")) return; sc.cfg.edits = {}; saveCfg(); sc.sel = null; $("scEdit").hidden = true; build(); };
  $("scHalf").onclick = () => { sc.cfg.tempo = Math.max(-1, sc.tempoEff - 1); sc.cfg.shift = 0; saveCfg(); build(); };
  $("scDouble").onclick = () => { sc.cfg.tempo = Math.min(1, sc.tempoEff + 1); sc.cfg.shift = 0; saveCfg(); build(); };
  $("scShiftL").onclick = () => { sc.cfg.shift--; saveCfg(); build(); };
  $("scShiftR").onclick = () => { sc.cfg.shift++; saveCfg(); build(); };
  $("scStrings").onchange = e => { sc.cfg.strings = +e.target.value; Object.values(sc.cfg.edits).forEach(x => delete x.str); saveCfg(); build(); };
  $("scWeak").onchange = e => { sc.cfg.weak = e.target.checked; saveCfg(); build(); };
  $("scFollow").onchange = e => { sc.cfg.follow = e.target.checked; saveCfg(); };
  $("scoreClose").onclick = () => { $("scoreCard").hidden = true; sc = null; };
  $("mixScore").onclick = openScore;
  let rz = null;
  window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (sc && sc.model && !$("scoreCard").hidden) render(); }, 200); });

  /* ---------- nota in riproduzione ---------- */
  setInterval(() => {
    if (!sc || !sc.notes || !mix || mix.job.id !== sc.job.id) return;
    const now = mix.follow && player && ready ? videoTime() - mix.job.meta.v0 : mix.master.currentTime;
    const ns = sc.notes; let lo = 0, hi = ns.length - 1, idx = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (ns[m].t <= now + 0.02) { idx = m; lo = m + 1; } else hi = m - 1; }
    const n = idx >= 0 && now < ns[idx].t + Math.max(ns[idx].d, 0.12) ? ns[idx] : null, id = n ? n.id : null;
    if (id === sc.curId) return;
    if (sc.curId != null && sc.els[sc.curId]) sc.els[sc.curId].forEach(e => e.classList.remove("cur"));
    sc.curId = id;
    if (id == null || !sc.els[id]) return;
    sc.els[id].forEach(e => e.classList.add("cur"));
    const playingNow = mix.follow ? playing : !mix.master.paused;
    if (sc.cfg.follow && playingNow) {
      const view = $("scoreView"), svg = sc.els[id][0].ownerSVGElement;
      const top = svg.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop;   // (gli SVG non hanno offsetTop)
      if (top < view.scrollTop || top + svg.getBoundingClientRect().height > view.scrollTop + view.clientHeight)
        view.scrollTo({ top: Math.max(0, top - 8), behavior: "smooth" });
    }
  }, 50);

  /* ---------- esportazione ---------- */
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const fileBase = () => (((sc.job.meta && sc.job.meta.title) || "basso").replace(/[^\p{L}\p{N} _-]+/gu, " ").trim().slice(0, 60) || "basso") + " - basso";
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  function musicXml() {
    const { bars, M } = sc.model, nStr = sc.cfg.strings, tun = TUNINGS[nStr];
    const TYPE = { 16: ["whole", 0], 12: ["half", 1], 8: ["half", 0], 6: ["quarter", 1], 4: ["quarter", 0], 3: ["eighth", 1], 2: ["eighth", 0], 1: ["16th", 0] };
    const title = esc(((sc.job.meta && sc.job.meta.title) || "Basso"));
    let x = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>${title}</work-title></work>
  <identification><creator type="arranger">Trascrizione automatica (da verificare)</creator><encoding><software>Pratica su YouTube – prototipo</software></encoding></identification>
  <part-list><score-part id="P1"><part-name>Basso elettrico</part-name></score-part></part-list>
  <part id="P1">
`;
    bars.forEach((b, bi) => {
      x += `    <measure number="${bi + 1}">\n`;
      if (bi === 0) {
        x += `      <attributes><divisions>4</divisions><key><fifths>${sc.key.fifths}</fifths><mode>${sc.key.minor ? "minor" : "major"}</mode></key>` +
          `<time><beats>${sc.grid.bpb}</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef>` +
          `<staff-details><staff-lines>5</staff-lines>${tun.slice().reverse().map((m, i) => { const sp = sc.sp.spell(m); return `<staff-tuning line="${nStr - i}"><tuning-step>${LETTERS[sp.l]}</tuning-step>${sp.alt ? `<tuning-alter>${sp.alt}</tuning-alter>` : ""}<tuning-octave>${sp.oct}</tuning-octave></staff-tuning>`; }).join("")}</staff-details>` +
          `<transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose></attributes>\n`;
        x += `      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(sc.grid.bpm)}</per-minute></metronome></direction-type><sound tempo="${Math.round(sc.grid.bpm)}"/></direction>\n`;
      }
      b.ev.forEach(e => {
        if (e.type === "r") {
          if (e.whole) x += `      <note><rest measure="yes"/><duration>${M}</duration><voice>1</voice></note>\n`;
          else { const [ty] = TYPE[e.v]; x += `      <note><rest/><duration>${e.v}</duration><voice>1</voice><type>${ty}</type></note>\n`; }
          return;
        }
        const [ty, dot] = TYPE[e.v], sp = e.sp, n = e.n;
        const ties = (e.tieIn ? `<tie type="stop"/>` : "") + (e.tieOut ? `<tie type="start"/>` : "");
        const tied = (e.tieIn ? `<tied type="stop"/>` : "") + (e.tieOut ? `<tied type="start"/>` : "");
        x += `      <note><pitch><step>${LETTERS[sp.l]}</step>${sp.alt ? `<alter>${sp.alt}</alter>` : ""}<octave>${sp.oct}</octave></pitch>` +
          `<duration>${e.v}</duration>${ties}<voice>1</voice><type>${ty}</type>${dot ? "<dot/>" : ""}` +
          (e.acc ? `<accidental>${e.acc === "♯" ? "sharp" : e.acc === "♭" ? "flat" : "natural"}</accidental>` : "") +
          `<notations>${tied}<technical><string>${nStr - n.str}</string><fret>${n.fret}</fret></technical></notations></note>\n`;
      });
      x += `    </measure>\n`;
    });
    return x + "  </part>\n</score-partwise>\n";
  }

  function textTab() {
    const { bars, M } = sc.model, nStr = sc.cfg.strings, tun = TUNINGS[nStr];
    const names = tun.map(m => ({ 23: "B", 28: "E", 33: "A", 38: "D", 43: "G" })[m]);
    let out = ((sc.job.meta && sc.job.meta.title) || "Basso") + "\n" +
      "Basso " + nStr + " corde (" + names.join(" ") + ") · ≈ " + Math.round(sc.grid.bpm) + " BPM · " + sc.grid.bpb + "/4\n" +
      "Trascrizione automatica: da verificare a orecchio. Ogni trattino = 1/16. * = un'ottava sopra l'originale.\n\n";
    const perLine = 4;
    for (let i = 0; i < bars.length; i += perLine) {
      const group = bars.slice(i, i + perLine), rows = tun.map(() => "");
      let header = " ";
      group.forEach(b => {
        const firsts = b.ev.filter(e => e.type === "n" && e.first);
        const wide = firsts.some((e, k) => String(e.n.fret).length > 1 && firsts[k + 1] && firsts[k + 1].s - e.s === 1);
        const cw = wide ? 3 : 2, cells = tun.map(() => new Array(M).fill("-".repeat(cw)));
        firsts.forEach(e => { const f = String(e.n.fret) + (e.n.oct ? "*" : ""); cells[e.n.str][e.s] = f.padEnd(cw, "-"); });
        tun.forEach((_, s) => { rows[s] += "|" + cells[s].join(""); });
        header += String(b.i + 1).padEnd(M * cw + 1);
      });
      out += header.trimEnd() + "\n";
      for (let s = nStr - 1; s >= 0; s--) out += names[s] + rows[s] + "|\n";
      out += "\n";
    }
    return out;
  }
  $("scXml").onclick = () => { if (sc && sc.model) download(fileBase() + ".musicxml", musicXml(), "application/vnd.recordare.musicxml+xml"); };
  $("scTxt").onclick = () => { if (sc && sc.model) download(fileBase() + ".txt", textTab(), "text/plain;charset=utf-8"); };


  /* ================= Suona e confronta =================
     Registra il tuo strumento mentre suonano le tracce (dalla battuta "da", con una battuta di
     attacco), ne fa riconoscere le note al server e le confronta con lo spartito.
     Tempi: ogni blocco registrato porta il suo istante sul clock audio; lo traduciamo in tempo
     delle tracce togliendo la latenza di ingresso e di uscita (quello che senti esce dopo
     outputLatency, quello che suoni arriva dopo la latenza d'ingresso). */
  let take = null, pc = null;
  const barStartQ = b => sc.model.b0 * 4 + b * sc.model.M;
  const barTime = b => timeOf(sc.grid, barStartQ(b) / 4);
  const barOfNote = n => Math.floor((n.q - sc.model.b0 * 4) / sc.model.M);

  async function pcDevices(ask) {
    try {
      if (ask) { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); }
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default");
      const sel = $("pcDev"), cur = sel.value;
      sel.innerHTML = '<option value="">Ingresso predefinito</option>';
      devs.forEach((d, i) => { const o = document.createElement("option"); o.value = d.deviceId; o.textContent = d.label || "Ingresso " + (i + 1); sel.appendChild(o); });
      if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    } catch (e) { $("pcMsg").textContent = "Impossibile elencare gli ingressi: " + e.message; }
  }
  $("pcDevRefresh").onclick = () => pcDevices(true);

  function pcRange() {
    const nb = sc.model.bars.length;
    let a = Math.max(1, Math.min(nb, +$("pcFrom").value || 1)), b = Math.max(a, Math.min(nb, +$("pcTo").value || a));
    $("pcFrom").value = a; $("pcTo").value = b;
    return { from: a - 1, to: b - 1, A: barTime(a - 1), B: barTime(b) };
  }

  $("pcGo").onclick = () => pc ? pcStop("fermata da te") : pcStart();
  async function pcStart() {
    if (!sc || !sc.model || !mix || mix.job.id !== sc.job.id) { $("pcMsg").textContent = "Apri il mixer di questa separazione."; return; }
    const c = audio();
    try {
      await ensureWorklet();
      const a = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      if ($("pcDev").value) a.deviceId = { exact: $("pcDev").value };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: a });
      const tr = stream.getAudioTracks()[0], s = tr && tr.getSettings ? tr.getSettings() : {};
      const lat = (typeof s.latency === "number" ? s.latency : 0.01) + (c.outputLatency || 0) + (c.baseLatency || 0);
      const src = c.createMediaStreamSource(stream), node = new AudioWorkletNode(c, "rec"), mute = c.createGain();
      mute.gain.value = 0; src.connect(node).connect(mute).connect(c.destination);
      const R = pcRange(), rate = +$("pcRate").value;
      if (mix.follow) setFollow(false);
      const bass = mix.stems.find(x => x.name === "bass");
      const r = pc = { stream, src, node, mute, lat, rate, R, chunks: [], map: [], lvl: 0, peak: 0, sr: c.sampleRate,
        bassWasMuted: bass ? bass.muted : false, bassWasSolo: bass ? bass.solo : false };
      if (bass && $("pcMuteBass").checked) { bass.muted = true; bass.solo = false; applyGains(); }
      mix.loop = false; renderMixAB();
      $("mixRate").value = String(rate); mix.stems.forEach(x => { x.el.playbackRate = rate; });
      // battuta di attacco: la prima battuta prima di quelle scelte; se non c'è spazio (inizio del
      // brano) la sostituiamo con i click del metronomo
      const barLen = barTime(R.from + 1) - barTime(R.from), start = Math.max(0, R.from > 0 ? barTime(R.from - 1) : R.A - barLen);
      const beats = Math.max(2, Math.round(sc.model.M / 4)), lead = (R.A - start) / rate, beatReal = barLen / beats / rate;
      let wait = 0;
      if (lead < barLen / rate * 0.75) {
        const t0 = c.currentTime + 0.15;
        for (let k = 0; k < beats; k++) pcClick(t0 + k * beatReal, k === 0);
        wait = Math.max(0, t0 + beats * beatReal - lead - c.currentTime);
      }
      mixSeekTo(start);
      r.timer = setTimeout(() => { if (pc === r) { mix.stems.forEach(x => x.el.play().catch(() => {})); r.started = performance.now(); } }, wait * 1000);
      r.started = performance.now() + wait * 1000; r.start0 = start;
      node.port.onmessage = ev => {
        if (pc !== r) return;
        const { t, d } = ev.data;
        let pk = 0; for (let i = 0; i < d.length; i += 4) { const v = Math.abs(d[i]); if (v > pk) pk = v; }
        r.lvl = Math.max(pk, r.lvl * 0.85);
        const m = mix && mix.master;
        if (!m || m.paused) { if (performance.now() - r.started > 1500) pcStop("le tracce si sono fermate"); return; }
        if (!r.chunks.length && m.currentTime < r.start0 + 0.05) return;     // le tracce non sono ancora partite
        const st = m.currentTime + ((t - r.lat) - ctx.currentTime) * r.rate;   // tempo-traccia del primo campione
        const k = r.chunks.length;
        if (k && Math.abs(st - (r.map[0] + k * CHUNK / r.sr * r.rate)) > 0.3) { pcStop("le tracce sono state spostate"); return; }
        r.chunks.push(d); r.map.push(st); r.peak = Math.max(r.peak, pk);
        if (st > R.B + 0.4) pcStop(null);
      };
      $("pcGo").textContent = "■ Ferma"; $("pcGo").classList.add("rec");
      $("pcMsg").textContent = "Battuta di attacco… poi suona dalla battuta " + (R.from + 1) + " alla " + (R.to + 1) + ".";
    } catch (e) { pc = null; $("pcMsg").textContent = "Ingresso non disponibile: " + e.message; }
  }
  setInterval(() => { if (pc) $("pcLvl").style.width = lvlPct(pc.lvl); }, 120);
  function pcClick(time, accent) {
    const c = audio(), o = c.createOscillator(), g = c.createGain();
    o.frequency.value = accent ? 1760 : 1100;
    g.gain.setValueAtTime(0, time); g.gain.linearRampToValueAtTime(accent ? 0.5 : 0.3, time + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    o.connect(g).connect(c.destination); o.start(time); o.stop(time + 0.06);
  }

  async function pcStop(why) {
    const r = pc; if (!r) return;
    pc = null; clearTimeout(r.timer);
    try { r.src.disconnect(); r.node.disconnect(); r.mute.disconnect(); } catch (e) {}
    r.stream.getTracks().forEach(t => t.stop());
    $("pcGo").textContent = "● Suona e registra"; $("pcGo").classList.remove("rec"); $("pcLvl").style.width = "0";
    if (mix) {
      mix.stems.forEach(x => x.el.pause());
      const bass = mix.stems.find(x => x.name === "bass");
      if (bass) { bass.muted = r.bassWasMuted; bass.solo = r.bassWasSolo; applyGains(); }
    }
    const n = r.chunks.length * CHUNK;
    if (n / r.sr < 2) { $("pcMsg").textContent = "Registrazione troppo breve" + (why ? " (" + why + ")" : "") + "."; return; }
    if (r.peak < 0.003) { $("pcMsg").textContent = "Non ho sentito il tuo strumento: controlla l'ingresso e il volume."; return; }
    // tempo-traccia del campione 0: mediana dei blocchi (il tempo del lettore audio ha piccoli sobbalzi)
    const a0 = median(r.map.map((s, k) => s - k * CHUNK / r.sr * r.rate));
    const x = new Float32Array(n); r.chunks.forEach((d, k) => x.set(d, k * CHUNK));
    $("pcMsg").textContent = (why ? "Registrazione " + why + ". " : "") + "Riconosco le note che hai suonato…";
    try {
      const out = await Local.transcribe(x.slice(), r.sr);
      take = { jobId: sc.job.id, R: r.R, rate: r.rate, a0, x, sr: r.sr, peak: r.peak,
        notes: out.notes.filter(u => u.rel > -15).map(u => ({ t: a0 + u.t * r.rate, d: u.d * r.rate, midi: u.midi })) };
      $("pcMsg").textContent = r.peak < 0.03 ? "Livello d'ingresso basso: alza il volume per un riconoscimento più sicuro." : "";
      compare();
    } catch (e) { $("pcMsg").textContent = "Analisi non riuscita: " + e.message; }
  }

  /* ---------- confronto ---------- */
  function compare() {
    if (!take || !sc || !sc.notes) return;
    const { A, B, from, to } = take.R;
    const ref = sc.notes.filter(n => n.t >= A - 0.04 && n.t < B - 0.04);
    const usr = take.notes.filter(u => u.t >= A - 0.2 && u.t < B + 0.1);
    // scarto sistematico: mediana degli scarti tra note vicine (latenza non misurata o tua tendenza)
    const near = [];
    usr.forEach(u => { let best = null; ref.forEach(r => { const d = u.t - r.t; if (Math.abs(d) < 0.12 && (best == null || Math.abs(d) < Math.abs(best))) best = d; }); if (best != null) near.push(best); });
    const off = near.length >= 4 ? median(near) : 0;
    // allineamento delle due sequenze (programmazione dinamica): coppia = stessa zona di tempo,
    // costo più basso se la nota è la stessa; nota saltata o in più = costo 1
    const n = ref.length, m = usr.length, W = 0.16;
    const cost = (i, j) => { const dt = usr[j].t - off - ref[i].t; if (Math.abs(dt) > W) return Infinity;
      const dp = usr[j].midi - ref[i].midi; return 0.6 * Math.abs(dt) / W + (dp === 0 ? 0 : dp % 12 === 0 ? 0.35 : 0.8); };
    const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1)), Bk = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
    for (let i = 1; i <= n; i++) { D[i][0] = i; Bk[i][0] = 1; }
    for (let j = 1; j <= m; j++) { D[0][j] = j; Bk[0][j] = 2; }
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
      const c0 = D[i - 1][j - 1] + cost(i - 1, j - 1), c1 = D[i - 1][j] + 1, c2 = D[i][j - 1] + 1;
      if (c0 <= c1 && c0 <= c2) { D[i][j] = c0; Bk[i][j] = 0; } else if (c1 <= c2) { D[i][j] = c1; Bk[i][j] = 1; } else { D[i][j] = c2; Bk[i][j] = 2; }
    }
    const pairs = new Map(); let extra = [];
    for (let i = n, j = m; i > 0 || j > 0;) {
      const b = Bk[i][j];
      if (b === 0) { pairs.set(i - 1, j - 1); i--; j--; } else if (b === 1) i--; else { extra.push(usr[j - 1]); j--; }
    }
    extra = extra.filter(u => u.d > 0.05);
    const res = {}, items = [];
    ref.forEach((r, i) => {
      const j = pairs.get(i), u = j != null ? usr[j] : null;
      // note dello spartito brevissime o incerte (spesso abbellimenti o errori della trascrizione):
      // se non le suoni non le contiamo come errore
      let st = r.d < 0.07 || r.weak ? "skip" : "miss", dt = null, dtRaw = null;
      // stessa nota ribattuta subito dopo: se una tua nota uguale suona sopra il suo attacco,
      // il riconoscimento non sa dire se l'hai ribattuta: non la valutiamo
      if (!u && usr.some(v => v.midi === r.midi && v.t - off < r.t - 0.03 && v.t - off + v.d > r.t + 0.02)) st = "skip";
      if (u) {
        dtRaw = (u.t - r.t) * 1000; dt = dtRaw - off * 1000;
        st = u.midi === r.midi ? (Math.abs(dt) <= 45 ? "ok" : "time") : (u.midi - r.midi) % 12 === 0 ? "oct" : "wrong";
      }
      const it = { r, u, st, dt, dtRaw, bar: barOfNote(r), pos: ((r.q % 4) + 4) % 4 };
      res[r.id] = it; items.push(it);
    });
    take.res = res; take.items = items; take.extra = extra; take.off = off * 1000;
    showResults(); applyResults();
  }

  function showResults() {
    const it = take.items.filter(x => x.st !== "skip"), N = it.length || 1, cnt = s => it.filter(x => x.st === s).length;
    const ok = cnt("ok"), time = cnt("time"), oct = cnt("oct"), wrong = cnt("wrong"), miss = cnt("miss");
    const timed = it.filter(x => x.dt != null && (x.st === "ok" || x.st === "time" || x.st === "oct"));
    const sd = timed.length > 2 ? Math.sqrt(timed.reduce((a, x) => a + x.dt * x.dt, 0) / timed.length) : 0;
    const pct = Math.round(100 * (ok + time) / N), pctOk = Math.round(100 * ok / N);
    const offMs = Math.round(take.off);
    $("pcResult").hidden = false;
    $("pcSummary").innerHTML = "<b>" + pct + "% note giuste</b> (" + (ok + time) + " su " + it.length + "), " + pctOk + "% anche a tempo<br>" +
      "fuori tempo " + time + " · ottava diversa " + oct + " · sbagliate " + wrong + " · mancate " + miss + " · in più " + take.extra.length + "<br>" +
      "Precisione ritmica ±" + Math.round(sd) + " ms" + (Math.abs(offMs) >= 15 ? " · in media " + Math.abs(offMs) + " ms " + (offMs > 0 ? "in ritardo" : "in anticipo") : "") +
      (take.rate < 1 ? " · a " + String(take.rate).replace(".", ",") + "×" : "");
    // consigli
    const tips = [];
    const byBar = {};
    it.forEach(x => { const b = byBar[x.bar] = byBar[x.bar] || { bar: x.bar, n: 0, err: 0 }; b.n++; if (x.st !== "ok") b.err++; });
    const worst = Object.values(byBar).filter(b => b.err >= 2 && b.err / b.n >= 0.34).sort((a, b) => b.err / b.n - a.err / a.n).slice(0, 2);
    worst.forEach(b => tips.push({ html: "Battuta <b>" + (b.bar + 1) + "</b>: " + b.err + " errori su " + b.n + " note. Mettila in loop più lenta finché non viene pulita.", bar: b.bar }));
    if (Math.abs(offMs) >= 25)
      tips.push({ html: "In media suoni <b>" + Math.abs(offMs) + " ms " + (offMs > 0 ? "in ritardo" : "in anticipo") + "</b>. " +
        (offMs > 0 ? "Se usi cuffie Bluetooth può essere un ritardo del sistema: in quel caso usa cuffie con il filo. Altrimenti anticipa un poco l'attacco." : "Ascolta la cassa e il rullante e aspetta il colpo prima di attaccare.") });
    const posName = ["sui battiti", "sul secondo sedicesimo", "sui levare (a metà battito)", "sull'ultimo sedicesimo"];
    const groups = [0, 2, 1, 3].map(p => ({ p, v: timed.filter(x => x.pos === p).map(x => x.dt) })).filter(g => g.v.length >= 4);
    if (groups.length >= 2) {
      const meanOf = v => v.reduce((a, b) => a + b, 0) / v.length;
      const g = groups.map(x => ({ p: x.p, m: meanOf(x.v) })).sort((a, b) => Math.abs(b.m) - Math.abs(a.m))[0];
      if (Math.abs(g.m) >= 25) tips.push({ html: "Le note " + posName[g.p] + " arrivano <b>" + Math.round(Math.abs(g.m)) + " ms " + (g.m > 0 ? "dopo" : "prima") + "</b> rispetto alle altre: " + (g.m < 0 ? "tendi ad anticiparle, conta i sedicesimi a voce." : "tendi a ritardarle, tieni il polso più sciolto.") });
    }
    if (sd > 35) tips.push({ html: "Il ritmo è irregolare (±" + Math.round(sd) + " ms). Prova a una velocità più bassa con il metronomo, poi risali." });
    const conf = {};
    it.filter(x => x.st === "wrong").forEach(x => { const k = x.r.midi + ">" + x.u.midi; conf[k] = (conf[k] || 0) + 1; });
    Object.entries(conf).sort((a, b) => b[1] - a[1]).slice(0, 2).forEach(([k, c]) => {
      if (c < 2) return;
      const [rm, um] = k.split(">").map(Number), d = um - rm;
      const why = Math.abs(d) <= 2 ? (d > 0 ? "sei " + (d === 1 ? "mezzo tono" : "un tono") + " sopra: il dito va " + (d === 1 ? "un tasto" : "due tasti") + " più verso la paletta." : "sei " + (d === -1 ? "mezzo tono" : "un tono") + " sotto: il dito va " + (d === -1 ? "un tasto" : "due tasti") + " più verso il corpo del basso.")
        : Math.abs(d) === 5 || Math.abs(d) === 7 ? "probabilmente stesso tasto ma corda sbagliata." : "controlla la posizione sulla tastiera.";
      tips.push({ html: "Hai suonato <b>" + nameIt(um) + "</b> invece di <b>" + nameIt(rm) + "</b> " + c + " volte: " + why });
    });
    if (oct >= 2) tips.push({ html: oct + " note all'ottava diversa: la nota è giusta, ma nell'originale è " + (it.filter(x => x.st === "oct" && x.u.midi > x.r.midi).length >= oct / 2 ? "più grave." : "più acuta.") });
    const missed = it.filter(x => x.st === "miss");
    if (missed.length >= 3) {
      const fast = missed.filter(x => x.r.len <= 1).length;
      tips.push({ html: "Hai saltato " + missed.length + " note" + (fast >= missed.length / 2 ? ", soprattutto i sedicesimi: rallenta quei passaggi." : ".") });
    }
    if (take.extra.length >= 3) tips.push({ html: take.extra.length + " note in più: forse corde che risuonano. Smorza le corde che non suoni con la mano sinistra o con il pollice destro." });
    if (!tips.length || (pctOk >= 90 && sd <= 30)) tips.push({ html: pctOk >= 90 ? (take.rate < 1 ? "Ottimo! Prova a una velocità più alta." : "Ottimo! Passa alle battute successive.") : "Buona base: ripeti il passaggio e guarda le note colorate." });
    const ul = $("pcTips"); ul.innerHTML = "";
    tips.slice(0, 5).forEach(t => {
      const li = document.createElement("li"); li.innerHTML = t.html;
      if (t.bar != null) { const b = document.createElement("button"); b.textContent = "Loop a 0,75×"; b.onclick = () => loopBars(t.bar, t.bar, 0.75); li.appendChild(b); }
      ul.appendChild(li);
    });
    // storico dei tentativi
    const key = "takes:" + sc.job.id, hist = JSON.parse(localStorage.getItem(key) || "[]");
    if (!take.saved) { hist.push({ at: Date.now(), from: take.R.from + 1, to: take.R.to + 1, rate: take.rate, pct, pctOk, sd: Math.round(sd) }); take.saved = true;
      localStorage.setItem(key, JSON.stringify(hist.slice(-50))); }
    const same = hist.filter(h => h.from === take.R.from + 1 && h.to === take.R.to + 1).slice(-6);
    $("pcHistory").textContent = same.length > 1 ? "Tentativi su queste battute (note giuste e a tempo): " + same.map(h => h.pctOk + "%" + (h.rate < 1 ? " (" + String(h.rate).replace(".", ",") + "×)" : "")).join(" → ") : "";
  }

  function applyResults() {
    if (!sc || !sc.els) return;
    Object.values(sc.els).forEach(a => a.forEach(e => e.classList.remove("r-ok", "r-time", "r-oct", "r-wrong", "r-miss", "r-skip")));
    if (!take || !take.res) return;
    Object.entries(take.res).forEach(([id, x]) => { (sc.els[id] || []).forEach(e => e.classList.add("r-" + x.st)); });
  }
  function resultText(id) {
    const x = take && take.res && take.res[id];
    if (!x) return "";
    if (x.st === "miss") return " · tu: non l'hai suonata";
    if (x.st === "skip") return " · nota brevissima o incerta: non valutata";
    const when = Math.abs(x.dt) <= 20 ? "a tempo" : Math.round(Math.abs(x.dt)) + " ms " + (x.dt > 0 ? "in ritardo" : "in anticipo");
    return " · tu: " + (x.st === "ok" || x.st === "time" ? "giusta, " : nameIt(x.u.midi) + ", ") + when;
  }
  function loopBars(b0, b1, rate) {
    const A = barTime(b0), B = barTime(b1 + 1);
    mix.A = A; mix.B = B; mix.loop = true; renderMixAB();
    if (rate) { $("mixRate").value = String(rate); mix.stems.forEach(x => { x.el.playbackRate = rate; }); }
    mixSeekTo(A); mix.stems.forEach(x => x.el.play().catch(() => {}));
    $("pcFrom").value = b0 + 1; $("pcTo").value = b1 + 1; if (rate) $("pcRate").value = String(rate);
  }
  $("pcClear").onclick = () => { take = null; applyResults(); $("pcResult").hidden = true; };

  /* riascolto: la tua registrazione insieme alle tracce, allineata come durante la prova */
  let replay = null;
  $("pcReplay").onclick = () => {
    if (!take || !mix) return;
    if (replay) { stopReplay(); return; }
    const c = audio(), buf = c.createBuffer(1, take.x.length, take.sr); buf.copyToChannel(take.x, 0);
    $("mixRate").value = String(take.rate); mix.stems.forEach(x => { x.el.playbackRate = take.rate; });
    const bass = mix.stems.find(x => x.name === "bass"), was = bass ? bass.muted : false;
    if (bass) { bass.muted = true; applyGains(); }
    const S = Math.max(0, take.R.A - 1.5 * (barTime(1) - barTime(0)));
    mixSeekTo(S); mix.stems.forEach(x => x.el.play().catch(() => {}));
    replay = { bass, was, src: null };
    setTimeout(() => {
      if (!replay || mix.master.paused) return;
      const when = c.currentTime + 0.05, stAt = mix.master.currentTime + 0.05 * take.rate;
      const tau = (stAt - take.a0) / take.rate;                       // secondo della registrazione da far partire
      const src = c.createBufferSource(), g = c.createGain(); src.buffer = buf; g.gain.value = 1;
      src.connect(g).connect(mix.bus);
      if (tau >= 0) src.start(when, tau); else src.start(when - tau, 0);
      src.onended = () => { if (replay && replay.src === src) stopReplay(); };
      replay.src = src;
    }, 250);
    $("pcReplay").textContent = "■ Ferma il riascolto";
  };
  function stopReplay() {
    const r = replay; replay = null; if (!r) return;
    try { r.src && r.src.stop(); } catch (e) {}
    mix && mix.stems.forEach(x => x.el.pause());
    if (r.bass) { r.bass.muted = r.was; applyGains(); }
    $("pcReplay").textContent = "▶︎ Riascolta la tua parte con le tracce";
  }
  setInterval(() => { if (replay && replay.src && mix && mix.master.paused) stopReplay(); }, 300);

  /* ---------- play / pausa sullo spartito ---------- */
  const scMixOk = () => sc && sc.model && mix && mix.job.id === sc.job.id;
  const scNow = () => mix.follow && player && ready ? videoTime() - mix.job.meta.v0 : mix.master.currentTime;
  const scIsPlaying = () => mix.follow ? playing : !mix.master.paused;
  // +30 ms: dopo un salto il lettore si ferma un soffio prima dell'inizio della battuta
  const barAt = t => Math.max(0, Math.min(sc.model.bars.length - 1, Math.floor((posOf(sc.grid, t + 0.03) * 4 - barStartQ(0)) / sc.model.M)));
  function scNoMix() { $("scoreMsg").textContent = "Riapri il mixer di questa separazione per ascoltare."; }
  function scToggle() {
    if (!scMixOk()) return scNoMix();
    if (pc) return pcStop("fermata da te");
    if (replay) return stopReplay();
    $("scoreMsg").textContent = "";
    $("mixPlay").click();                      // stessa logica del mixer (anche agganciato al video)
  }
  function scGoBar(b) {
    if (!scMixOk() || pc) return scMixOk() ? null : scNoMix();
    b = Math.max(0, Math.min(sc.model.bars.length - 1, b));
    const t = Math.max(0, barTime(b));
    if (mix.follow) player.seekTo(mix.job.meta.v0 + t, true); else mixSeekTo(t);
    if (mix.loop && mix.A != null && mix.B != null && (t < mix.A || t >= mix.B)) { mix.loop = false; renderMixAB(); }
  }
  $("scPlayPause").onclick = scToggle;
  $("scPrevBar").onclick = () => {
    if (!scMixOk()) return scNoMix();
    const now = scNow(), b = barAt(now);
    scGoBar(now - barTime(b) > 0.4 ? b : b - 1);
  };
  $("scNextBar").onclick = () => { if (!scMixOk()) return scNoMix(); scGoBar(barAt(scNow()) + 1); };
  // barra spaziatrice = play/pausa quando lo spartito è aperto (non mentre scrivi in un campo)
  document.addEventListener("keydown", e => {
    if (e.code !== "Space" || e.repeat || !sc || $("scoreCard").hidden) return;
    const tg = e.target, tag = tg && tg.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (tg && tg.isContentEditable)) return;
    e.preventDefault(); scToggle();
  });
  document.addEventListener("keyup", e => {     // evita che lo spazio "clicchi" anche il pulsante col focus
    if (e.code === "Space" && sc && !$("scoreCard").hidden && e.target && e.target.tagName === "BUTTON") e.preventDefault();
  });
  setInterval(() => {
    if (!sc || $("scoreCard").hidden) return;
    if (!scMixOk()) { $("scPlayPause").textContent = "▶︎"; $("scPos").textContent = ""; return; }
    const on = scIsPlaying() || !!pc;
    $("scPlayPause").textContent = on ? "❚❚" : "▶︎";
    const now = Math.max(0, scNow());
    $("scPos").textContent = "Battuta " + (barAt(now) + 1) + " / " + sc.model.bars.length + " · " + fmtMin(now);
  }, 100);

  window.__score = { get sc() { return sc; }, get take() { return take; }, set take(v) { take = v; }, musicXml, textTab, build, compare, pcStop, barAt, barTime };   // per i test
})();
