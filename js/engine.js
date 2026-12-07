// Audio engine: playback of clips, microphone recording with automatic start/stop,
// and a small client for the listening worker.

// ---------- shared AudioContext (must be unlocked by a tap on iOS) ----------
let ctx = null;
export function audioCtx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  return ctx;
}
function setSession(type) { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {} }

// ---------- parent voice recordings (IndexedDB) ----------
const DB = 'phonics-db';
function idb() {
  return new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('voice'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
export async function voiceGet(key) { const db = await idb(); return new Promise(r => { const q = db.transaction('voice').objectStore('voice').get(key); q.onsuccess = () => r(q.result || null); q.onerror = () => r(null); }); }
export async function voicePut(key, blob) { const db = await idb(); return new Promise(r => { const t = db.transaction('voice', 'readwrite'); blob ? t.objectStore('voice').put(blob, key) : t.objectStore('voice').delete(key); t.oncomplete = () => r(); }); }
export async function voiceKeys() { const db = await idb(); return new Promise(r => { const q = db.transaction('voice').objectStore('voice').getAllKeys(); q.onsuccess = () => r(q.result); q.onerror = () => r([]); }); }

// ---------- playback ----------
const buffers = new Map();
let current = null, playToken = 0;
async function getBuffer(url) {
  if (buffers.has(url)) return buffers.get(url);
  const p = (async () => {
    let data;
    if (url.startsWith('voice:')) { const b = await voiceGet(url.slice(6)); if (!b) throw new Error('no voice'); data = await b.arrayBuffer(); }
    else { const r = await fetch(url); if (!r.ok) throw new Error('missing ' + url); data = await r.arrayBuffer(); }
    return await new Promise((res, rej) => audioCtx().decodeAudioData(data, res, rej));
  })();
  buffers.set(url, p); p.catch(() => buffers.delete(url));
  return p;
}
export function forgetBuffer(url) { buffers.delete(url); }
export function stopAudio() { playToken++; if (current) { try { current.stop(); } catch {} current = null; } }

// Plays clips one after another. Items: url string, or {pause: ms}. Resolves when done (or interrupted).
export async function play(...items) {
  stopAudio(); const token = ++playToken; setSession('playback');
  const c = audioCtx();
  for (const it of items.flat()) {
    if (token !== playToken) return false;
    if (!it) continue;
    if (it.pause) { await new Promise(r => setTimeout(r, it.pause)); continue; }
    let buf; try { buf = await getBuffer(it); } catch (e) { console.warn(e); continue; }
    if (token !== playToken) return false;
    await new Promise(res => { const s = c.createBufferSource(); s.buffer = buf; s.connect(c.destination); s.onended = res; current = s; s.start(); });
  }
  return token === playToken;
}
export function preload(urls) { for (const u of urls) getBuffer(u).catch(() => {}); }

// ---------- microphone ----------
// Records until the child stops talking. Returns { audio: Float32Array @16k, voiced: bool }.
// onLevel(0..1) is called ~30x/s for the mic animation; signal aborts.
export async function record({ maxMs = 5000, tailMs = 800, waitMs = 6000, onLevel, onSpeech, signal } = {}) {
  stopAudio(); setSession('play-and-record');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const c = audioCtx(); const rate = c.sampleRate;
  const src = c.createMediaStreamSource(stream);
  const chunks = []; let total = 0;
  const frame = Math.round(rate * 0.02); // 20 ms frames for voice detection
  let floor = 0.003, voicedFrames = 0, speechStart = -1, lastVoice = -1, framesSeen = 0, pending = new Float32Array(0), peak = 0;
  let node, done;
  const finished = new Promise(r => (done = r));
  const onSamples = (data) => {
    chunks.push(data); total += data.length;
    // voice activity, 20 ms at a time
    const buf = new Float32Array(pending.length + data.length); buf.set(pending); buf.set(data, pending.length);
    let o = 0;
    for (; o + frame <= buf.length; o += frame) {
      let e = 0; for (let i = o; i < o + frame; i++) e += buf[i] * buf[i];
      const rms = Math.sqrt(e / frame); framesSeen++;
      // background noise level: learnt from the first 200 ms (capped, in case the child talks straight away), then slowly
      if (speechStart < 0) { if (framesSeen <= 10) floor = framesSeen === 1 ? Math.min(rms, 0.02) : Math.min(0.02, floor * 0.8 + rms * 0.2); else if (rms < floor * 2) floor = floor * 0.95 + rms * 0.05; }
      const thr = Math.max(0.01, floor * 3.5);
      const t = framesSeen * 20;
      if (rms > thr) { voicedFrames++; if (voicedFrames >= 3 && speechStart < 0) { speechStart = t - 60; onSpeech && onSpeech(); } lastVoice = t; }
      peak = Math.max(peak * 0.85, rms);
      onLevel && onLevel(Math.min(1, peak / 0.15));
      if (speechStart >= 0 && t - lastVoice > tailMs) return done('end');
      if (speechStart >= 0 && t - speechStart > maxMs) return done('max');
      if (speechStart < 0 && t > waitMs) return done('timeout');
    }
    pending = buf.slice(o);
  };
  if (c.audioWorklet && window.AudioWorkletNode) {
    const code = `class R extends AudioWorkletProcessor{process(i){const ch=i[0]&&i[0][0];if(ch)this.port.postMessage(ch.slice(0));return true}}registerProcessor('rec',R)`;
    if (!audioCtx._worklet) audioCtx._worklet = c.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'application/javascript' })));
    await audioCtx._worklet;
    node = new AudioWorkletNode(c, 'rec'); node.port.onmessage = e => onSamples(e.data);
    src.connect(node);
  } else {
    node = c.createScriptProcessor(2048, 1, 1); node.onaudioprocess = e => onSamples(new Float32Array(e.inputBuffer.getChannelData(0)));
    src.connect(node); node.connect(c.destination);
  }
  const abort = () => done('abort'); signal && signal.addEventListener('abort', abort);
  const why = await finished;
  signal && signal.removeEventListener('abort', abort);
  try { src.disconnect(); node.disconnect(); } catch {}
  stream.getTracks().forEach(t => t.stop()); setSession('playback');
  onLevel && onLevel(0);
  if (why === 'abort') return { aborted: true };
  // keep 300 ms before the speech and 300 ms after it
  const all = new Float32Array(total); let o = 0; for (const ch of chunks) { all.set(ch, o); o += ch.length; }
  const voiced = speechStart >= 0 && voicedFrames >= 5;
  const a = voiced ? Math.max(0, Math.round((speechStart - 20 - 300) / 1000 * rate)) : 0;
  const b = voiced ? Math.min(all.length, Math.round((lastVoice + 300) / 1000 * rate)) : all.length;
  const clip = all.slice(a, b);
  return { audio: await resample(clip, rate, 16000), voiced, why };
}

