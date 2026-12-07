// Pronunciation scoring from phoneme posteriors (CTC log-probabilities).
// Pure JS, no dependencies: used by the browser app and by the Node tests.
//
// Idea: for each sound in the target word, ask "does the target sound explain
// the audio better than any other sound in its place (or nothing at all)?"
// using CTC likelihoods. That gives per-sound feedback ("you said S, try SH").

export const PHONES = ['AA','AE','AH','AO','AW','AY','B','CH','D','DH','EH','ER','EY','F','G','HH','IH','IY','JH','K','L','M','N','NG','OW','OY','P','R','S','SH','T','TH','UH','UW','V','W','Y','Z','ZH'];
export const BLANK = 40;

const NEG = -1e30;
function lse(a, b) { if (a === NEG) return b; if (b === NEG) return a; return a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b)); }

// logp: Float32Array [T * V] of log-probabilities; returns {T, V, lp} with
// only the 39 phones + blank kept (blank absorbs UNK and untrained columns).
export function prepare(data, T, V) {
  const W = 40, lp = new Float32Array(T * (W + 1));
  for (let t = 0; t < T; t++) {
    // re-normalise in case the model emits logits rather than log-probs
    let m = NEG; for (let j = 0; j < V; j++) m = Math.max(m, data[t * V + j]);
    let z = 0; for (let j = 0; j < V; j++) z += Math.exp(data[t * V + j] - m);
    const lz = m + Math.log(z);
    for (let j = 0; j < 39; j++) lp[t * (W + 1) + j] = data[t * V + j] - lz;
    let b = NEG; for (let j = 39; j < V; j++) b = lse(b, data[t * V + j] - lz);
    lp[t * (W + 1) + 39] = NEG; lp[t * (W + 1) + BLANK] = b;
  }
  return { T, W: W + 1, lp };
}

// CTC forward log-likelihood of a phone-id sequence.
export function ctcLL(P, seq) {
  const { T, W, lp } = P, S = 2 * seq.length + 1;
  if (seq.length === 0) { let s = 0; for (let t = 0; t < T; t++) s += lp[t * W + BLANK]; return s; }
  const lab = new Int32Array(S); for (let s = 0; s < S; s++) lab[s] = s % 2 ? seq[(s - 1) >> 1] : BLANK;
  let a = new Float64Array(S).fill(NEG), n = new Float64Array(S);
  a[0] = lp[BLANK]; a[1] = lp[lab[1]];
  for (let t = 1; t < T; t++) {
    const row = t * W;
    for (let s = 0; s < S; s++) {
      let v = a[s];
      if (s > 0) v = lse(v, a[s - 1]);
      if (s > 1 && lab[s] !== BLANK && lab[s] !== lab[s - 2]) v = lse(v, a[s - 2]);
      n[s] = v === NEG ? NEG : v + lp[row + lab[s]];
    }
    [a, n] = [n, a];
  }
  return lse(a[S - 1], a[S - 2]);
}

// Viterbi forced alignment: returns [{phone, start, end}] in frames (20 ms each).
export function align(P, target) {
  const { T, W, lp } = P; const seq = target.map(p => PHONES.indexOf(p)); const S = 2 * seq.length + 1;
  const lab = new Int32Array(S); for (let s = 0; s < S; s++) lab[s] = s % 2 ? seq[(s - 1) >> 1] : BLANK;
  const score = new Float64Array(T * S).fill(NEG), bp = new Int32Array(T * S);
  score[0] = lp[BLANK]; score[1] = lp[lab[1]];
  for (let t = 1; t < T; t++) for (let s = 0; s < S; s++) {
    let best = score[(t - 1) * S + s], from = s;
    if (s > 0 && score[(t - 1) * S + s - 1] > best) { best = score[(t - 1) * S + s - 1]; from = s - 1; }
    if (s > 1 && lab[s] !== BLANK && lab[s] !== lab[s - 2] && score[(t - 1) * S + s - 2] > best) { best = score[(t - 1) * S + s - 2]; from = s - 2; }
    score[t * S + s] = best + lp[t * W + lab[s]]; bp[t * S + s] = from;
  }
  let s = score[(T - 1) * S + S - 1] > score[(T - 1) * S + S - 2] ? S - 1 : S - 2;
  const path = new Int32Array(T); for (let t = T - 1; t >= 0; t--) { path[t] = s; s = bp[t * S + s]; }
  const segs = target.map(p => ({ phone: p, start: -1, end: -1 }));
  for (let t = 0; t < T; t++) if (path[t] % 2) { const k = (path[t] - 1) >> 1; if (segs[k].start < 0) segs[k].start = t; segs[k].end = t + 1; }
  return segs;
}

