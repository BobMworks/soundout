// Progress and settings, saved in this browser only (localStorage).
const KEY = 'phonics-v1';
const AVATARS = ['🦊', '🐼', '🦄', '🐯', '🐸', '🐙', '🦖', '🐧', '🦁', '🐰', '🚀', '🌈'];
export { AVATARS };

let state = load();
function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.profiles) return s; } catch {}
  return { profiles: [], current: null, voiceOnboarded: false };
}
export function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
export function get() { return state; }

export function addProfile(name, avatar, age) {
  const p = {
    id: Math.random().toString(36).slice(2, 9), name, avatar, created: Date.now(),
    // younger readers get gentler listening and the "hear it" helper
    strictness: age && age < 7 ? 'gentle' : 'normal', helper: !(age >= 7), startUnit: 0,
    stars: {}, words: {}, phones: {}, minutes: 0, days: {},
  };
  state.profiles.push(p); state.current = p.id; save(); return p;
}
export function profile() { return state.profiles.find(p => p.id === state.current) || null; }
export function setCurrent(id) { state.current = id; save(); }
export function removeProfile(id) { state.profiles = state.profiles.filter(p => p.id !== id); if (state.current === id) state.current = null; save(); }
export function update(fn) { const p = profile(); if (p) { fn(p); save(); } }

// Record the result of reading an item.
export function recordAttempt(item, result, firstTry) {
  update(p => {
    const k = item.slug || item.id; const w = p.words[k] || (p.words[k] = { n: 0, ok: 0, streak: 0, last: 0 });
    const good = result.level === 'great' || result.level === 'close';
    w.n++; if (good) { w.ok++; w.streak = firstTry ? w.streak + 1 : w.streak; } else w.streak = 0; w.last = Date.now();
    for (const ph of result.per || []) { const s = p.phones[ph.phone] || (p.phones[ph.phone] = { n: 0, bad: 0 }); s.n++; if (!ph.ok) s.bad++; }
    const d = new Date().toISOString().slice(0, 10); p.days[d] = (p.days[d] || 0) + 1;
  });
}
export function setStars(lessonId, n) { update(p => { p.stars[lessonId] = Math.max(p.stars[lessonId] || 0, n); }); }
export function totalStars(p = profile()) { return Object.values(p?.stars || {}).reduce((a, b) => a + b, 0); }
