import { SOUNDS, UNITS, PHRASES } from './course.js';
import { play, preload, stopAudio, record, audioCtx, Listener, toWav, voicePut, voiceKeys, forgetBuffer } from './engine.js';
import * as store from './store.js';

// ---------------------------------------------------------------- helpers
const $app = document.getElementById('app');
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) sk.startsWith('--') ? el.style.setProperty(sk, sv) : (el.style[sk] = sv);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pick = a => a[Math.floor(Math.random() * a.length)];
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function screen(...kids) { stopAudio(); abortRec(); document.querySelectorAll('.confetti').forEach(c => c.remove()); $app.replaceChildren(...kids); window.scrollTo(0, 0); }

const A = {
  word: slug => `audio/words/${slug}.mp3`, sent: id => `audio/sent/${id}.mp3`, phr: id => `audio/phr/${id}.mp3`,
  snd: id => voiceOverrides.has(id) ? `voice:${id}` : `audio/snd/${id}.mp3`,
};
let voiceOverrides = new Set();
voiceKeys().then(k => { voiceOverrides = new Set(k); }).catch(() => {});

const ALL_LESSONS = UNITS.flatMap((u, ui) => u.lessons.map((l, li) => ({ ...l, unit: u, ui, li })));

// Which teaching sound does a letter group make? (for the tap-a-letter buttons)
function soundFor(chunk) {
  if (!chunk.phones?.length) return null;
  const key = chunk.phones.join(' ');
  const g = chunk.g.toLowerCase();
  let id = Object.keys(SOUNDS).find(k => SOUNDS[k].g === g && SOUNDS[k].phones.join(' ') === key);
  if (!id) id = Object.keys(SOUNDS).find(k => SOUNDS[k].phones.join(' ') === key && SOUNDS[k].g.length === 1 && g.includes(SOUNDS[k].g));
  if (!id) id = Object.keys(SOUNDS).find(k => SOUNDS[k].phones.join(' ') === key);
  if (id) return [A.snd(id)];
  // e.g. "nk" = NG + K: play each sound
  return chunk.phones.map(p => { const k = Object.keys(SOUNDS).find(k => SOUNDS[k].phones.join(' ') === p); return k ? A.snd(k) : null; }).filter(Boolean);
}
const PHONE_LABEL = { AA: 'o (hot)', AE: 'a (cat)', AH: 'u (cup)', AO: 'aw (saw)', AW: 'ow (cow)', AY: 'i_e (bike)', B: 'b', CH: 'ch', D: 'd', DH: 'th (this)', EH: 'e (bed)', ER: 'er (her)', EY: 'a_e (cake)', F: 'f', G: 'g', HH: 'h', IH: 'i (pig)', IY: 'ee (tree)', JH: 'j', K: 'k / c', L: 'l', M: 'm', N: 'n', NG: 'ng', OW: 'o_e (bone)', OY: 'oi (coin)', P: 'p', R: 'r', S: 's', SH: 'sh', T: 't', TH: 'th (thin)', UH: 'oo (book)', UW: 'oo (moon)', V: 'v', W: 'w', Y: 'y', Z: 'z', ZH: 'zh' };

// ---------------------------------------------------------------- listening helper (model)
const listener = new Listener();
const model = { state: 'idle', progress: 0, error: null };
const modelWatchers = new Set();
function setModel(s) { Object.assign(model, s); modelWatchers.forEach(f => f()); }
listener.onProgress = (v, stage) => setModel({ state: stage === 'starting' ? 'starting' : 'downloading', progress: v });
async function startModel() {
  if (model.state === 'ready' || model.state === 'downloading' || model.state === 'starting') return;
  setModel({ state: 'downloading', progress: 0, error: null });
  try { await listener.load(); setModel({ state: 'ready' }); }
  catch (e) { setModel({ state: 'error', error: e.message }); }
}
function modelChip() {
  const el = h('div', { class: 'chip' });
  const draw = () => {
    el.className = 'chip ' + model.state;
    el.textContent = model.state === 'ready' ? '👂 Listening on' : model.state === 'downloading' ? `👂 Getting ready… ${Math.round(model.progress * 100)}%`
      : model.state === 'starting' ? '👂 Almost ready…' : model.state === 'error' ? '👂 Grown-up check mode' : '👂 Listening off';
  };
  draw(); modelWatchers.add(draw); return el;
}

// ---------------------------------------------------------------- recording (one at a time)
let recAbort = null;
function abortRec() { if (recAbort) { recAbort.abort(); recAbort = null; } }

