// Speech -> word timings in the visitor's browser (Whisper via transformers.js), then an ASS subtitle file:
// one word at a time, white bold, thin black outline, centre at 70 % of the height.
let worker = null;

// Runs Whisper in asr-worker.js. onProgress(fraction 0..1, newWords[], kind) keeps the page informed.
export function transcribe(samples, language, onStatus = () => {}, onProgress = () => {}, model = 'accurate') {
  if (!worker) worker = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    const words = [];
    worker.onmessage = ({ data: m }) => {
      if (m.type === 'download') { onStatus(`${Math.round(m.loaded / 1e6)} / ${Math.round(m.total / 1e6)} MB`); onProgress(m.loaded / m.total, [], 'download'); }
      else if (m.type === 'words') { words.push(...m.words); onProgress(m.frac, m.words, 'asr'); }
      else if (m.type === 'device') onStatus(m.device);
      else if (m.type === 'done') resolve(words);
      else if (m.type === 'error') reject(new Error(m.message));
    };
    worker.onerror = (e) => reject(new Error(e.message || 'worker error'));
    const copy = samples.slice(); // the worker gets its own copy (transferred, no extra memory kept here)
    worker.postMessage({ samples: copy, language, model }, [copy.buffer]);
  });
}

const t = (s) => {
  s = Math.max(0, s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = (s % 60).toFixed(2).padStart(5, '0');
  return `${h}:${String(m).padStart(2, '0')}:${sec}`;
};

// Subtitle looks. ASS colours are &HAABBGGRR.
export const SUB_STYLES = {
  classic: 'Классика: белые, обводка',
  yellow: 'Жёлтые, обводка',
  karaoke: 'Караоке: 3 слова, текущее салатовое',
  box: 'На чёрной плашке',
  pop: 'Крупные с прыжком',
};

export function toAss(words, width, height, style = 'classic', title = '', font = 'montserrat') {
  const fname = font === 'dejavu' ? 'DejaVu Sans' : 'Montserrat Black', bold = font === 'dejavu' ? -1 : 0;
  const small = Math.min(width, height);
  const size = Math.round((height > width ? height * 0.055 : small * 0.075) * (style === 'pop' ? 1.25 : 1));
  const outline = Math.max(2, Math.round(size / 16));
  const white = '&H00FFFFFF', black = '&H00000000';
  const primary = style === 'yellow' ? '&H0000D7FF' : white;
  const border = style === 'box' ? 3 : 1; // 3 = opaque box behind text
  const back = style === 'box' ? '&H20000000' : black;
  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: H,${fname},${Math.round(size * 0.62)},&H00141414,&H00141414,&H00FFFFFF,&H00FFFFFF,-1,0,0,0,100,100,0,0,3,${Math.round(size / 3)},0,8,60,60,${Math.round(height * 0.14)}
Style: W,${fname},${size},${primary},${white},${style === 'box' ? back : black},${back},${bold},0,0,0,100,100,0,0,${border},${style === 'box' ? Math.round(size / 4) : outline},${style === 'pop' ? 3 : 0},5,20,20,0

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const y = Math.round(height * 0.7), x = Math.round(width / 2);
  const clean = (w) => w.text.replace(/[{}\\]/g, '').toUpperCase();
  const endOf = (i) => {
    // Hold each word until the next one starts (hard swap), unless there is a real pause.
    const w = words[i], next = words[i + 1];
    return next && next.start - w.end < 0.6 ? next.start : w.end + 0.15;
  };
  let lines;
  if (style === 'karaoke') {
    // Groups of 3 words on screen; the word being said is lime, the others white.
    lines = [];
    for (let g = 0; g < words.length; g += 3) {
      const grp = words.slice(g, g + 3);
      // Fit the whole group into 90 % of the width (bold caps are ~0.68 em wide per letter).
      const chars = grp.reduce((n, o) => n + clean(o).length, 0) + grp.length - 1;
      const fs = Math.round(Math.min(size * 0.8, (width * 0.9) / (chars * (font === 'dejavu' ? 0.68 : 0.8))));
      grp.forEach((w, k) => {
        const text = grp.map((o, j) => (j === k ? `{\\c&H0000FFC8&}${clean(o)}{\\c&H00FFFFFF&}` : clean(o))).join(' ');
        lines.push(`Dialogue: 0,${t(w.start)},${t(endOf(g + k))},W,,0,0,0,,{\\pos(${x},${y})\\fs${fs}}${text}`);
      });
    }
  } else {
    lines = words.map((w, i) => {
      const fx = style === 'pop' ? '\\fscx80\\fscy80\\t(0,90,\\fscx108\\fscy108)\\t(90,160,\\fscx100\\fscy100)' : '';
      return `Dialogue: 0,${t(w.start)},${t(endOf(i))},W,,0,0,0,,{\\pos(${x},${y})${fx}}${clean(w)}`;
    });
  }
  if (title && style !== 'none') {
    // Hook headline: dark text on a white plate near the top for the first 3 seconds, wrapped to 2 lines.
    const words2 = title.replace(/[{}\\]/g, '').split(' ');
    const mid = Math.ceil(words2.length / 2);
    const txt = words2.length > 3 ? words2.slice(0, mid).join(' ') + '\\N' + words2.slice(mid).join(' ') : title;
    lines.unshift(`Dialogue: 1,${t(0)},${t(3)},H,,0,0,0,,{\\fad(120,200)}${txt}`);
  }
  return head + lines.join('\n') + '\n';
}
