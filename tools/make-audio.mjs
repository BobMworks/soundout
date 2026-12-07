// Makes every audio clip the app plays, into app/audio/.
//   words/<slug>.mp3      each word (slightly slow, clear)
//   sent/<id>.mp3         sentences
//   phr/<id>.mp3          praise and instructions
//   snd/<id>.mp3          isolated letter sounds
// Usage: PIPER_PY=/path/to/venv/bin/python VOICE=/path/to/en_US-amy-medium.onnx node tools/make-audio.mjs
import fs from 'fs'; import { execFileSync } from 'child_process';
import ort from 'onnxruntime-node';
import { dictionary as CMU } from 'cmu-pronouncing-dictionary';
import { prepare, align, normalize } from '../app/js/scorer.js';
import { modelPath } from './model-path.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = ROOT + 'app/audio/', TMP = ROOT + 'tools/.tmp/';
const list = JSON.parse(fs.readFileSync(ROOT + 'tools/audio-list.json', 'utf8'));
for (const d of ['words', 'sent', 'phr', 'snd']) fs.mkdirSync(OUT + d, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });
const slug = w => w.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// How each letter sound is made. cut: [source word, first phone (negative = from end), count, tempo]
// say: plain TTS text. Stops (b, d, t...) can't be held, so they're said with a tiny "uh", as teachers do.
const SND = {
  s: { cut: ['bus', -1, 1, 0.55] }, a: { cut: ['cat', 1, 1, 0.75] }, t: { say: 'tuh' }, p: { say: 'puh' },
  i: { cut: ['pit', 1, 1, 0.75] }, n: { cut: ['pen', -1, 1, 0.6] }, m: { cut: ['ham', -1, 1, 0.6] }, d: { say: 'duh' },
  g: { say: 'guh' }, o: { cut: ['hot', 1, 1, 0.75] }, c: { say: 'kuh' }, k: { say: 'kuh' }, e: { cut: ['bed', 1, 1, 0.75] },
  u: { cut: ['cup', 1, 1, 0.75] }, r: { cut: ['car', -1, 1, 0.7] }, h: { say: 'huh' }, b: { say: 'buh' },
  f: { cut: ['off', -1, 1, 0.55] }, l: { say: 'lll' }, j: { say: 'juh' }, v: { cut: ['of', -1, 1, 0.6] }, w: { say: 'wuh' },
  x: { cut: ['box', -2, 2, 0.85] }, y: { say: 'yuh' }, z: { cut: ['buzz', -1, 1, 0.55] }, qu: { say: 'kwuh' },
  sh: { cut: ['fish', -1, 1, 0.55] }, ch: { say: 'chuh' }, th: { cut: ['bath', -1, 1, 0.55] }, dh: { cut: ['with', -1, 1, 0.6] },
  ck: { say: 'kuh' }, ng: { cut: ['sing', -1, 1, 0.6] }, wh: { say: 'wuh' },
  a_e: { say: 'A' }, ai: { say: 'A' }, ay: { say: 'A' }, i_e: { say: 'eye' }, igh: { say: 'eye' }, y_i: { say: 'eye' },
  o_e: { say: 'owe' }, oa: { say: 'owe' }, ow_o: { say: 'owe' }, u_e: { say: 'ooh' }, oo: { say: 'ooh' },
  ee: { say: 'ee' }, ea: { say: 'ee' }, oo_u: { cut: ['book', 1, 1, 0.7] }, ar: { say: 'are' }, or: { say: 'or' },
  er: { cut: ['her', -1, 1, 0.8] }, ir: { cut: ['her', -1, 1, 0.8] }, ur: { cut: ['her', -1, 1, 0.8] },
  ou: { cut: ['cow', -1, 1, 0.9] }, ow: { cut: ['cow', -1, 1, 0.9] }, oi: { say: 'oy' }, oy: { say: 'oy' }, aw: { say: 'aw' }, au: { say: 'aw' },
};

