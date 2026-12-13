// Speech recognition in a background thread, so the page (counter, dots) never freezes.
import { pipeline, env } from './vendor/transformers/transformers.web.min.js';

env.backends.onnx.wasm.wasmPaths = new URL('./vendor/ort/', self.location.href).href;
let asr = null;

function quietest(s, from, to) {
  let best = to, bestE = Infinity;
  for (let i = from; i + 1600 <= to; i += 800) {
    let e = 0;
    for (let j = i; j < i + 1600; j += 8) e += s[j] * s[j];
    if (e < bestE) { bestE = e; best = i + 800; }
  }
  return best;
}

self.onmessage = async ({ data: { samples, language } }) => {
  try {
    if (!asr) {
      const files = {};
      asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base_timestamped', {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (p) => {
          if (p.status === 'progress' && p.total) {
            files[p.file] = [p.loaded, p.total];
            const [l, t] = Object.values(files).reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]);
            self.postMessage({ type: 'download', loaded: l, total: t });
          }
        },
      });
    }
    // Own 28 s pieces, cut at the quietest spot near the edge, so progress can be reported.
    const rate = 16000, piece = 28 * rate;
    let pos = 0;
    while (pos < samples.length) {
      let end = Math.min(samples.length, pos + piece);
      if (end < samples.length) end = quietest(samples, end - 2 * rate, end);
      const off = pos / rate;
      const out = await asr(samples.subarray(pos, end), { ...(language ? { language } : {}), task: 'transcribe', return_timestamps: 'word' });
      const words = (out.chunks || [])
        .map((c) => ({ text: c.text.trim(), start: c.timestamp[0] + off, end: (c.timestamp[1] ?? c.timestamp[0] + 0.4) + off }))
        .filter((w) => w.text);
      pos = end;
      self.postMessage({ type: 'words', words, frac: pos / samples.length });
    }
    self.postMessage({ type: 'done' });
  } catch (e) {
    self.postMessage({ type: 'error', message: String(e?.message || e) });
  }
};