// Greedy best path: what the model "heard" (for display / debugging).
export function greedy(P) {
  const { T, W, lp } = P; const out = []; let prev = -1;
  for (let t = 0; t < T; t++) { let b = 0; for (let j = 1; j < W; j++) if (lp[t * W + j] > lp[t * W + b]) b = j; if (b !== prev && b !== BLANK) out.push(PHONES[b]); prev = b; }
  return out;
}

// Fraction of frames that are not blank-dominated: tells us whether anyone spoke.
export function speechFrames(P) {
  const { T, W, lp } = P; let c = 0;
  for (let t = 0; t < T; t++) if (lp[t * W + BLANK] < Math.log(0.5)) c++;
  return c;
}

// Score one target. target: array of ARPAbet strings, e.g. ['SH','IH','P'].
// opts.lenient: phone -> phones that also count as correct (accent/age leniency);
// opts.lenientAt: position -> extra accepted phones; opts.insertions: also look for extra sounds.
//
// Mistakes are found one at a time, worst first: once a sound is known to be wrong, the
// hypothesis is corrected to what was heard and the remaining sounds are re-checked against
// it. Otherwise one badly wrong vowel makes its neighbours look wrong too.
export function scoreTarget(P, target, opts = {}) {
  const ids = target.map(p => { const i = PHONES.indexOf(p); if (i < 0) throw new Error('unknown phone ' + p); return i; });
  const n = ids.length;
  const okSets = ids.map((id, i) => new Set([id, ...((opts.lenient?.[target[i]]) || []), ...((opts.lenientAt?.[i]) || [])].map(p => typeof p === 'string' ? PHONES.indexOf(p) : p)));
  const hyp = ids.slice();               // current best guess of what was said (-1 = sound left out)
  const seqOf = h => h.filter(x => x >= 0);
  const base = ctcLL(P, ids);
  const per = ids.map((_, i) => ({ phone: target[i], margin: 0, heard: '-', fixed: false }));
  const check = (i) => {                 // margin of the target sound at i, given the rest of hyp
    const tryAt = a => { const h = hyp.slice(); h[i] = a; return ctcLL(P, seqOf(h)); };
    let tgt = NEG; for (const a of okSets[i]) tgt = Math.max(tgt, tryAt(a));
    let best = tryAt(-1), bestPh = '-', bestId = -1;
    for (let a = 0; a < 39; a++) { if (okSets[i].has(a)) continue; const ll = tryAt(a); if (ll > best) { best = ll; bestPh = PHONES[a]; bestId = a; } }
    return { margin: tgt - best, heard: bestPh, id: bestId };
  };
  for (let round = 0; round < Math.min(n, opts.maxRounds ?? n); round++) {
    let worst = null, wi = -1;
    for (let i = 0; i < n; i++) { if (per[i].fixed) continue; const c = check(i); per[i].margin = c.margin; per[i].heard = c.heard; if (!worst || c.margin < worst.margin) { worst = c; wi = i; } }
    if (!worst || worst.margin >= 0) break;
    per[wi].fixed = true; hyp[wi] = worst.id;   // accept the mistake and re-check the others
  }
  // Extra sounds: would inserting a sound between two correct sounds explain the audio clearly better?
  if (opts.insertions) {
    const cur = ctcLL(P, seqOf(hyp));
    for (let g = 0; g <= n; g++) {
      if ((g > 0 && per[g - 1].fixed) || (g < n && per[g].fixed)) continue;
      let bestIns = NEG, bestPh = null;
      for (let a = 0; a < 39; a++) {
        // a stretched neighbour (or an accepted variant of it) isn't an extra sound
        if (a === ids[g - 1] || a === ids[g] || okSets[g - 1]?.has(a) || okSets[g]?.has(a)) continue;
        const h = hyp.slice(0, g).concat([a], hyp.slice(g)); const ll = ctcLL(P, seqOf(h));
        if (ll > bestIns) { bestIns = ll; bestPh = PHONES[a]; }
      }
      const k = Math.min(g, n - 1), m = cur - bestIns + (opts.insBonus ?? 1.5);
      if (m < per[k].margin) { per[k].margin = m; per[k].heard = '+' + bestPh; }
    }
  }
  return { base, per: per.map(({ fixed, ...p }) => p), heard: greedy(P), frames: P.T, speech: speechFrames(P) };
}