// 1) TTS jobs
const jobs = [];
const job = (text, name, ls) => { const out = `${TMP}${name}.wav`; if (!fs.existsSync(out)) jobs.push({ text, out, ls }); return out; };
for (const w of list.words) job(w === 'i' ? 'I.' : w + '.', 'w_' + slug(w), 1.15);
for (const [id, s] of Object.entries(list.sentences)) job(s, 's_' + id, 1.12);
for (const [id, s] of Object.entries(list.phrases)) job(s, 'p_' + id, 1.0);
for (const [id, sp] of Object.entries(SND)) { if (sp.say) job(sp.say + '.', 'say_' + id, 1.2); else job(sp.cut[0] + '.', 'src_' + sp.cut[0], 1.4); }
if (jobs.length) {
  console.log(`speaking ${jobs.length} clips...`);
  execFileSync(process.env.PIPER_PY || 'python3', [ROOT + 'tools/tts.py', process.env.VOICE], { input: JSON.stringify(jobs), stdio: ['pipe', 'inherit', 'inherit'], maxBuffer: 1e8 });
}

// 2) encode: trim silence, even loudness, small mono MP3
const TRIM = 'silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse';
const enc = (src, dst, extra = '') => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', src, '-af', `${TRIM}${extra},adelay=40,apad=pad_dur=0.08,loudnorm=I=-18:TP=-2,aresample=22050`, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '40k', dst]);
for (const w of list.words) enc(`${TMP}w_${slug(w)}.wav`, `${OUT}words/${slug(w)}.mp3`);
for (const id of Object.keys(list.sentences)) enc(`${TMP}s_${id}.wav`, `${OUT}sent/${id}.mp3`);
for (const id of Object.keys(list.phrases)) enc(`${TMP}p_${id}.wav`, `${OUT}phr/${id}.mp3`);

// 3) isolated sounds: cut the sound out of a slowly spoken word using forced alignment
const sess = await ort.InferenceSession.create(modelPath());
const pcm = f => { const raw = execFileSync('ffmpeg', ['-loglevel', 'quiet', '-i', f, '-ar', '16000', '-ac', '1', '-f', 'f32le', '-'], { maxBuffer: 1e8 }); return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)); };
for (const [id, sp] of Object.entries(SND)) {
  if (sp.say) { enc(`${TMP}say_${id}.wav`, `${OUT}snd/${id}.mp3`); continue; }
  const [word, at, n, tempo] = sp.cut; const src = `${TMP}src_${word}.wav`;
  const a = pcm(src), x = normalize(a);
  const o = await sess.run({ audio: new ort.Tensor('float32', x, [1, x.length]) });
  const P = prepare(o.logprobs.data, o.logprobs.dims[1], o.logprobs.dims[2]);
  const ph = CMU[word].replace(/[0-9]/g, '').split(' '); const seg = align(P, ph);
  const i0 = at < 0 ? ph.length + at : at, k1 = i0 + n - 1;
  // alignment spikes are narrow: cut halfway between neighbouring sounds, and at the speech edges for first/last
  const fr = 320, nF = Math.floor(a.length / fr), en = [];
  for (let f = 0; f < nF; f++) { let e = 0; for (let j = 0; j < fr; j++) e += a[f * fr + j] ** 2; en.push(Math.sqrt(e / fr)); }
  const mx = Math.max(...en), sF = en.findIndex(e => e > mx * 0.03), eF = nF - 1 - [...en].reverse().findIndex(e => e > mx * 0.03);
  const t0 = (i0 === 0 ? sF : (seg[i0 - 1].end + seg[i0].start) / 2) * 0.02;
  const t1 = (k1 === ph.length - 1 ? eF + 1 : (seg[k1].end + seg[k1 + 1].start) / 2) * 0.02;
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', src, '-af', `atrim=${t0.toFixed(3)}:${t1.toFixed(3)},asetpts=N/SR/TB,atempo=${tempo},afade=t=in:d=0.03,areverse,afade=t=in:d=0.06,areverse,adelay=40,apad=pad_dur=0.08,loudnorm=I=-18:TP=-2,aresample=22050`, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '40k', `${OUT}snd/${id}.mp3`]);
}
const count = d => fs.readdirSync(OUT + d).length;
console.log(`done: words ${count('words')}, sentences ${count('sent')}, phrases ${count('phr')}, sounds ${count('snd')}`);
