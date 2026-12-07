// Course QA: every word/sentence clip should pass against itself; a lesson's other words should mostly fail.
import fs from 'fs'; import { execFileSync } from 'child_process'; import ort from 'onnxruntime-node';
import { prepare, normalize, assess } from '../app/js/scorer.js'; import { modelPath } from './model-path.mjs'; import { UNITS } from '../app/js/course.js';
const ROOT = new URL('..', import.meta.url).pathname; const sess = await ort.InferenceSession.create(modelPath());
const noise = 'anoisesrc=r=16000:a=0.002:c=pink';
async function post(f) {
  const raw = execFileSync('ffmpeg', ['-loglevel','quiet','-f','lavfi','-t','0.3','-i',noise,'-f','lavfi','-t','0.3','-i',noise,'-i',f,'-filter_complex','[2]aresample=16000[s];[0][s][1]concat=n=3:v=0:a=1','-ar','16000','-ac','1','-f','f32le','-'], { maxBuffer: 1e8 });
  const a = normalize(new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)));
  const o = await sess.run({ audio: new ort.Tensor('float32', a, [1, a.length]) }); return prepare(o.logprobs.data, o.logprobs.dims[1], o.logprobs.dims[2]); }
const lv = process.argv[2] || 'normal'; const stats = { self: {}, other: {} }; const bad = [];
const inc = (o, k) => o[k] = (o[k] || 0) + 1;
for (const u of UNITS) for (const l of u.lessons) {
  if (l.kind === 'sentences') { for (const it of l.items) { const r = assess(await post(`${ROOT}app/audio/sent/${it.id}.mp3`), it, lv); inc(stats.self, 'sent_' + r.level); if (r.level === 'retry') bad.push(`${it.sentence} -> ${r.words.filter(w=>!w.ok).map(w=>w.text).join(',')}`); } continue; }
  const Ps = {}; for (const it of l.items) Ps[it.slug] = await post(`${ROOT}app/audio/words/${it.slug}.mp3`);
  for (const it of l.items) {
    const r = assess(Ps[it.slug], it, lv); inc(stats.self, r.level);
    if (r.level === 'retry' || r.level === 'silent') bad.push(`${r.level} ${l.id} ${it.text}: ${r.per.filter(p=>!p.ok).map(p=>`${p.phone}->${p.heard}(${p.margin.toFixed(1)})`).join(' ')} heard=${r.heard.join(' ')}`);
    for (const o of l.items) if (o !== it) inc(stats.other, assess(Ps[o.slug], it, lv).level);
  }
}
console.log('strictness', lv); console.log('correct reading ->', stats.self); console.log('different word read ->', stats.other);
console.log('rejected correct readings:\n  ' + bad.join('\n  '));
