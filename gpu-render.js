// Hardware video render via WebCodecs + Mediabunny.
// Decodes the source with the graphics card, composes 9:16 frames with blurred background
// and bakes subtitles on an OffscreenCanvas, then encodes AVC (H.264) in hardware.
// Falls back to ffmpeg wasm when the browser can't encode AVC here.
import {
  Input, BlobSource, ALL_FORMATS,
  Output, Mp4OutputFormat, BufferTarget,
  CanvasSource, AudioBufferSource,
  CanvasSink, AudioBufferSink,
  canEncodeVideo, getFirstEncodableVideoCodec,
  Quality,
} from './vendor/mediabunny/dist/mediabunny.min.mjs';

// Does this browser have a hardware AVC encoder for the chosen frame size?
export async function gpuAvailable(w, h) {
  try {
    const avc = await canEncodeVideo('avc', { width: w, height: h });
    if (!avc) return false;
    // Prefer hardware; if the browser can fall back to software, treat it as "yes" still.
    const codec = await getFirstEncodableVideoCodec(['avc'], { width: w, height: h });
    return codec === 'avc';
  } catch { return false; }
}

// One font registered for both captions and the hook plate.
let fontsReady = null;
function ensureFonts() {
  if (fontsReady) return fontsReady;
  fontsReady = (async () => {
    const faces = [
      new FontFace('Montserrat Black', `url(./vendor/fonts/Montserrat-Black.ttf) format('truetype')`, { weight: '900' }),
      new FontFace('DejaVu Sub', `url(./vendor/fonts/DejaVuSans-Bold.ttf) format('truetype')`, { weight: '700' }),
    ];
    for (const f of faces) {
      try { document.fonts.add(await f.load()); } catch {}
    }
  })();
  return fontsReady;
}

const FADE = 0.15; // seconds — soft fade through black between kept runs.
const upper = (s) => s.replace(/[.,!?…]+$/, '').toUpperCase();

