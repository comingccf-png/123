// Auto-cut: turns a long video into ready Shorts without asking the user anything.
// 1) split the transcript into phrases, 2) score each phrase, drop the boring ones,
// 3) inside kept phrases cut out pauses, 4) glue kept phrases (in story order) into 20-50 s shorts.
import { HOOKS, loudness } from './moments.js';

const PAUSE = 0.35;   // silence longer than this is cut out
const PAD = 0.08;     // keep a little air around each word run

function phrases(words) {
  const out = [];
  let cur = [];
  words.forEach((w, i) => {
    cur.push(w);
    const next = words[i + 1];
    const ends = /[.!?…]$/.test(w.text) || !next || next.start - w.end > 0.9 || cur.length >= 25;
    if (ends) { out.push(cur); cur = []; }
  });
  return out;
}

function scorePhrase(ws, samples, rate, globalLoud) {
  const t0 = ws[0].start, t1 = ws[ws.length - 1].end, len = Math.max(0.5, t1 - t0);
  const text = ws.map((w) => w.text).join(' ');
  const lower = text.toLowerCase();
  const hooks = HOOKS.reduce((n, h) => n + (lower.includes(h) ? 1 : 0), 0);
  const marks = (text.match(/[?!]/g) || []).length;
  const digits = /\d|процент|тысяч|миллион|percent|thousand/.test(lower) ? 1 : 0;
  const loud = loudness(samples, rate, t0, t1);
  const pace = ws.length / len;
  // Filler phrases ("ну", "короче", "эээ", greetings) are boring.
  const filler = /^(ну|короче|эм+|э+|ага|так|вот|ладно|ok|okay|um+|uh+|so|well)\b/.test(lower) && ws.length < 5 ? 1 : 0;
  return hooks * 1.2 + marks * 0.8 + digits * 0.8 + (loud.mean / globalLoud) * 1.0 + loud.peaks * 1.5
    + Math.min(pace, 3.5) * 0.4 - filler * 2;
}

// Word runs inside a phrase with the pauses removed.
function runs(ws) {
  const out = [];
  let s = ws[0].start, e = ws[0].end;
  for (let i = 1; i < ws.length; i++) {
    if (ws[i].start - e > PAUSE) { out.push({ s, e }); s = ws[i].start; }
    e = ws[i].end;
  }
  out.push({ s, e });
  return out.map((r) => ({ s: Math.max(0, r.s - PAD), e: r.e + PAD }));
}

export function planShorts(words, samples, rate, duration, opts = {}) {
  const minLen = opts.minLen ?? 20, maxLen = opts.maxLen ?? 50, maxShorts = opts.count ?? 5;
  const ph = phrases(words);
  if (!ph.length) return { shorts: [], phrases: [] };
  const globalLoud = loudness(samples, rate, 0, duration).mean || 1;
  const scored = ph.map((ws) => ({ ws, score: scorePhrase(ws, samples, rate, globalLoud) }));

  // Boring = below the median score (keeps roughly the stronger half; at least the top 40 %).
  const sorted = scored.map((p) => p.score).sort((a, b) => a - b);
  const mean = sorted.reduce((x, y) => x + y, 0) / sorted.length;
  const sd = Math.sqrt(sorted.reduce((x, y) => x + (y - mean) ** 2, 0) / sorted.length);
  // Stricter than the median: only phrases clearly above average survive (but never fewer than the top 25 %).
  const cut = Math.min(Math.max(sorted[Math.floor(sorted.length * 0.5)], mean + 0.4 * sd), sorted[Math.floor(sorted.length * 0.75)]);
  const kept = scored.filter((p) => p.score >= cut);
  const info = scored.map((p) => ({ text: p.ws.map((w) => w.text).join(' '), kept: p.score >= cut, start: p.ws[0].start }));

  // Group kept phrases in story order; start a new short when it is long enough
  // or when the next kept phrase is far away in the source (different topic).
  const groups = [];
  let g = [], gLen = 0;
  const flush = () => { if (g.length) groups.push(g); g = []; gLen = 0; };
  kept.forEach((p, i) => {
    const r = runs(p.ws);
    const len = r.reduce((n, x) => n + x.e - x.s, 0);
    const prev = kept[i - 1];
    const far = prev && p.ws[0].start - prev.ws[prev.ws.length - 1].end > 90;
    if (g.length && (far || gLen + len > maxLen)) flush();
    g.push({ ...p, runs: r, len });
    gLen += len;
  });
  flush();

  const shorts = groups.map((grp) => assemble(grp, words)).filter((s) => s.length >= Math.min(minLen, duration * 0.3));

  return { shorts: shorts.sort((a, b) => b.score - a.score).slice(0, maxShorts), phrases: info };
}

// Glue the word runs of a group of phrases; words get times on the new timeline (for subtitles).
function assemble(grp, words) {
  const allRuns = grp.flatMap((p) => p.runs);
  const merged = [];
  for (const r of allRuns) {
    const last = merged[merged.length - 1];
    if (last && r.s <= last.e + 0.02) last.e = Math.max(last.e, r.e); else merged.push({ ...r });
  }
  const out = [];
  let offset = 0, wi = 0;
  for (const r of merged) {
    while (wi < words.length && words[wi].end < r.s - 0.01) wi++;
    for (let k = wi; k < words.length && words[k].start <= r.e + 0.01; k++) {
      const w = words[k];
      if (w.start >= r.s - 0.01 && w.end <= r.e + 0.01) out.push({ text: w.text, start: w.start - r.s + offset, end: w.end - r.s + offset });
    }
    offset += r.e - r.s;
  }
  const score = grp.reduce((n, p) => n + p.score, 0) / grp.length;
  // Hook = the strongest phrase of the short, shortened to a headline (max ~7 words).
  const best = grp.reduce((a, b) => (b.score > a.score ? b : a));
  let hook = best.ws.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
  const hw = hook.split(' ');
  if (hw.length > 7) hook = hw.slice(0, 7).join(' ') + '…';
  return { runs: merged, words: out, length: offset, score, hook, text: grp.map((p) => p.ws.map((w) => w.text).join(' ')).join(' ') };
}

// "Video without filler": one video in the original format. strength 'pauses' keeps every phrase and only
// removes silences; 'boring' also drops the weakest quarter of phrases and short filler phrases.
export function planEdit(words, samples, rate, duration, strength = 'boring') {
  const ph = phrases(words);
  if (!ph.length) return null;
  const globalLoud = loudness(samples, rate, 0, duration).mean || 1;
  let scored = ph.map((ws) => ({ ws, score: scorePhrase(ws, samples, rate, globalLoud) }));
  if (strength === 'boring' && scored.length > 4) {
    const sorted = scored.map((p) => p.score).sort((x, y) => x - y);
    const cut = sorted[Math.floor(sorted.length * 0.25)];
    scored = scored.filter((p) => p.score > cut);
  }
  const grp = scored.map((p) => ({ ...p, runs: runs(p.ws) }));
  const plan = assemble(grp, words);
  plan.removed = Math.max(0, duration - plan.length);
  return plan;
}