// A big mic button. It can be tapped at any time (even while audio is playing);
// listen() resolves with the next recording {audio, voiced} or {micError}.
function micButton({ maxMs, tailMs, label = 'Tap and read' }) {
  const ring = h('span', { class: 'ring' });
  const btn = h('button', { class: 'mic', 'aria-label': 'Microphone' }, ring, h('span', { class: 'mic-ico' }, '🎤'));
  const cap = h('div', { class: 'mic-cap' }, label);
  const wrap = h('div', { class: 'mic-wrap' }, btn, cap);
  let waiting = null, ready = null, recording = false;
  const deliver = r => { if (waiting) { const w = waiting; waiting = null; w(r); } else ready = r; };
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    if (recording) { abortRec(); return; }
    audioCtx(); recording = true; btn.classList.add('on'); cap.textContent = 'Listening…';
    const ac = new AbortController(); abortRec(); recAbort = ac;
    try {
      const r = await record({ maxMs, tailMs, signal: ac.signal, onLevel: v => ring.style.setProperty('--lvl', v), onSpeech: () => cap.textContent = 'I hear you! 👂' });
      if (!r.aborted) deliver(r);
    } catch (e) { console.warn(e); deliver({ micError: e.message || String(e) }); }
    finally { recording = false; btn.classList.remove('on'); cap.textContent = label; ring.style.setProperty('--lvl', 0); }
  });
  wrap.listen = () => { if (ready) { const r = ready; ready = null; return Promise.resolve(r); } return new Promise(r => (waiting = r)); };
  wrap.busy = on => { btn.disabled = on; cap.textContent = on ? 'Thinking…' : label; btn.classList.toggle('think', on); };
  return wrap;
}

// Grown-up check, used when the listening helper isn't available
function grownUpCheck(container) {
  return new Promise(res => {
    const box = h('div', { class: 'grownup' }, h('div', { class: 'small' }, 'Grown-up: did they read it?'),
      h('div', { class: 'row' },
        h('button', { class: 'btn good', onclick: () => { box.remove(); res('great'); } }, '✓ Yes'),
        h('button', { class: 'btn', onclick: () => { box.remove(); res('retry'); } }, '↺ Try again')));
    container.append(box);
  });
}

// Records one attempt and returns an assessment {level, per, words?}
async function attempt(mic, item, area, { strictness, maxMs = 5000, tailMs = 800 } = {}) {
  const p = store.profile();
  const r = await mic.listen();
  if (!r) return null;
  if (r.micError || model.state !== 'ready') return { level: await grownUpCheck(area), per: [], manual: true };
  if (!r.voiced) return { level: 'silent', per: [] };
  mic.busy(true);
  try { const res = await listener.assess(r.audio, item, strictness || p.strictness); return res; }
  catch (e) { console.warn(e); return { level: await grownUpCheck(area), per: [], manual: true }; }
  finally { mic.busy(false); }
}

// ---------------------------------------------------------------- word display
function wordTiles(item, { tappable = true } = {}) {
  const row = h('div', { class: 'tiles' + (item.tricky ? ' tricky' : '') });
  const tiles = item.chunks.map(ch => {
    const t = h('button', { class: 'tile' + (ch.silent ? ' silent' : '') + (ch.g.length > 1 ? ' multi' : ''), tabindex: tappable ? 0 : -1 }, ch.g,
      !ch.silent && !item.tricky ? h('span', { class: 'dot' + (ch.g.length > 1 ? ' bar' : '') }) : null);
    if (tappable) t.onclick = () => { t.classList.add('pop'); setTimeout(() => t.classList.remove('pop'), 300); if (item.tricky) play(A.word(item.slug)); else if (!ch.silent) play(soundFor(ch)); };
    row.append(t); return t;
  });
  row.paint = (res) => {
    tiles.forEach(t => t.classList.remove('ok', 'near', 'bad'));
    if (!res || !res.per?.length) return;
    if (item.tricky || (res.pron && res.pron.join() !== item.prons[0].join())) { tiles.forEach(t => t.classList.add(res.level === 'great' ? 'ok' : res.level === 'close' ? 'near' : 'bad')); return; }
    let k = 0;
    item.chunks.forEach((ch, i) => {
      const ps = res.per.slice(k, k + ch.phones.length); k += ch.phones.length;
      if (ch.silent) return;
      tiles[i].classList.add(ps.every(p => p.ok) ? 'ok' : ps.every(p => p.close) ? 'near' : 'bad');
    });
  };
  // which letter group to practise after a miss
  row.firstMiss = (res) => {
    if (!res?.per?.length || item.tricky) return null; let k = 0;
    for (const ch of item.chunks) { const ps = res.per.slice(k, k + ch.phones.length); k += ch.phones.length; if (!ch.silent && ps.some(p => !p.ok)) return ch; }
    return null;
  };
  return row;
}
function praise() { return A.phr(pick(['great1', 'great2', 'great3', 'great4', 'great5'])); }
function bubble(text, cls = '') { return h('div', { class: 'bubble ' + cls }, text); }
function stars(n, of = 3) { return h('span', { class: 'stars' }, ...Array.from({ length: of }, (_, i) => h('span', { class: i < n ? 'on' : '' }, '★'))); }
function confetti() {
  const c = h('div', { class: 'confetti' });
  for (let i = 0; i < 40; i++) c.append(h('i', { style: { left: Math.random() * 100 + '%', animationDelay: Math.random() * 0.6 + 's', background: pick(['#ff8a5b', '#ffc145', '#7bd389', '#5bc0eb', '#9b5de5', '#f15bb5']) } }));
  document.body.append(c); setTimeout(() => c.remove(), 2600);
}