async function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.max(1, Math.round(x.length * to / from));
  try {
    const off = new OfflineAudioContext(1, n, to);
    const b = off.createBuffer(1, x.length, from); b.copyToChannel(x, 0);
    const s = off.createBufferSource(); s.buffer = b; s.connect(off.destination); s.start();
    return (await off.startRendering()).getChannelData(0).slice();
  } catch { // simple fallback: average then pick
    const out = new Float32Array(n), r = from / to;
    for (let i = 0; i < n; i++) { const s = Math.floor(i * r), e = Math.min(x.length, Math.floor((i + 1) * r)); let v = 0; for (let j = s; j < e; j++) v += x[j]; out[i] = v / Math.max(1, e - s); }
    return out;
  }
}

// 16 kHz float -> WAV blob (for parent voice recordings)
export function toWav(x, rate = 16000) {
  const b = new ArrayBuffer(44 + x.length * 2), v = new DataView(b);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + x.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, x.length * 2, true);
  let m = 0; for (const s of x) m = Math.max(m, Math.abs(s)); const g = m > 0 ? 0.9 / m : 1;
  for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i] * g)) * 32767, true);
  return new Blob([b], { type: 'audio/wav' });
}

// ---------- listening worker client ----------
export class Listener {
  constructor() { this.w = null; this.n = 0; this.wait = new Map(); this.onProgress = null; this.ready = false; this.failed = null; }
  start() {
    if (this.w) return;
    this.w = new Worker(new URL('./listener-worker.js', import.meta.url), { type: 'module' });
    this.w.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') { this.onProgress && this.onProgress(m.value, m.stage); return; }
      const p = this.wait.get(m.id); if (!p) return; this.wait.delete(m.id);
      m.type === 'error' ? p.rej(new Error(m.error)) : p.res(m.value);
    };
    this.w.onerror = e => { this.failed = e.message || 'worker error'; for (const p of this.wait.values()) p.rej(new Error(this.failed)); this.wait.clear(); };
  }
  call(msg, transfer) { this.start(); const id = ++this.n; return new Promise((res, rej) => { this.wait.set(id, { res, rej }); this.w.postMessage({ ...msg, id }, transfer || []); }); }
  async load() { if (this.ready) return; if (!this._loading) this._loading = this.call({ type: 'load' }).then(() => { this.ready = true; }).catch(e => { this._loading = null; this.failed = e.message; throw e; }); return this._loading; }
  isCached() { return this.call({ type: 'isCached' }); }
  assess(audio, item, strictness) { return this.call({ type: 'assess', audio, item, strictness }); }
  heard(audio) { return this.call({ type: 'heard', audio }); }
  forget() { this.ready = false; this._loading = null; return this.call({ type: 'forget' }); }
}