// Turn margins into kid-friendly verdicts. Thresholds are deliberately lenient.
export function verdict(res, { good = -1.0, close = -4.0 } = {}) {
  // a missing or extra sound is a reading mistake, not a pronunciation slip: never "nearly"
  const per = res.per.map(p => { const ok = p.margin >= (p.focus ? Math.max(good, FOCUS_GOOD) : good); return { ...p, ok, close: p.focus ? ok : p.margin >= close && (ok || !/^[+-]/.test(p.heard || '')) }; });
  const bad = per.filter(p => !p.ok).length, far = per.filter(p => !p.close).length;
  const level = bad === 0 ? 'great' : (far === 0 && bad <= Math.max(1, Math.floor(per.length / 4))) ? 'close' : 'retry';
  return { level, per };
}

// Zero-mean, unit-variance normalisation the model expects.
export function normalize(a) {
  let m = 0; for (let i = 0; i < a.length; i++) m += a[i]; m /= a.length;
  let v = 0; for (let i = 0; i < a.length; i++) v += (a[i] - m) ** 2;
  const sd = Math.sqrt(v / a.length + 1e-7), o = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) o[i] = (a[i] - m) / sd;
  return o;
}

// Sounds that count as correct for each other. Many Americans merge "cot" and "caught",
// and young children's vowels drift, so be generous.
export const LENIENT = { AO: ['AA'], AA: ['AO'], ER: ['R'], UH: ['UW', 'AH'], AH: ['AA'] };
// At the end of a word, voiced sounds naturally lose their voice ("pig" -> "pik"): accept that.
export const FINAL_LENIENT = { G: ['K'], B: ['P'], D: ['T'], Z: ['S'], V: ['F'], DH: ['TH'], JH: ['CH'] };

// Strictness presets: gentle for young readers.
export const FOCUS_GOOD = -1.0;
export const LEVELS = { gentle: { good: -2.5, close: -6 }, normal: { good: -1.0, close: -4 }, strict: { good: 0.5, close: -2 } };

// Assess one attempt for a course item (word or sentence) -> { level, per:[{phone, ok, close, heard, word}], words? }
export function assess(P, item, strictness = 'normal') {
  const th = LEVELS[strictness] || LEVELS.normal;
  if (item.words) { // sentence: one long sequence, soft unstressed vowels, then judge word by word
    const target = item.words.flatMap(w => w.phones), soft = item.words.flatMap(w => w.soft);
    const wi = item.words.flatMap((w, i) => w.phones.map(() => i));
    const res = scoreTarget(P, target, { lenient: LENIENT, maxRounds: 5 }); // enough to judge; keeps long misreads quick on phones
    const per = res.per.map((p, k) => ({ ...p, word: wi[k], ok: soft[k] || p.margin >= th.good + 1, close: soft[k] || p.margin >= th.close }));
    const words = item.words.map((w, i) => { const ps = per.filter(p => p.word === i); const bad = ps.filter(p => !p.ok).length; return { text: w.text, ok: bad === 0 || (ps.length >= 4 && bad === 1 && ps.every(p => p.close)) }; });
    const nBad = words.filter(w => !w.ok).length;
    return { level: nBad === 0 ? 'great' : nBad <= Math.max(1, Math.floor(words.length / 4)) ? 'close' : 'retry', per, words, heard: res.heard };
  }
  let best = null;
  for (const pron of item.prons) {
    const last = pron.length - 1, lenientAt = { [last]: FINAL_LENIENT[pron[last]] || [] };
    const r = scoreTarget(P, pron, { lenient: LENIENT, lenientAt, insertions: true });
    // the lesson's focus sounds must be clearly right (only when scoring the main pronunciation)
    if (item.focus && pron === item.prons[0]) for (const k of item.focus) if (r.per[k]) r.per[k].focus = true;
    const v = verdict(r, th);
    const sum = r.per.reduce((s, p) => s + Math.min(p.margin, 3), 0);
    if (!best || sum > best.sum) best = { ...v, sum, heard: r.heard, pron };
  }
  return best;
}