// ---------------------------------------------------------------- screens
function topBar({ back, title, right } = {}) {
  return h('header', { class: 'top' },
    back ? h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: back }, '←') : h('span', { class: 'icon-btn ghost' }),
    h('div', { class: 'title' }, title || ''), right || h('span', { class: 'icon-btn ghost' }));
}

function showProfiles() {
  const s = store.get();
  if (!s.profiles.length) return showSetup();
  screen(
    h('div', { class: 'page center' },
      h('h1', { class: 'logo' }, 'Sound', h('span', {}, 'Out')),
      h('p', { class: 'lead' }, "Who's reading today?"),
      h('div', { class: 'profiles' }, ...s.profiles.map(p => h('button', { class: 'profile', onclick: () => { audioCtx(); store.setCurrent(p.id); showHome(); } },
        h('span', { class: 'ava' }, p.avatar), h('span', { class: 'nm' }, p.name), h('span', { class: 'st' }, '★ ' + store.totalStars(p))))),
      h('button', { class: 'link', onclick: () => gate(showParents) }, '⚙️ Grown-ups'),
      modelChip()));
}

// First run: add readers, download the listening helper
function showSetup() {
  const readers = [];
  const list = h('div', { class: 'stack' });
  let avatar = store.AVATARS[0];
  const name = h('input', { class: 'input', placeholder: "Child's name", maxlength: 16, autocomplete: 'off' });
  const age = h('select', { class: 'input' }, h('option', { value: '' }, 'Age'), ...[3, 4, 5, 6, 7, 8, 9, 10, 11].map(a => h('option', { value: a }, a)));
  const avas = h('div', { class: 'avas' }, ...store.AVATARS.map(a => h('button', { class: 'ava-pick' + (a === avatar ? ' on' : ''), onclick: e => { avatar = a; avas.querySelectorAll('.on').forEach(x => x.classList.remove('on')); e.currentTarget.classList.add('on'); } }, a)));
  const add = () => {
    if (!name.value.trim()) { name.focus(); return; }
    const p = store.addProfile(name.value.trim(), avatar, +age.value || null); readers.push(p);
    list.append(h('div', { class: 'reader-row' }, h('span', { class: 'ava sm' }, p.avatar), p.name, h('span', { class: 'small' }, p.strictness === 'gentle' ? ' · gentle listening' : '')));
    name.value = ''; age.value = ''; done.disabled = false;
  };
  const done = h('button', { class: 'btn primary big', disabled: true, onclick: () => showModelSetup(() => { store.setCurrent(null); showProfiles(); }) }, 'Next →');
  screen(h('div', { class: 'page' },
    h('h1', { class: 'logo' }, 'Sound', h('span', {}, 'Out')),
    h('p', { class: 'lead' }, 'A phonics course that listens to your child read and helps them sound out words.'),
    h('div', { class: 'card' }, h('h2', {}, 'Add your readers'), list,
      h('div', { class: 'form' }, name, age), avas,
      h('button', { class: 'btn', onclick: add }, '+ Add reader')),
    done));
}

function showModelSetup(next) {
  const bar = h('div', { class: 'bar' }, h('i'));
  const msg = h('p', { class: 'small' }, '');
  const go = h('button', { class: 'btn primary big', onclick: () => { go.disabled = true; startModel(); } }, '⬇️ Download listening helper');
  const draw = () => {
    bar.firstChild.style.width = (model.progress * 100) + '%';
    msg.textContent = model.state === 'downloading' ? `Downloading… ${Math.round(model.progress * 100)}%` : model.state === 'starting' ? 'Setting up…' : model.state === 'ready' ? 'Ready! ✓' : model.state === 'error' ? 'Could not set up: ' + model.error : '';
    if (model.state === 'ready') { go.textContent = 'Start →'; go.disabled = false; go.onclick = next; }
    if (model.state === 'error') { go.textContent = 'Try again'; go.disabled = false; }
  };
  modelWatchers.add(draw);
  screen(h('div', { class: 'page' },
    h('h2', {}, '👂 The listening helper'),
    h('div', { class: 'card' },
      h('p', {}, 'To hear your child read, SoundOut uses a speech model that runs ', h('b', {}, 'entirely on this device'), '. No recordings ever leave the phone.'),
      h('p', {}, 'It is a one-time download of about ', h('b', {}, '120 MB'), ' — use Wi-Fi. After that SoundOut works offline.'),
      bar, msg),
    go,
    h('button', { class: 'link', onclick: next }, 'Skip for now (a grown-up checks each word)')));
  draw();
}