// Draw captions for one output frame onto ctx (already scaled to outW×outH).
// t is the frame time in output seconds; words are already remapped to output time.
function drawCaption(ctx, t, words, style, font, outW, outH, hook) {
  const fname = font === 'dejavu' ? 'DejaVu Sub' : 'Montserrat Black';
  const base = outH > outW ? outH * 0.055 : Math.min(outW, outH) * 0.075;
  const size = Math.round(base * (style === 'pop' ? 1.25 : 1));
  const y = Math.round(outH * 0.7);

  // Hook plate at the top for the first 3 s.
  if (hook && t < 3) {
    const fs = Math.round(base * 0.62);
    ctx.font = `700 ${fs}px "${fname}", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const words2 = hook.replace(/[{}\\]/g, '').split(' ');
    const mid = Math.ceil(words2.length / 2);
    const lines = words2.length > 3 ? [words2.slice(0, mid).join(' '), words2.slice(mid).join(' ')] : [hook];
    const padX = fs * 0.5, padY = fs * 0.35, lineH = fs * 1.25;
    const widths = lines.map(l => ctx.measureText(l).width);
    const boxW = Math.max(...widths) + padX * 2;
    const boxH = lines.length * lineH + padY * 2;
    const boxY = Math.round(outH * 0.14);
    const boxX = Math.round(outW / 2 - boxW / 2);
    const fade = t < 0.15 ? t / 0.15 : t > 2.8 ? (3 - t) / 0.2 : 1;
    ctx.globalAlpha = Math.max(0, Math.min(1, fade));
    ctx.fillStyle = '#ffffff';
    const r = fs * 0.35;
    roundRect(ctx, boxX, boxY, boxW, boxH, r); ctx.fill();
    ctx.fillStyle = '#141414';
    lines.forEach((l, i) => ctx.fillText(l, outW / 2, boxY + padY + lineH * (i + 0.5)));
    ctx.globalAlpha = 1;
  }

  // Which word is on the screen now? Each word stays visible up to the next one.
  const idx = words.findIndex(w => t >= w.start && t < nextStart(words, w));
  if (idx < 0) return;

  const activeW = words[idx];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (style === 'karaoke') {
    const g = Math.floor(idx / 3) * 3;
    const grp = words.slice(g, g + 3).map(w => upper(w.text));
    const chars = grp.reduce((n, s) => n + s.length, 0) + grp.length - 1;
    const fs = Math.round(Math.min(size * 0.8, (outW * 0.9) / (chars * (font === 'dejavu' ? 0.68 : 0.8))));
    ctx.font = `900 ${fs}px "${fname}", sans-serif`;
    ctx.lineWidth = Math.max(2, fs / 16); ctx.strokeStyle = '#000000';
    const gap = ctx.measureText(' ').width;
    const total = grp.reduce((n, s) => n + ctx.measureText(s).width, 0) + gap * (grp.length - 1);
    let x = outW / 2 - total / 2;
    grp.forEach((s, j) => {
      const w = ctx.measureText(s).width;
      ctx.fillStyle = (g + j === idx) ? '#c8ff00' : '#ffffff';
      ctx.strokeText(s, x + w / 2, y);
      ctx.fillText(s, x + w / 2, y);
      x += w + gap;
    });
    return;
  }

  const text = upper(activeW.text);
  let scale = 1;
  if (style === 'pop') {
    const age = t - activeW.start;
    if (age < 0.09) scale = 0.8 + (age / 0.09) * 0.28;
    else if (age < 0.16) scale = 1.08 - ((age - 0.09) / 0.07) * 0.08;
  }
  const fs = Math.round(size * scale);
  ctx.font = `900 ${fs}px "${fname}", sans-serif`;
  const w = ctx.measureText(text).width;
  const outline = Math.max(2, fs / 16);

  if (style === 'box') {
    const padX = fs * 0.4, padY = fs * 0.25;
    ctx.fillStyle = 'rgba(0,0,0,0.78)';
    roundRect(ctx, outW / 2 - w / 2 - padX, y - fs / 2 - padY, w + padX * 2, fs + padY * 2, fs * 0.25);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, outW / 2, y);
    return;
  }

  ctx.lineWidth = outline; ctx.strokeStyle = '#000000';
  ctx.fillStyle = style === 'yellow' ? '#ffd700' : '#ffffff';
  ctx.strokeText(text, outW / 2, y);
  ctx.fillText(text, outW / 2, y);
}

function nextStart(words, w) {
  const i = words.indexOf(w);
  const nxt = words[i + 1];
  return nxt && nxt.start - w.end < 0.6 ? nxt.start : w.end + 0.15;
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Main render. Reads input via Mediabunny, draws composed frames on an OffscreenCanvas,
// pushes them to a hardware H.264 encoder, muxes MP4 in memory, returns Uint8Array.

// Face detector for speaker tracking. MediaPipe runs in any modern browser (loaded only when tracking is on,
// ~9 MB once). Falls back to the browser's own FaceDetector, and to no tracking if neither works.
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
async function loadFaceDetector() {
  try {
    const m = await import(`${MP}/vision_bundle.mjs`);
    const vision = await m.FilesetResolver.forVisionTasks(`${MP}/wasm`);
    const det = await m.FaceDetector.createFromOptions(vision, { baseOptions: { modelAssetPath: FACE_MODEL }, runningMode: 'IMAGE' });
    return { detect: async (c) => (det.detect(c).detections || []).map((d) => ({ boundingBox: { x: d.boundingBox.originX, width: d.boundingBox.width } })) };
  } catch (e) {
    console.warn('MediaPipe unavailable, trying the browser detector', e);
  }
  if (typeof window.FaceDetector === 'function') {
    const fd = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 4 });
    return { detect: (c) => fd.detect(c) };
  }
  return null;
}

export async function gpuRender(opts) {
  const { file, plan, vert, outW, outH, subs, style, font, hook, frameMode, pan } = opts;
  const onFrac = opts.onFrac || (() => {});
  if (subs) await ensureFonts();

  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const vTrack = await input.getPrimaryVideoTrack();
  const aTrack = await input.getPrimaryAudioTrack();
  if (!vTrack) throw new Error('no video track');

  // CanvasSink hands us decoded frames at native resolution.
  const srcW = await vTrack.getCodedWidth();
  const srcH = await vTrack.getCodedHeight();
  const sink = new CanvasSink(vTrack, { fit: 'fill', poolSize: 2 });
  const aSink = aTrack ? new AudioBufferSink(aTrack) : null;

  // Output canvas we encode from.
  const canvas = new OffscreenCanvas(outW, outH);
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  // Small buffer for the blurred background in fit mode.
  const bgW = Math.round(outW / 4), bgH = Math.round(outH / 4);
  const bgCanvas = new OffscreenCanvas(bgW, bgH);
  const bgCtx = bgCanvas.getContext('2d', { alpha: false });

  // Build the output file in memory.
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const vSource = new CanvasSource(canvas, { codec: 'avc', bitrate: pickVideoBitrate(outW, outH) });
  output.addVideoTrack(vSource, { frameRate: 30 });
  const aSource = aTrack ? new AudioBufferSource({ codec: 'aac', bitrate: 128000 }) : null;
  if (aSource) output.addAudioTrack(aSource);
  await output.start();

  const totalLen = plan.length;
  let runOffset = 0;
  // Speaker tracking: uses the browser's face detector when it exists (Chrome/Edge); otherwise the pan stays.
  const faceDetector = opts.faceTrack ? await loadFaceDetector() : null;
  let faceX = null, frameNo = 0;
  // plan.words are timestamped assuming each run is simply glued end-to-end.
  // The real output overlaps runs by FADE, so a word in run r appears r*FADE seconds EARLIER
  // than its plan time. Shift the words once up front so the captions match the audio.
  const words = [];
  {
    let out = 0;
    for (let r = 0; r < plan.runs.length; r++) {
      const runDur = plan.runs[r].e - plan.runs[r].s;
      const shift = r * FADE;
      for (const w of (plan.words || [])) {
        if (w.start >= out - 0.01 && w.start < out + runDur + 0.01) {
          words.push({ ...w, start: Math.max(0, w.start - shift), end: Math.max(0, w.end - shift) });
        }
      }
      out += runDur;
    }
  }
  // A freeze-frame of the end of the previous run, for the FADE-second blend at the next cut.
  let prevCanvas = null, prevCtx = null, prevSig = null;
  // Set at the start of each run: skip the intro fade when scene barely changes (same shot continues).
  let skipFadeIn = false;
  // We build the audio for the whole short in one buffer with overlap-adds, then push it once.
  const perRunAudio = [];

  // Tiny signature canvas (8x8) for cheap scene-similarity checks.
  const sigW = 8, sigH = 14;
  const sigCanvas = new OffscreenCanvas(sigW, sigH);
  const sigCtx = sigCanvas.getContext('2d', { alpha: false });
  function currentSignature() {
    sigCtx.drawImage(canvas, 0, 0, sigW, sigH);
    return sigCtx.getImageData(0, 0, sigW, sigH).data;
  }
  function diffSig(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i]-b[i]) + Math.abs(a[i+1]-b[i+1]) + Math.abs(a[i+2]-b[i+2]);
    return s / ((a.length / 4) * 3); // 0..255
  }

  function snapshotPrev() {
    if (!prevCanvas) {
      prevCanvas = new OffscreenCanvas(outW, outH);
      prevCtx = prevCanvas.getContext('2d', { alpha: false });
    }
    prevCtx.drawImage(canvas, 0, 0);
  }

  // Framing helpers (fit = whole frame on a blurred background; fill = 9:16 centre-crop with pan).
  function compose(srcCanvas) {
    if (vert && frameMode === 'fit') {
      // Blurred background: enlarge to cover, draw small, then upscale with filter.
      const scale = Math.max(bgW / srcW, bgH / srcH);
      const dw = srcW * scale, dh = srcH * scale;
      bgCtx.filter = 'none';
      bgCtx.drawImage(srcCanvas, (bgW - dw) / 2, (bgH - dh) / 2, dw, dh);
      ctx.filter = 'blur(12px) brightness(0.92)';
      ctx.drawImage(bgCanvas, 0, 0, outW, outH);
      ctx.filter = 'none';
      // Sharp foreground: fit width.
      const fw = outW, fh = Math.round(srcH * (outW / srcW));
      ctx.drawImage(srcCanvas, 0, (outH - fh) / 2, fw, fh);
    } else if (vert) {
      // Centre-crop with pan (0..1) over the extra width.
      const outAR = outW / outH, srcAR = srcW / srcH;
      let sx = 0, sy = 0, sw = srcW, sh = srcH;
      if (srcAR > outAR) {
        sw = srcH * outAR; sx = (srcW - sw) * pan;
        if (faceX != null) sx = Math.max(0, Math.min(srcW - sw, faceX - sw / 2)); // keep the speaker's head centred
      } else {
        sh = srcW / outAR; sy = (srcH - sh) / 2;
      }
      ctx.filter = 'none';
      ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
    } else {
      ctx.filter = 'none';
      ctx.drawImage(srcCanvas, 0, 0, outW, outH);
    }
  }

  // Iterate the kept runs in order; video and audio copied in parallel per run so memory stays low.
  for (let r = 0; r < plan.runs.length; r++) {
    const run = plan.runs[r];
    const runDur = run.e - run.s;

    // --- Video: walk decoded frames of this run. Skip the last FADE seconds; those come back as
    //     a dissolve on top of the next run's intro, so the cut feels soft instead of abrupt. ---
    const isFirst = r === 0, isLast = r === plan.runs.length - 1;
    const useFadeOut = !isLast;
    let firstFrameChecked = false;
    for await (const wrap of sink.canvases(run.s, run.e)) {
      if (opts.cancelled && opts.cancelled()) throw new Error('cancelled');
      if (faceDetector && (frameNo++ % 10 === 0)) {
        try {
          const faces = await faceDetector.detect(wrap.canvas);
          if (faces.length) {
            const big = faces.reduce((a, b) => (b.boundingBox.width > a.boundingBox.width ? b : a));
            const cx = big.boundingBox.x + big.boundingBox.width / 2;
            faceX = faceX == null ? cx : faceX * 0.75 + cx * 0.25;
          }
        } catch { /* detector failed on this frame: keep the last position */ }
      }
      const srcT = wrap.timestamp;
      const localT = srcT - run.s;              // 0..runDur
      // Skip frames that belong to the last-FADE tail: we re-use the freeze-frame over the next run.
      if (useFadeOut && localT > runDur - FADE) {
        snapshotPrev(); prevSig = currentSignature();
        continue;
      }
      const outT = localT + runOffset;
      if (outT < -0.01) continue;
      const stamp = Math.max(0, outT);
      const dur = Math.max(1 / 60, wrap.duration || 1 / 30);
      compose(wrap.canvas);
      // On the first frame of a non-first run: compare with the previous run's last frame.
      // If the scene barely changed (same shot across the cut), skip the dissolve entirely.
      if (!firstFrameChecked && !isFirst && prevSig) {
        const sig = currentSignature();
        skipFadeIn = diffSig(sig, prevSig) < 18; // 0..255 scale; 18 ≈ "same shot"
        firstFrameChecked = true;
      }
      if (subs && words.length) drawCaption(ctx, outT, words, style, font, outW, outH, hook ? plan.hook : '');
      // In the first FADE seconds, draw the previous run's last frame on top with fading alpha —
      // a simple freeze-frame dissolve. No second decoder needed; blends smoothly on the GPU.
      if (!isFirst && prevCanvas && !skipFadeIn && localT < FADE) {
        const k = Math.min(1, localT / FADE);
        ctx.globalAlpha = 1 - k;
        ctx.drawImage(prevCanvas, 0, 0, outW, outH);
        ctx.globalAlpha = 1;
      }
      // Remember the very last emitted composed frame too (in case the tail was skipped before snapshot).
      if (useFadeOut && localT > runDur - FADE - 0.05) { snapshotPrev(); prevSig = currentSignature(); }
      await vSource.add(stamp, dur);
      onFrac(Math.min(0.99, outT / totalLen));
    }

    // --- Audio: pull buffers, resample once per run to 48 kHz stereo and keep them for later overlap-add. ---
    if (aSink) {
      const chunks = [];
      for await (const b of aSink.buffers(run.s, run.e)) chunks.push(b.buffer);
      perRunAudio.push(chunks.length ? await concatResample(chunks, 48000, 2) : null);
    }

    runOffset += runDur - (isLast ? 0 : FADE);
  }

  // Overlap-add every run's audio into one buffer with equal-power crossfades at each junction.
  if (aSource) {
    const rate = 48000, channels = 2;
    const nFade = Math.round(FADE * rate);
    const starts = [];
    let cursor = 0;
    for (let r = 0; r < perRunAudio.length; r++) {
      starts.push(cursor);
      if (perRunAudio[r]) cursor += perRunAudio[r].length - (r < perRunAudio.length - 1 ? nFade : 0);
    }
    const out = new AudioBuffer({ numberOfChannels: channels, sampleRate: rate, length: cursor });
    for (let r = 0; r < perRunAudio.length; r++) {
      const buf = perRunAudio[r]; if (!buf) continue;
      const s0 = starts[r];
      const fadeIn = r > 0 ? nFade : 0;
      const fadeOut = r < perRunAudio.length - 1 ? nFade : 0;
      for (let c = 0; c < channels; c++) {
        const src = buf.getChannelData(c);
        const dst = out.getChannelData(c);
        for (let i = 0; i < src.length; i++) {
          const pos = s0 + i;
          if (pos < 0 || pos >= dst.length) continue;
          let g = 1;
          if (i < fadeIn) g *= Math.sin((i / fadeIn) * Math.PI / 2);     // equal-power up
          const tail = src.length - i;
          if (tail <= fadeOut) g *= Math.sin((tail / fadeOut) * Math.PI / 2); // equal-power down
          dst[pos] += src[i] * g;
        }
      }
    }
    await aSource.add(out);
  }

  vSource.close();
  if (aSource) aSource.close();
  await output.finalize();
  await input.dispose();
  const buf = output.target.buffer;
  onFrac(1);
  return new Uint8Array(buf);
}


// Concatenate several AudioBuffers end to end and resample to the target rate/channels.
async function concatResample(bufs, rate, channels) {
  const srcRate = bufs[0].sampleRate;
  const srcCh = bufs[0].numberOfChannels;
  const totalSrcFrames = bufs.reduce((n, b) => n + b.length, 0);
  // One source buffer to feed OfflineAudioContext (it does the rate conversion for us).
  const src = new AudioBuffer({ length: totalSrcFrames, sampleRate: srcRate, numberOfChannels: srcCh });
  let off = 0;
  for (const b of bufs) {
    for (let c = 0; c < srcCh; c++) {
      src.copyToChannel(b.getChannelData(Math.min(c, b.numberOfChannels - 1)), c, off);
    }
    off += b.length;
  }
  const outFrames = Math.ceil(totalSrcFrames * rate / srcRate);
  const ctx = new OfflineAudioContext({ numberOfChannels: channels, length: outFrames, sampleRate: rate });
  const node = ctx.createBufferSource();
  node.buffer = src;
  // If the source is mono but we want stereo, a plain channel splitter/merger pair works: easier way is a gain node — stereo output of mono source already duplicates.
  node.connect(ctx.destination);
  node.start();
  return await ctx.startRendering();
}

function pickVideoBitrate(w, h) {
  // Rough: 720p ~5.5 Mbit, 1080p ~9 Mbit — close to what libx264 crf 21 superfast gives.
  if (h <= 1280 && w <= 1280) return 5_500_000;
  return 9_000_000;
}
