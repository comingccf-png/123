// Finds the best 20-50 s pieces of a long video for Shorts, from word timings and loudness.
// No paid AI: a score made of speech pace, loudness, emotion marks and "hook" words.
export const HOOKS = [
  // ru
  'секрет', 'никто', 'никогда', 'всегда', 'самый', 'самая', 'самое', 'главн', 'ошибк', 'правд', 'шок', 'внимани',
  'представь', 'почему', 'зачем', 'как ', 'смотри', 'оказалось', 'вдруг', 'деньг', 'миллион', 'лучш', 'худш', 'запомни',
  // en
  'secret', 'never', 'always', 'nobody', 'best', 'worst', 'why', 'how', 'mistake', 'truth', 'imagine', 'money', 'million',
  'crazy', 'insane', 'actually', 'suddenly', 'look',
];

export function loudness(samples, rate, from, to) {
  const a = Math.max(0, Math.floor(from * rate)), b = Math.min(samples.length, Math.floor(to * rate));
  if (b <= a) return { mean: 0, peaks: 0 };
  const win = Math.floor(rate / 2); // 0.5 s windows
  const rms = [];
  for (let i = a; i + win <= b; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j += 4) s += samples[j] * samples[j];
    rms.push(Math.sqrt(s / (win / 4)));
  }
  const mean = rms.reduce((x, y) => x + y, 0) / (rms.length || 1);
  const peaks = rms.filter((r) => r > mean * 1.6).length / (rms.length || 1);
  return { mean, peaks };
}

export function findMoments(words, samples, rate, duration, opts = {}) {
  const minLen = opts.minLen ?? 20, maxLen = opts.maxLen ?? 50, count = opts.count ?? 5;
  if (!words.length) return [];

  // Places where a clip may start or end: sentence ends and pauses.
  const cuts = [0];
  for (let i = 0; i < words.length - 1; i++) {
    const endsSentence = /[.!?…]$/.test(words[i].text);
    const pause = words[i + 1].start - words[i].end > 0.6;
    if (endsSentence || pause) cuts.push(i + 1);
  }

  const globalLoud = loudness(samples, rate, 0, duration).mean || 1;
  const cands = [];
  for (const si of cuts) {
    const t0 = Math.max(0, words[si].start - 0.15);
    for (const ei of cuts) {
      if (ei <= si) continue;
      const last = words[ei - 1];
      const t1 = Math.min(duration, last.end + 0.3);
      const len = t1 - t0;
      if (len < minLen) continue;
      if (len > maxLen) break;
      const ws = words.slice(si, ei);
      const text = ws.map((w) => w.text).join(' ');
      const lower = text.toLowerCase();
      const pace = ws.length / len; // words per second
      const loud = loudness(samples, rate, t0, t1);
      let gaps = 0;
      for (let k = 1; k < ws.length; k++) gaps += Math.max(0, ws[k].start - ws[k - 1].end - 0.4);
      const hooks = HOOKS.reduce((n, h) => n + (lower.includes(h) ? 1 : 0), 0);
      const marks = (text.match(/[?!]/g) || []).length + (text.match(/\d/g) || []).length * 0.3;
      // Opening strength: a hook in the first 3 seconds matters most for Shorts.
      const opening = ws.filter((w) => w.start < t0 + 3).map((w) => w.text.toLowerCase()).join(' ');
      const openHook = HOOKS.some((h) => opening.includes(h)) || /\?/.test(opening) ? 1 : 0;
      const score = Math.min(pace, 3.5) * 1.0 + (loud.mean / globalLoud) * 1.2 + loud.peaks * 2
        + Math.min(hooks, 5) * 0.5 + Math.min(marks, 6) * 0.3 + openHook * 1.0
        - (gaps / len) * 6 - Math.abs(len - 35) / 35 * 0.5;
      cands.push({ start: t0, end: t1, score, text });
    }
  }

  // Best first, no overlaps.
  cands.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of cands) {
    if (picked.every((p) => c.end <= p.start || c.start >= p.end)) picked.push(c);
    if (picked.length >= count) break;
  }
  return picked.sort((a, b) => b.score - a.score);
}