function lessonState(l, idx, p) {
  const st = p.stars[l.id] || 0;
  if (st) return 'done';
  if (idx === 0 || l.ui < p.startUnit || (l.ui === p.startUnit && l.li === 0)) return 'open';
  return p.stars[ALL_LESSONS[idx - 1].id] ? 'open' : 'locked';
}

function showHome() {
  const p = store.profile(); if (!p) return showProfiles();
  if (model.state === 'idle') listener.isCached().then(c => { if (c) startModel(); }).catch(() => {});
  let firstOpen = null;
  const units = UNITS.map((u, ui) => h('section', { class: 'unit', style: { '--c': u.color } },
    h('h2', {}, h('span', { class: 'uico' }, u.icon), ` ${ui + 1}. ${u.title}`),
    h('div', { class: 'lessons' }, ...u.lessons.map((l, li) => {
      const idx = ALL_LESSONS.findIndex(x => x.id === l.id); const L = ALL_LESSONS[idx]; const s = lessonState(L, idx, p);
      const b = h('button', { class: 'lesson ' + s, disabled: s === 'locked', onclick: () => runLesson(L) },
        h('span', { class: 'lt' }, l.title), s === 'locked' ? h('span', { class: 'lock' }, '🔒') : null, s === 'done' ? stars(p.stars[l.id]) : null);
      if (s === 'open' && !firstOpen) { firstOpen = b; b.classList.add('next'); }
      return b;
    }))));
  const practiceable = ALL_LESSONS.filter(l => p.stars[l.id] && l.kind !== 'sentences').length;
  screen(
    topBar({ back: () => { store.setCurrent(null); showProfiles(); }, title: h('span', {}, h('span', { class: 'ava sm' }, p.avatar), ' ', p.name, '  ', h('b', { class: 'gold' }, '★ ' + store.totalStars(p))), right: h('button', { class: 'icon-btn', 'aria-label': 'Grown-ups', onclick: () => gate(showParents) }, '⚙️') }),
    h('div', { class: 'page' },
      modelChip(),
      practiceable ? h('button', { class: 'btn practice', onclick: runPractice }, '🔁 Practice my words') : null,
      ...units));
  if (firstOpen) setTimeout(() => firstOpen.scrollIntoView({ block: 'center', behavior: 'smooth' }), 100);
}

// ---------------------------------------------------------------- lessons
function buildSteps(lesson) {
  if (lesson.kind === 'sentences') return lesson.items.map(it => ({ t: 'sentence', it }));
  const steps = lesson.sounds.map(s => ({ t: 'learn', s }));
  const items = lesson.items; const half = Math.ceil(items.length / 2);
  const listen = n => Array.from({ length: n }, () => ({ t: 'listen' }));
  steps.push(...items.slice(0, half).map(it => ({ t: 'read', it })), ...(items.length >= 3 ? listen(2) : []),
    ...items.slice(half).map(it => ({ t: 'read', it })), ...(items.length >= 3 ? listen(1) : []));
  return steps;
}

async function runLesson(lesson, steps = buildSteps(lesson), title = lesson.unit?.title + ' · ' + lesson.title) {
  audioCtx();
  const p = store.profile(); const session = { reads: 0, firstTry: 0, quit: false };
  const urls = [...Object.values(PHRASES).map((_, i) => A.phr(Object.keys(PHRASES)[i]))];
  for (const s of steps) { if (s.it?.slug) urls.push(A.word(s.it.slug)); if (s.it?.id) urls.push(A.sent(s.it.id)); }
  preload(urls);
  const quit = () => { session.quit = true; showHome(); };
  for (let i = 0; i < steps.length && !session.quit; i++) {
    const prog = h('div', { class: 'prog' }, h('i', { style: { width: (i / steps.length * 100) + '%' } }));
    const area = h('div', { class: 'stage' });
    screen(topBar({ back: quit, title: h('span', { class: 'small' }, title) }), prog, area);
    const st = steps[i];
    if (st.t === 'learn') await stepLearn(area, SOUNDS[st.s], st.s, session);
    else if (st.t === 'read') await stepRead(area, st.it, session, i === steps.findIndex(x => x.t === 'read'));
    else if (st.t === 'listen') await stepListen(area, lesson.items || steps.filter(x => x.it).map(x => x.it), session);
    else if (st.t === 'sentence') await stepSentence(area, st.it, session, i === 0);
  }
  if (session.quit) return;
  const frac = session.reads ? session.firstTry / session.reads : 1;
  const n = frac >= 0.8 ? 3 : frac >= 0.5 ? 2 : 1;
  if (lesson.id) store.setStars(lesson.id, n);
  const idx = ALL_LESSONS.findIndex(l => l.id === lesson.id); const nextL = ALL_LESSONS[idx + 1];
  confetti(); play(A.phr('done'));
  screen(h('div', { class: 'page center done' },
    h('div', { class: 'big-emoji bounce' }, pick(['🎉', '🏆', '🌟', '🥳'])),
    h('h1', {}, lesson.id ? 'Lesson complete!' : 'Great practice!'), stars(n),
    session.reads ? h('p', { class: 'lead' }, `${session.firstTry} of ${session.reads} read on the first try`) : null,
    nextL && lesson.id ? h('button', { class: 'btn primary big', onclick: () => runLesson(nextL) }, 'Next lesson →') : null,
    h('button', { class: 'btn', onclick: showHome }, '🗺️ Back to map')));
}

