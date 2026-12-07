// Background worker: loads the phoneme model and scores recordings, so the UI never freezes.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { prepare, normalize, assess, greedy } from './scorer.js';

// Where the model comes from: the app's own copy if it is hosted with it, otherwise a pinned
// revision on Hugging Face (Apache-2.0, an int8 export of Peacockery/hubert-base-phoneme-en).
const LOCAL = ['../model/phoneme.onnx.part0', '../model/phoneme.onnx.part1', '../model/phoneme.onnx.part2'].map(u => new URL(u, import.meta.url).href);
const REMOTE = ['https://huggingface.co/ozanmrcan/hubert-base-phoneme-en-onnx-int8/resolve/76832aa3a11bbca55a2124575f6ebf28072b31f0/phoneme.onnx'];
const MODEL_BYTES = 121931851;
const MODEL_CACHE = 'phonics-model-v1';
let session = null;

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

async function fetchPart(abs, onBytes) {
  const cache = await caches.open(MODEL_CACHE);
  let res = await cache.match(abs);
  if (res) { const b = await res.arrayBuffer(); onBytes(b.byteLength); return b; }
  res = await fetch(abs, { cache: 'no-cache' });
  if (!res.ok) throw Object.assign(new Error(`download failed (${res.status})`), { status: res.status });
  // stream so we can report progress
  const reader = res.body.getReader(); const chunks = []; let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); n += value.length; onBytes(value.length); }
  const buf = new Uint8Array(n); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
  await cache.put(abs, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }));
  return buf.buffer;
}
async function cachedSource() {
  const cache = await caches.open(MODEL_CACHE);
  for (const src of [LOCAL, REMOTE]) if ((await Promise.all(src.map(u => cache.match(u)))).every(Boolean)) return src;
  return null;
}
async function hostedLocally() {
  try { const r = await fetch(LOCAL[0], { method: 'HEAD', cache: 'no-cache' }); return r.ok; } catch { return false; }
}

async function load() {
  if (session) return;
  const src = (await cachedSource()) || ((await hostedLocally()) ? LOCAL : REMOTE);
  let got = 0; const parts = [];
  for (const u of src) parts.push(await fetchPart(u, b => { got += b; postMessage({ type: 'progress', value: Math.min(1, got / MODEL_BYTES) }); }));
  const total = parts.reduce((s, p) => s + p.byteLength, 0);
  if (total !== MODEL_BYTES) { await caches.delete(MODEL_CACHE); throw new Error('model download was incomplete — please try again'); }
  const model = new Uint8Array(total);
  let o = 0; for (const p of parts) { model.set(new Uint8Array(p), o); o += p.byteLength; }
  postMessage({ type: 'progress', value: 1, stage: 'starting' });
  session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  // warm up so the first real attempt is quick
  await session.run({ audio: new ort.Tensor('float32', new Float32Array(16000), [1, 16000]) });
}

async function posteriors(audio16k) {
  const x = normalize(audio16k);
  const out = await session.run({ audio: new ort.Tensor('float32', x, [1, x.length]) });
  const t = out.logprobs; return prepare(t.data, t.dims[1], t.dims[2]);
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === 'load') { await load(); postMessage({ id, type: 'ready' }); }
    else if (type === 'isCached') {
      postMessage({ id, type: 'result', value: !!(await cachedSource()) });
    }
    else if (type === 'assess') {
      await load(); const t0 = performance.now();
      const P = await posteriors(e.data.audio);
      const r = assess(P, e.data.item, e.data.strictness);
      postMessage({ id, type: 'result', value: { ...r, ms: Math.round(performance.now() - t0) } });
    }
    else if (type === 'heard') { await load(); postMessage({ id, type: 'result', value: greedy(await posteriors(e.data.audio)) }); }
    else if (type === 'forget') { await caches.delete(MODEL_CACHE); session = null; postMessage({ id, type: 'result', value: true }); }
  } catch (err) { postMessage({ id, type: 'error', error: String(err && err.message || err) }); }
};
