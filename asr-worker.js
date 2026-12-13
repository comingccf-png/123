// Speech recognition in a background thread, so the page (counter, dots) never freezes.
import { pipeline, env } from './vendor/transformers/transformers.web.min.js';

// ORT wasm files from the same CDN — too big for Cloudflare Pages.
env.backends.onnx.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
// One thread: the multi-threaded runtime hangs while loading in Chromium workers (tested 2026-12-13).
env.backends.onnx.wasm.numThreads = 1;
const pipes = {}; // one loaded pipeline per model + device

const MODELS = {
  fastest: 'onnx-community/whisper-tiny_timestamped',
  fast:    'onnx-community/whisper-base_timestamped',
  accurate:'onnx-community/whisper-small_timestamped',
  max:     'onnx-community/whisper-large-v3-turbo_timestamped',
};

// Video card first (WebGPU, much faster), the processor (wasm) if there is no usable card.
async function hasGPU() {
  try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch { return false; }
}
async function load(model, device, onFile) {
  const key = model + '|' + device;
  if (pipes[key]) return pipes[key];
  const opts = device === 'webgpu'
    ? { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' } }
    : { device: 'wasm', dtype: 'q8' };
  const p = await pipeline('automatic-speech-recognition', MODELS[model], { ...opts, progress_callback: onFile });
  // A quick test run: some cards load the model but fail on the first real pass.
  await p(new Float32Array(16000), { task: 'transcribe', return_timestamps: 'word' });
  return (pipes[key] = p);
}

function quietest(s, from, to) {
  let best = to, bestE = Infinity;
  for (let i = from; i + 1600 <= to; i += 800) {
    let e = 0;
    for (let j = i; j < i + 1600; j += 8) e += s[j] * s[j];
    if (e < bestE) { bestE = e; best = i + 800; }
  }
  return best;
}

self.onmessage = async ({ data: { samples, language, model = 'accurate' } }) => {
  try {
    const files = {};
    const onFile = (p) => {
      if (p.status === 'progress' && p.total) {
        files[p.file] = [p.loaded, p.total];
        const [l, t] = Object.values(files).reduce((x, y) => [x[0] + y[0], x[1] + y[1]], [0, 0]);
        self.postMessage({ type: 'download', loaded: l, total: t });
      }
    };
    let asr = null, device = 'wasm';
    if (await hasGPU()) {
      try { asr = await load(model, 'webgpu', onFile); device = 'webgpu'; } catch (e) { console.warn('WebGPU failed, using CPU', e); }
    }
    if (!asr) asr = await load(model, 'wasm', onFile);
    self.postMessage({ type: 'device', device });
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