function nextButton(area, label = 'Next →') {
  return new Promise(res => { const b = h('button', { class: 'btn primary big next-btn', onclick: () => { b.remove(); res(); } }, label); area.append(b); b.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
}

async function stepLearn(area, s, id, session) {
  const keyItem = { slug: s.keySlug, prons: [s.keyPhones] };
  const playIt = () => play(A.snd(id), { pause: 350 }, A.snd(id), { pause: 500 }, A.word(s.keySlug));
  const g = s.g.includes('_') ? h('span', {}, s.g.split('_')[0], h('small', {}, '_'), s.g.split('_')[1]) : s.g;
  const big = h('button', { class: 'grapheme', onclick: playIt }, g, h('span', { class: 'spk' }, '🔊'));
  const key = h('button', { class: 'keycard', onclick: () => play(A.word(s.keySlug)) }, h('span', { class: 'pic' }, s.pic), h('span', {}, s.key));
  const msg = bubble('Tap the letters to hear the sound!');
  const mic = micButton({ label: `Say "${s.key}"` });
  area.append(msg, big, key, mic);
  playIt().then(done => { if (done) msg.textContent = `Now you say "${s.key}"!`; });
  for (let tries = 0; tries < 2; tries++) {
    const r = await attempt(mic, keyItem, area, { strictness: 'gentle' });
    if (!r) return;
    if (r.level === 'great' || r.level === 'close') { msg.textContent = '⭐ ' + pick(['Great!', 'Super!', 'Yes!']); await play(praise()); break; }
    if (r.level === 'silent') { msg.textContent = "I didn't hear you. Tap the mic and say it!"; await play(A.phr('silent')); continue; }
    msg.textContent = `Listen: ${s.key}`; await play(A.snd(id), { pause: 300 }, A.word(s.keySlug));
  }
  mic.remove(); await nextButton(area);
}

async function stepListen(area, items, session) {
  const pool = items.filter(i => i.slug); if (pool.length < 3) return;
  const target = pick(pool); const opts = shuffle([target, ...shuffle(pool.filter(i => i.text.toLowerCase() !== target.text.toLowerCase())).slice(0, 2)]);
  const msg = bubble('Which word did you hear?');
  const again = h('button', { class: 'btn round', 'aria-label': 'Hear again', onclick: () => play(A.word(target.slug)) }, '🔊');
  const grid = h('div', { class: 'choices' });
  area.append(msg, again, grid);
  await new Promise(done => {
    let wrong = 0;
    for (const o of opts) {
      const b = h('button', { class: 'choice', onclick: async () => {
        if (o === target) {
          b.classList.add('right'); grid.querySelectorAll('button').forEach(x => x.disabled = true);
          if (o.pic) b.append(h('span', { class: 'pic' }, o.pic));
          msg.textContent = '⭐ Yes!'; await play(praise(), A.word(o.slug)); done();
        } else { wrong++; b.classList.add('shake', 'wrong'); b.disabled = true; msg.textContent = 'Oops! Listen again.'; await play(A.phr('wrongpick'), A.word(target.slug)); }
      } }, o.text);
      grid.append(b);
    }
    play(A.phr('which'), { pause: 200 }, A.word(target.slug));
  });
  await sleep(400);
}

async function stepRead(area, item, session, first) {
  const p = store.profile();
  const tiles = wordTiles(item);
  const picBox = h('div', { class: 'pic-box' }, item.pic ? '❓' : '');
  const msg = bubble(item.tricky ? 'Tricky word! Read it.' : 'Read this word.');
  const mic = micButton({ label: 'Tap and read' });
  const ear = h('button', { class: 'btn round ear' + (p.helper ? '' : ' hidden'), 'aria-label': 'Hear the word', onclick: () => play(A.word(item.slug)) }, '👂');
  area.append(msg, picBox, tiles, h('div', { class: 'row center' }, ear), mic);
  if (first) play(A.phr(item.tricky ? 'readword' : 'learn'));
  session.reads++;
  let tries = 0, success = false;
  while (tries < 4) {
    const r = await attempt(mic, item, area);
    if (!r) return;
    if (r.level === 'silent') { msg.textContent = "I didn't hear you. Tap the mic, then read."; await play(A.phr('silent')); continue; }
    tries++;
    tiles.paint(r);
    store.recordAttempt(item, r, tries === 1);
    if (r.level === 'great' || r.level === 'close') {
      success = true; if (tries === 1) session.firstTry++;
      if (item.pic) { picBox.textContent = item.pic; picBox.classList.add('reveal'); }
      msg.textContent = r.level === 'great' ? '⭐ ' + pick(['Great reading!', 'You got it!', 'Awesome!']) : '👍 Good! ' + (r.manual ? '' : 'Nearly perfect.');
      await play(praise(), { pause: 150 }, A.word(item.slug));
      break;
    }
    ear.classList.remove('hidden');
    if (tries >= 3) {
      msg.textContent = "Let's read it together."; await play(A.phr('together'), { pause: 200 });
      const miss = tiles.firstMiss(r); if (miss) { for (const ch of item.chunks) if (!ch.silent) { await play(soundFor(ch)); await sleep(120); } }
      await play({ pause: 250 }, A.word(item.slug), { pause: 300 }, A.phr('yourturn'));
      msg.textContent = 'Now you try!';
      if (tries >= 4) break;
      continue;
    }
    const miss = tiles.firstMiss(r);
    if (miss && r.level === 'close') { msg.textContent = `So close! Listen to “${miss.g}”.`; await play(A.phr('close1'), { pause: 150 }, soundFor(miss)); }
    else if (miss) { msg.textContent = `Listen to “${miss.g}” and try again.`; await play(A.phr('retry2'), { pause: 150 }, soundFor(miss)); }
    else { msg.textContent = 'Try again!'; await play(A.phr('retry1')); }
  }
  mic.remove();
  if (!success) { msg.textContent = 'Good trying! Let\'s keep going.'; }
  await nextButton(area);
}

async function stepSentence(area, item, session, first) {
  const chips = item.words.map(w => h('button', { class: 'wchip', onclick: () => play(A.word(w.slug)) }, w.text));
  const line = h('div', { class: 'sentence' }, ...chips, h('span', { class: 'punct' }, item.sentence.match(/[.!?]$/)?.[0] || ''));
  const msg = bubble('Read the sentence.');
  const mic = micButton({ label: 'Tap and read' });
  const ear = h('button', { class: 'btn round ear hidden', 'aria-label': 'Hear the sentence', onclick: () => play(A.sent(item.id)) }, '👂');
  area.append(msg, line, h('div', { class: 'row center' }, ear), mic);
  if (first) play(A.phr('readsentence'));
  session.reads++;
  let tries = 0;
  while (tries < 3) {
    const r = await attempt(mic, item, area, { maxMs: 12000, tailMs: 1300 });
    if (!r) return;
    if (r.level === 'silent') { msg.textContent = "I didn't hear you. Tap the mic, then read."; await play(A.phr('silent')); continue; }
    tries++;
    chips.forEach((c, i) => { c.classList.remove('ok', 'bad'); if (r.words) c.classList.add(r.words[i].ok ? 'ok' : 'bad'); else if (r.level !== 'retry') c.classList.add('ok'); });
    store.recordAttempt(item, r, tries === 1);
    if (r.level !== 'retry') { if (tries === 1) session.firstTry++; msg.textContent = '⭐ ' + pick(['Wonderful reading!', 'Super reader!', 'Brilliant!']); await play(praise()); break; }
    ear.classList.remove('hidden');
    const bad = (r.words || []).map((w, i) => w.ok ? null : item.words[i]).filter(Boolean);
    msg.textContent = bad.length ? `Nearly! Check: ${bad.map(w => w.text).join(', ')}` : 'Try again!';
    await play(A.phr('retry2'), ...bad.slice(0, 2).flatMap(w => [{ pause: 200 }, A.word(w.slug)]));
    if (tries === 2) { msg.textContent = "Let's read it together."; await play(A.phr('together'), { pause: 200 }, A.sent(item.id), { pause: 300 }, A.phr('yourturn')); }
  }
  mic.remove(); await nextButton(area);
}

function runPractice() {
  const p = store.profile();
  const pool = ALL_LESSONS.filter(l => p.stars[l.id] && l.kind !== 'sentences').flatMap(l => l.items);
  const uniq = [...new Map(pool.map(i => [i.slug, i])).values()];
  const weight = i => { const w = p.words[i.slug]; if (!w) return 0.5; return (w.n - w.ok) / (w.n + 1) - Math.min(w.streak, 3) * 0.1 + Math.min(1, (Date.now() - w.last) / 6048e5) * 0.3; };
  const picks = uniq.map(i => ({ i, w: weight(i) + Math.random() * 0.15 })).sort((a, b) => b.w - a.w).slice(0, 8).map(x => x.i);
  runLesson({ items: picks, kind: 'words' }, [...shuffle(picks).map(it => ({ t: 'read', it })), ...(picks.length >= 3 ? [{ t: 'listen' }] : [])], '🔁 Practice');
}

// ---------------------------------------------------------------- grown-ups
function gate(next) {
  const a = 6 + Math.floor(Math.random() * 4), b = 5 + Math.floor(Math.random() * 5);
  const inp = h('input', { class: 'input', inputmode: 'numeric', pattern: '[0-9]*', placeholder: '?', autocomplete: 'off' });
  const check = () => { if (+inp.value === a + b) next(); else { inp.value = ''; inp.classList.add('shake'); setTimeout(() => inp.classList.remove('shake'), 400); } };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') check(); });
  screen(topBar({ back: () => store.profile() ? showHome() : showProfiles(), title: 'Grown-ups only' }),
    h('div', { class: 'page center' }, h('p', { class: 'lead' }, `What is ${a} + ${b}?`), inp, h('button', { class: 'btn primary', onclick: check }, 'Enter')));
  inp.focus();
}

function showParents() {
  const s = store.get();
  const back = () => store.profile() ? showHome() : showProfiles();
  const readers = s.profiles.map(p => {
    const done = Object.keys(p.stars).length;
    return h('button', { class: 'reader-row btnlike', onclick: () => editReader(p) },
      h('span', { class: 'ava sm' }, p.avatar), h('b', {}, p.name), h('span', { class: 'small' }, ` ${done}/${ALL_LESSONS.length} lessons · ★ ${store.totalStars(p)}`), h('span', { class: 'chev' }, '›'));
  });
  const modelInfo = h('div', {}, modelChip());
  screen(topBar({ back, title: 'Grown-ups' }), h('div', { class: 'page' },
    h('div', { class: 'card' }, h('h2', {}, 'Readers'), ...readers, h('button', { class: 'btn', onclick: showSetup }, '+ Add reader')),
    h('div', { class: 'card' }, h('h2', {}, 'Listening helper'), modelInfo,
      h('p', { class: 'small' }, 'The speech model runs on this device; recordings are never stored or sent anywhere.'),
      h('div', { class: 'row wrap' },
        model.state !== 'ready' ? h('button', { class: 'btn', onclick: () => showModelSetup(showParents) }, '⬇️ Download / set up') : null,
        h('button', { class: 'btn', onclick: micTest }, '🎤 Test microphone'))),
    h('div', { class: 'card' }, h('h2', {}, 'Letter sounds'), h('p', { class: 'small' }, 'Prefer your own voice? Record any letter sound and SoundOut will use it.'),
      h('button', { class: 'btn', onclick: soundRecorder }, '🎙️ Record letter sounds')),
    h('div', { class: 'card' }, h('h2', {}, 'How it works'),
      h('p', { class: 'small' }, 'Units follow a systematic phonics order: letter sounds → blending → sound pairs (sh, ch, th) → blends → magic e → vowel teams → bossy r → tricky words → sentences. Each word is checked sound by sound; tiles turn green (right), yellow (nearly) or red (try again). Children always move on after a few tries, so nobody gets stuck.'),
      h('p', { class: 'small' }, 'Tip: for the most accurate listening, read in a quiet room, holding the phone about a foot away.'))));
}

function editReader(p) {
  const name = h('input', { class: 'input', value: p.name, maxlength: 16 });
  const avas = h('div', { class: 'avas' }, ...store.AVATARS.map(a => h('button', { class: 'ava-pick' + (a === p.avatar ? ' on' : ''), onclick: e => { p.avatar = a; avas.querySelectorAll('.on').forEach(x => x.classList.remove('on')); e.currentTarget.classList.add('on'); } }, a)));
  const strict = h('select', { class: 'input' }, ...[['gentle', 'Gentle (ages 4–6)'], ['normal', 'Normal'], ['strict', 'Strict (confident readers)']].map(([v, t]) => h('option', { value: v, selected: p.strictness === v }, t)));
  const helper = h('input', { type: 'checkbox', checked: p.helper });
  const start = h('select', { class: 'input' }, ...UNITS.map((u, i) => h('option', { value: i, selected: p.startUnit === i }, `${i + 1}. ${u.title}`)));
  const saveIt = () => { p.name = name.value.trim() || p.name; p.strictness = strict.value; p.helper = helper.checked; p.startUnit = +start.value; store.save(); showParents(); };
  // report
  const weak = Object.entries(p.phones).filter(([, v]) => v.n >= 4).map(([k, v]) => ({ k, r: v.bad / v.n, n: v.n })).filter(x => x.r > 0.25).sort((a, b) => b.r - a.r).slice(0, 6);
  const weakWords = Object.entries(p.words).filter(([, w]) => w.n >= 2 && w.ok / w.n < 0.5).map(([k]) => k).slice(0, 12);
  const days = Object.keys(p.days).length, attempts = Object.values(p.days).reduce((a, b) => a + b, 0);
  screen(topBar({ back: showParents, title: p.name }), h('div', { class: 'page' },
    h('div', { class: 'card' }, h('h2', {}, 'Progress'),
      h('p', {}, `★ ${store.totalStars(p)} stars · ${Object.keys(p.stars).length} of ${ALL_LESSONS.length} lessons · ${attempts} reading${attempts === 1 ? '' : 's'} on ${days} day${days === 1 ? '' : 's'}`),
      h('h3', {}, 'Sounds to practise'), weak.length ? h('ul', {}, ...weak.map(w => h('li', {}, `${PHONE_LABEL[w.k] || w.k} — missed ${Math.round(w.r * 100)}% of ${w.n} times`))) : h('p', { class: 'small' }, 'Nothing stands out yet.'),
      h('h3', {}, 'Words to practise'), h('p', {}, weakWords.length ? weakWords.join(', ') : h('span', { class: 'small' }, 'None yet — great!'))),
    h('div', { class: 'card' }, h('h2', {}, 'Settings'),
      h('label', { class: 'field' }, 'Name', name), avas,
      h('label', { class: 'field' }, 'Listening', strict),
      h('label', { class: 'field check' }, helper, ' Show the 👂 "hear it" button before the first try'),
      h('label', { class: 'field' }, 'Start from unit', start),
      h('p', { class: 'small' }, 'Lessons before the start unit are unlocked, so older readers can skip ahead.'),
      h('button', { class: 'btn primary', onclick: saveIt }, 'Save')),
    h('div', { class: 'card danger' },
      h('button', { class: 'btn', onclick: () => { if (confirm(`Reset all of ${p.name}'s progress?`)) { Object.assign(p, { stars: {}, words: {}, phones: {}, days: {} }); store.save(); showParents(); } } }, 'Reset progress'),
      h('button', { class: 'btn', onclick: () => { if (confirm(`Delete ${p.name}?`)) { store.removeProfile(p.id); showParents(); } } }, 'Delete reader'))));
}

async function micTest() {
  const out = h('div', { class: 'small mono' }, 'Say "cat", "ship" or any word.');
  const mic = micButton({ label: 'Tap and speak' });
  screen(topBar({ back: showParents, title: 'Microphone test' }), h('div', { class: 'page center' }, mic, out));
  for (;;) {
    const r = await mic.listen(); if (!r) return;
    if (r.micError) { out.textContent = 'Microphone error: ' + r.micError + '. Check the browser’s microphone permission.'; continue; }
    if (!r.voiced) { out.textContent = 'Nothing heard — is the microphone allowed and unmuted?'; continue; }
    if (model.state !== 'ready') { out.textContent = `Heard ${(r.audio.length / 16000).toFixed(1)} s of speech. (The listening helper is not set up yet.)`; continue; }
    mic.busy(true); const t = performance.now();
    try { const ph = await listener.heard(r.audio); out.textContent = `Heard sounds: ${ph.join(' ') || '(none)'}  ·  ${Math.round(performance.now() - t)} ms`; }
    catch (e) { out.textContent = 'Error: ' + e.message; }
    mic.busy(false);
  }
}

function soundRecorder() {
  const rows = Object.entries(SOUNDS).filter(([id], i, arr) => arr.findIndex(([, s]) => s.g === SOUNDS[id].g && s.phones.join() === SOUNDS[id].phones.join()) === i).map(([id, s]) => {
    const st = h('span', { class: 'small' }, voiceOverrides.has(id) ? 'your voice' : '');
    const rec = h('button', { class: 'btn sm', onclick: async () => {
      rec.disabled = true; rec.textContent = '● Say it…';
      try {
        audioCtx(); const r = await record({ maxMs: 2000, tailMs: 500, waitMs: 4000 });
        if (r.voiced) { await voicePut(id, toWav(r.audio)); voiceOverrides.add(id); forgetBuffer(`voice:${id}`); st.textContent = 'your voice'; play(A.snd(id)); }
        else st.textContent = 'nothing heard';
      } catch (e) { st.textContent = 'mic error'; }
      rec.disabled = false; rec.textContent = '● Record';
    } }, '● Record');
    const reset = h('button', { class: 'btn sm', onclick: async () => { await voicePut(id, null); voiceOverrides.delete(id); forgetBuffer(`voice:${id}`); st.textContent = ''; } }, '↺');
    return h('div', { class: 'snd-row' }, h('b', { class: 'g' }, s.g), h('span', { class: 'small' }, `${s.pic} ${s.key}`), h('button', { class: 'btn sm', onclick: () => play(A.snd(id)) }, '▶'), rec, reset, st);
  });
  screen(topBar({ back: showParents, title: 'Letter sounds' }), h('div', { class: 'page' },
    h('p', { class: 'small' }, 'Tap ● and say just the sound (for example “sss”, not “ess”). Keep stop sounds short: “b”, not “buh”.'), ...rows));
}

// ---------------------------------------------------------------- start
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
document.addEventListener('visibilitychange', () => { if (document.hidden) { abortRec(); stopAudio(); } });
window.__app = { model, listener, store, startModel, runLesson };
store.profile() ? showHome() : showProfiles();
