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

// A phrase that reads like the START of a self-contained moment: question, hook word,
// opening narrative cue, or a strong number. These make viewers stay in the first 2 seconds.
const OPENERS_RX = /^(представь|представьте|слушай|слушайте|смотри|смотрите|знаешь|знаете|а\s+вот|но|однако|внезапно|оказывается|почему|зачем|как\s+|сейчас|важно|главно|секрет|правд|никогд|никто|всегд|look|listen|wait|imagine|but|however|suddenly|actually|why|how|turns\s+out|here\s+is|the\s+truth|the\s+secret)/i;
function isHookStart(ws) {
  const first = ws.slice(0, 8).map((w) => w.text).join(' ');
  const lower = first.toLowerCase();
  if (/\?/.test(first)) return true;
  if (OPENERS_RX.test(lower)) return true;
  if (HOOKS.some((h) => lower.includes(h))) return true;
  if (/\d/.test(first)) return true;
  return false;
}
function endsIdea(ws) {
  const t = ws[ws.length - 1].text;
  return /[.!?…]$/.test(t);
}
const spanLen = (ws) => ws[ws.length - 1].end - ws[0].start;

export function planShorts(words, samples, rate, duration, opts = {}) {
  const minLen = opts.minLen ?? 20, maxLen = opts.maxLen ?? 50, maxShorts = opts.count ?? 5;
  const ph = phrases(words);
  if (!ph.length) return { shorts: [], phrases: [] };
  const globalLoud = loudness(samples, rate, 0, duration).mean || 1;
  const scored = ph.map((ws) => ({ ws, score: scorePhrase(ws, samples, rate, globalLoud) }));
  const sortedScores = [...scored].map((p) => p.score).sort((a, b) => a - b);
  const med = sortedScores[Math.floor(sortedScores.length / 2)];
  const q25 = sortedScores[Math.floor(sortedScores.length * 0.25)]; // keep anything above the lower quartile

  // Grow a CONTIGUOUS window of phrases starting from phrase i. We extend forward only,
  // and only while the next phrase starts within a few seconds of the previous one (same scene).
  // We stop at a natural sentence end once we have at least minLen seconds.
  const MAX_GAP = 6; // seconds — dialogues in films breathe, so 6 s is still "one scene".
  const cands = [];
  for (let i = 0; i < scored.length; i++) {
    const starter = scored[i];
    const hook = isHookStart(starter.ws);
    // Keep any phrase whose score is above the lower quartile; prefer hooks.
    if (!hook && starter.score < q25) continue;
    const group = [starter];
    let srcEnd = starter.ws[starter.ws.length - 1].end;
    let len = spanLen(starter.ws);
    // Grow forward while contiguous and under maxLen.
    for (let j = i + 1; j < scored.length; j++) {
      const next = scored[j];
      const gap = next.ws[0].start - srcEnd;
      if (gap > MAX_GAP) break;
      const addLen = (next.ws[next.ws.length - 1].end) - srcEnd;
      if (len + addLen > maxLen) break;
      group.push(next);
      srcEnd = next.ws[next.ws.length - 1].end;
      len += addLen;
      if (len >= minLen && endsIdea(next.ws)) break; // satisfying close
    }
    // If we are still short, grow backwards for context (never past the previous candidate's end).
    if (len < minLen) {
      let k = i - 1;
      while (k >= 0 && len < minLen) {
        const prev = scored[k];
        const gap = starter.ws[0].start - prev.ws[prev.ws.length - 1].end;
        if (gap > MAX_GAP) break;
        const addLen = starter.ws[0].start - prev.ws[0].start;
        if (len + addLen > maxLen) break;
        group.unshift(prev);
        len = srcEnd - prev.ws[0].start;
        k--;
      }
    }
    if (len < minLen) continue;
    const sum = group.reduce((n, p) => n + p.score, 0);
    const closed = endsIdea(group[group.length - 1].ws) ? 1.2 : 0;
    const score = sum / Math.sqrt(group.length) + (hook ? 2.0 : 0) + closed;
    cands.push({ group, start: group[0].ws[0].start, end: srcEnd, score, len });
  }

  // Fallback: if nothing survived (sparse speech, lots of music), take plain contiguous windows
  // around the top-scoring phrases with a wider gap and a smaller minimum.
  if (cands.length === 0) {
    const topStarts = [...scored].map((p, i) => ({ i, score: p.score })).sort((a, b) => b.score - a.score).slice(0, 12).map((x) => x.i);
    const minAccept = Math.min(minLen, 10); // for quiet material we accept down to 10 s
    for (const i of topStarts) {
      const group = [scored[i]];
      let srcEnd = scored[i].ws[scored[i].ws.length - 1].end;
      let len = spanLen(scored[i].ws);
      for (let j = i + 1; j < scored.length && len < maxLen * 0.9; j++) {
        const gap = scored[j].ws[0].start - srcEnd;
        if (gap > 15) break;
        const addLen = (scored[j].ws[scored[j].ws.length - 1].end) - srcEnd;
        if (len + addLen > maxLen) break;
        srcEnd = scored[j].ws[scored[j].ws.length - 1].end;
        len = srcEnd - group[0].ws[0].start;
        group.push(scored[j]);
      }
      // Also grow backward a bit for context.
      let k = i - 1;
      while (k >= 0 && len < maxLen * 0.9) {
        const gap = group[0].ws[0].start - scored[k].ws[scored[k].ws.length - 1].end;
        if (gap > 15) break;
        const addLen = group[0].ws[0].start - scored[k].ws[0].start;
        if (len + addLen > maxLen) break;
        group.unshift(scored[k]);
        len = srcEnd - group[0].ws[0].start;
        k--;
      }
      if (len >= minAccept) {
        cands.push({ group, start: group[0].ws[0].start, end: srcEnd, score: group.reduce((n, p) => n + p.score, 0), len });
      }
    }
  }
  // Last-resort fallback: no gap filter at all — just take the top-score phrases as 1-2 phrase clips.
  if (cands.length === 0) {
    const sortedPh = [...scored].sort((a, b) => b.score - a.score).slice(0, maxShorts * 2);
    for (const p of sortedPh) {
      const len = spanLen(p.ws);
      if (len >= 3) cands.push({ group: [p], start: p.ws[0].start, end: p.ws[p.ws.length - 1].end, score: p.score, len });
    }
  }

  // Deduplicate overlapping candidates, keep the strongest first.
  cands.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of cands) {
    if (picked.every((p) => c.end <= p.start + 0.1 || c.start >= p.end - 0.1)) picked.push(c);
    if (picked.length >= maxShorts) break;
  }

  // Assemble: inside each candidate drop silences but keep phrases in their natural order.
  const shorts = picked.map((c) => {
    const grp = c.group.map((p) => ({ ...p, runs: runs(p.ws) }));
    return assemble(grp, words);
  }).filter((s) => s.length >= Math.min(5, minLen));  // never drop shorts below 5 s — the fallback already sized them

  // Return in source order so the viewer sees a coherent lineup.
  return { shorts: shorts.sort((a, b) => a.runs[0].s - b.runs[0].s), phrases: [] };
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
  hook = hook.charAt(0).toUpperCase() + hook.slice(1).replace(/[.,;:]+$/, '');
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
