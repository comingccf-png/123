import { FFmpeg } from './vendor/ffmpeg/index.js';
import { fetchFile } from './vendor/util/index.js';
import { transcribe, toAss } from './subs.js';
import { planShorts, planEdit } from './auto.js';
import { T, applyI18n, uiLang } from './i18n.js';
import { saveCut, listCuts, cutURL, deleteCut, usedBytes, LIMIT } from './storage.js';

let fontReady = false;
async function ensureFont(ff) {
  if (fontReady) return;
  await ff.createDir('/fonts').catch(() => {});
  await ff.writeFile('/fonts/DejaVuSans-Bold.ttf', await fetchFile('./vendor/fonts/DejaVuSans-Bold.ttf'));
  fontReady = true;
}

const $ = (id) => document.getElementById(id);
const video = $('video'), frame = $('frame'), pan = $('pan'), status = $('status');
let file = null, start = 0, end = 0, ffmpeg = null;
let inName = null, allWords = null; // input written to ffmpeg once; full-video transcript from auto mode

applyI18n();
$('uiLang').value = uiLang();
const SPEECH = { ru: 'russian', en: 'english', es: 'spanish', pt: 'portuguese', de: 'german', fr: 'french' };
$('lang').value = SPEECH[uiLang()] || 'auto';
$('uiLang').onchange = () => { applyI18n($('uiLang').value); $('lang').value = SPEECH[uiLang()]; refreshModeTexts(); renderProfile(); };
const speechLang = () => ($('lang').value === 'auto' ? null : $('lang').value);

const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const vertical = () => document.querySelector('input[name=fmt]:checked').value === 'vertical';

function load(f) {
  if (!f || !f.type.startsWith('video/')) return;
  file = f;
  video.src = URL.createObjectURL(f);
  $('editor').hidden = false;
  $('download').hidden = true;
  inName = null; allWords = null;
  $('results').hidden = true; $('moments').innerHTML = '';
  $('progress').hidden = true;
  document.body.classList.add('working');
  $('fname').textContent = f.name;
  window.scrollTo({ top: 0 });
}

video.addEventListener('loadedmetadata', () => {
  start = 0; end = Math.min(video.duration, 60);
  $('startLbl').textContent = fmt(start); $('endLbl').textContent = fmt(end);
  drawFrame();
});

// Yellow box shows which 9:16 part of the picture goes into the clip.
function drawFrame() {
  if (!video.videoWidth || (typeof mode !== 'undefined' && mode === 'video')) { frame.hidden = true; return; }
  frame.hidden = false;
  const box = video.getBoundingClientRect();
  const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
  const shownW = video.videoWidth * scale, shownH = video.videoHeight * scale;
  const offX = (box.width - shownW) / 2;
  const w = Math.min(shownH * 9 / 16, shownW);
  frame.style.width = w + 'px';
  frame.style.left = offX + (shownW - w) * pan.value / 100 + 'px';
}
pan.addEventListener('input', drawFrame);
window.addEventListener('resize', drawFrame);
document.querySelectorAll('input[name=fmt]').forEach((r) => r.addEventListener('change', drawFrame));

$('setStart').onclick = () => { start = video.currentTime; if (end <= start) end = Math.min(video.duration, start + 30); update(); };
$('setEnd').onclick = () => { end = video.currentTime; if (end <= start) start = Math.max(0, end - 30); update(); };
function update() { $('startLbl').textContent = fmt(start); $('endLbl').textContent = fmt(end); }

$('file').addEventListener('change', (e) => load(e.target.files[0]));
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); load(e.dataTransfer.files[0]); });

async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  status.textContent = 'Загружаю видеоредактор (один раз, ~30 МБ)…';
  ffmpeg = new FFmpeg();
  ffmpeg.on('progress', ({ progress }) => {
    if (progress > 0 && progress <= 1 && !phase) status.textContent = `Обработка: ${Math.round(progress * 100)} %`;
  });
  const base = new URL('./vendor/core/', location.href).href;
  await ffmpeg.load({ coreURL: base + 'ffmpeg-core.js', wasmURL: base + 'ffmpeg-core.wasm' });
  return ffmpeg;
}

$('export').onclick = async () => {
  if (!file || end <= start) return;
  const btn = $('export'); btn.disabled = true; $('download').hidden = true;
  try {
    const ff = await getFFmpeg();
    const input = await writeInput(ff);
    const p = (pan.value / 100).toFixed(3);
    let vf = vertical()
      ? `crop='min(iw,ih*9/16)':ih:'(iw-min(iw,ih*9/16))*${p}':0,scale=1080:1920,setsar=1`
      : 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1';
    const seg = ['-ss', start.toFixed(2), '-i', input, '-t', (end - start).toFixed(2)];

    if ($('subs').checked) {
      let words;
      if (allWords) {
        words = allWords.filter((w) => w.start >= start - 0.05 && w.end <= end + 0.3)
          .map((w) => ({ ...w, start: w.start - start, end: w.end - start }));
      } else {
        status.textContent = 'Достаю звук…';
        const samples = await audio(ff, seg);
        words = await transcribe(samples, speechLang(), (s) => (status.textContent = s));
      }
      if (words.length) {
        const w = vertical() ? 1080 : video.videoWidth - (video.videoWidth % 2);
        const h = vertical() ? 1920 : video.videoHeight - (video.videoHeight % 2);
        await ensureFont(ff);
        await ff.writeFile('subs.ass', new TextEncoder().encode(toAss(words, w, h, $('subStyle').value)));
        vf += ',subtitles=subs.ass:fontsdir=/fonts';
      }
    }

    status.textContent = 'Обработка…';
    await ff.exec([...seg,
      '-vf', vf, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k',
      '-movflags', '+faststart', 'out.mp4']);
    const data = await ff.readFile('out.mp4');
    await ff.deleteFile('out.mp4');
    if (!data.length) throw new Error('пустой результат');
    const a = $('download');
    a.href = URL.createObjectURL(new Blob([data.buffer], { type: 'video/mp4' }));
    a.hidden = false;
    status.textContent = `✓ ${(data.length / 1e6).toFixed(1)} MB`;
  } catch (e) {
    console.error(e);
    status.textContent = T('err.fail') + ' ' + e.message;
  } finally { btn.disabled = false; }
};

async function writeInput(ff) {
  if (inName) return inName;
  const ext = (file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
  inName = 'in.' + ext;
  await ff.writeFile(inName, await fetchFile(file));
  return inName;
}

async function audio(ff, seg) {
  await ff.exec([...seg, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'audio.raw']);
  const raw = await ff.readFile('audio.raw');
  await ff.deleteFile('audio.raw');
  return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
}

// Auto mode: one click -> ready Shorts. Pauses and boring phrases are cut out, the rest glued, subtitled.
// ---- Progress: one big number + a reel of frames. The number runs at an even pace: its speed is
// re-estimated from the real progress (time left = elapsed / done * (1 - done)), so it never jumps or stalls.
const STEPS = { audio: [0, 0.03], asr: [0.03, 0.4], pick: [0.4, 0.42], build: [0.42, 1] };
let phase = null, buildSlice = [0, 1];
let est = 60, real = 0, shown = 0, t0 = 0, last = 0, timer = null, finishing = false;
function resetProgress() {
  real = 0; shown = 0; finishing = false; t0 = last = performance.now();
  est = Math.max(20, (video.duration || 60) * 1.2); // first guess of the total time, seconds
  $('pct').textContent = '0';
  $('pstep').innerHTML = `${T(mode === 'shorts' ? 'p.shorts' : 'p.video').replace(/…$/, '')}<span class="dots"><i></i><i></i><i></i></span>`;
  clearInterval(timer); timer = setInterval(stepNumber, 100);
  drawReel(0);
}
function setStep(name) { phase = name; setFrac(0); }
function setFrac(f) {
  if (!phase) return;
  const [a, b] = STEPS[phase];
  f = Math.max(0, Math.min(1, f));
  if (phase === 'build') f = buildSlice[0] + (buildSlice[1] - buildSlice[0]) * f;
  real = Math.max(real, a + (b - a) * f);
}
function finishProgress() { finishing = true; }
function stepNumber() {
  const now = performance.now(), dt = (now - last) / 1000, el = (now - t0) / 1000;
  last = now;
  let speed;
  if (finishing) speed = 60; // run the last bit to 100 in a second or two
  else {
    // Ease the total-time estimate toward what the real progress suggests, so the pace changes gently.
    if (real > 0.05) est += (el / real - est) * 0.05;
    speed = Math.min(4, (100 - shown) / Math.max(3, est - el));
  }
  let next = shown + speed * dt;
  if (!finishing) next = Math.min(next, 99, real * 100 + 8); // never far ahead of the real work
  shown = Math.max(shown, next);
  if (finishing && shown >= 100) { shown = 100; clearInterval(timer); }
  $('pct').textContent = String(Math.floor(shown));
  drawReel(shown);
}
function drawReel(v) { $('glass').style.setProperty('--f', v.toFixed(1)); }

let mode = 'shorts';
function refreshModeTexts() { $('findMoments').textContent = T(mode === 'shorts' ? 'btn.shorts' : 'btn.video'); }
$('subStyle').onchange = () => ($('subs').checked = $('subStyle').value !== 'none');
document.querySelectorAll('.modes button').forEach((b) => b.onclick = () => {
  mode = b.dataset.mode;
  document.querySelectorAll('.modes button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
  document.querySelectorAll('.opt[data-for]').forEach((o) => (o.hidden = o.dataset.for !== mode));
  refreshModeTexts();
  $('subStyle').value = mode === 'video' ? 'none' : 'classic'; $('subs').checked = mode !== 'video';
  drawFrame();
});

// Auto mode: one click -> ready Shorts or one clean video.
$('findMoments').onclick = async () => {
  if (!file) return;
  const btn = $('findMoments'); btn.disabled = true; $('export').disabled = true;
  const ol = $('moments'); ol.innerHTML = ''; $('results').hidden = true;
  $('progress').hidden = false; resetProgress(); status.textContent = '';
  $('progress').scrollIntoView({ behavior: 'smooth', block: 'center' });
  try {
    const ff = await getFFmpeg();
    const input = await writeInput(ff);
    setStep('audio');
    const samples = await audio(ff, ['-i', input]);
    setStep('asr');
    allWords = await transcribe(samples, speechLang(), () => {}, (f, fresh, kind) => { if (kind !== 'download') setFrac(f); });
    setStep('pick');
    let items;
    if (mode === 'shorts') {
      const [mn, mx] = $('len').value.split('-').map(Number);
      const short = video.duration < 90;
      ({ shorts: items } = planShorts(allWords, samples, 16000, video.duration,
        short ? { minLen: 5, maxLen: mx, count: 2 } : { minLen: mn, maxLen: mx, count: Number($('count').value) }));
    } else {
      const plan = planEdit(allWords, samples, 16000, video.duration, $('strength').value);
      items = plan ? [plan] : [];
    }
    setFrac(1);
    if (!items.length) { $('pstep').textContent = T('err.nospeech'); return; }
    setStep('build');
    const vert = mode === 'shorts';
    $('resTitle').textContent = T(vert ? 'res.shorts' : 'res.video');
    $('moments').classList.toggle('wide', !vert);
    for (let i = 0; i < items.length; i++) {
      buildSlice = [i / items.length, (i + 1) / items.length];
      setFrac(0);
      const data = await renderShort(ff, input, items[i], (f) => setFrac(f), vert);
      addResult(i, items[i], data, vert);
    }
    buildSlice = [0, 1]; setFrac(1); finishProgress();
    $('pstep').textContent = vert ? `${T('done.shorts')}: ${items.length}` : `${T('done.video')}: ${fmt(items[0].removed)}`;
    renderProfile();
    $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    console.error(e);
    $('pstep').textContent = T('err.fail') + ' ' + e.message;
  } finally { btn.disabled = false; $('export').disabled = false; phase = null; if (!finishing) clearInterval(timer); }
};

function cropFilter(vert = vertical()) {
  const p = (pan.value / 100).toFixed(3);
  return vert
    ? `crop='min(iw,ih*9/16)':ih:'(iw-min(iw,ih*9/16))*${p}':0,scale=1080:1920,setsar=1`
    : 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1';
}

async function renderShort(ff, input, plan, onFrac = () => {}, vert = vertical()) {
  const parts = [];
  for (let k = 0; k < plan.runs.length; k++) {
    const r = plan.runs[k], name = `p${k}.mp4`;
    await ff.exec(['-ss', r.s.toFixed(3), '-i', input, '-t', (r.e - r.s).toFixed(3), '-vf', cropFilter(vert),
      '-r', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-c:a', 'aac', '-ar', '48000', '-ac', '2', name]);
    parts.push(name);
    onFrac((k + 1) / (plan.runs.length + 2));
  }
  await ff.writeFile('list.txt', new TextEncoder().encode(parts.map((n) => `file '${n}'`).join('\n')));
  const args = ['-f', 'concat', '-safe', '0', '-i', 'list.txt'];
  let vf = 'null';
  if ($('subs').checked && plan.words.length) {
    const w = vert ? 1080 : video.videoWidth - (video.videoWidth % 2);
    const h = vert ? 1920 : video.videoHeight - (video.videoHeight % 2);
    await ensureFont(ff);
    await ff.writeFile('subs.ass', new TextEncoder().encode(toAss(plan.words, w, h, $('subStyle').value, vert && $('hook').checked ? plan.hook : '')));
    vf = 'subtitles=subs.ass:fontsdir=/fonts';
  }
  await ff.exec([...args, '-vf', vf, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart', 'short.mp4']);
  onFrac(1);
  const data = await ff.readFile('short.mp4');
  for (const n of [...parts, 'list.txt', 'short.mp4']) await ff.deleteFile(n).catch(() => {});
  if (!data.length) throw new Error('пустой результат');
  return data;
}

function addResult(i, plan, data, vert = true) {
  const ol = $('moments');
  const url = URL.createObjectURL(new Blob([data.buffer], { type: 'video/mp4' }));
  const li = document.createElement('li');
  li.innerHTML = `<video src="${url}" controls playsinline preload="metadata"></video>
    <div><span class="n">${vert ? `${T('short')} ${i + 1} · ${Math.round(plan.length)} ${T('sec')}` : `${fmt(plan.length)} ${T('instead')} ${fmt(video.duration)}`}</span>
    <span class="hook"></span><span class="txt"></span></div>
    <div class="two"><a class="btn" href="${url}" download="${vert ? `sok-short-${i + 1}` : 'sok-video'}.mp4">${T('res.dl')}</a><button class="copy">${T('res.copy')}</button></div>`;
  li.querySelector('.hook').textContent = vert ? plan.hook || '' : '';
  li.querySelector('.txt').textContent = plan.text;
  li.querySelector('.copy').onclick = async (e) => {
    await navigator.clipboard.writeText(postText(plan)).catch(() => {});
    e.target.textContent = T('res.copied'); setTimeout(() => (e.target.textContent = T('res.copy')), 1500);
  };
  ol.appendChild(li);
  saveCut(data, { name: (file?.name || 'video').replace(/\.[^.]+$/, ''), kind: vert ? 'short' : 'video', length: plan.length, text: plan.text.slice(0, 200) })
    .then((saved) => { if (!saved) $('pstep').textContent = T('prof.full'); renderProfile(); });
  $('results').hidden = false;
}

// Ready-to-paste post: the hook as a title, a short teaser, hashtags from the most frequent long words.
function postText(plan) {
  const words = plan.text.toLowerCase().match(/[\p{L}]{6,}/gu) || [];
  const freq = {};
  for (const w of words) freq[w] = (freq[w] || 0) + 1;
  const tags = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w]) => '#' + w);
  const teaser = plan.text.split(/(?<=[.!?…])\s+/).slice(0, 2).join(' ').slice(0, 220);
  return `${(plan.hook || '').replace(/…$/, '')}\n\n${teaser}\n\n#shorts ${tags.join(' ')}`.trim();
}

$('saveAll').onclick = async () => {
  for (const a of document.querySelectorAll('#moments a[download]')) { a.click(); await new Promise((r) => setTimeout(r, 400)); }
};

// ---- Profile: "My cuts" ----
const gb = (b) => (b / 1024 ** 3).toFixed(b < 1024 ** 3 ? 2 : 1) + ' GB';
async function renderProfile() {
  const list = await listCuts();
  const used = list.reduce((n, c) => n + c.size, 0);
  $('usage').textContent = list.length ? `${list.length}` : '';
  $('meterBar').style.width = Math.min(100, used / LIMIT * 100).toFixed(2) + '%';
  $('meterText').textContent = `${gb(used)} ${T('prof.of')} 10 GB`;
  const ol = $('saved');
  ol.innerHTML = '';
  $('savedEmpty').hidden = list.length > 0;
  for (const c of list) {
    const li = document.createElement('li');
    const url = await cutURL(c.id).catch(() => null);
    if (!url) continue;
    li.innerHTML = `<video src="${url}" controls playsinline preload="metadata"></video>
      <div><span class="n"></span><span class="txt"></span></div>
      <div class="two"><a class="btn" href="${url}" download="${c.id}.mp4">${T('res.dl')}</a><button data-del="${c.id}">${T('prof.del')}</button></div>`;
    if (c.kind === 'video') li.querySelector('video').style.aspectRatio = '16 / 9';
    li.querySelector('.n').textContent = `${c.name} · ${Math.round(c.length)} ${T('sec')} · ${(c.size / 1e6).toFixed(1)} MB`;
    li.querySelector('.txt').textContent = c.text || '';
    li.querySelector('[data-del]').onclick = async () => { await deleteCut(c.id); renderProfile(); };
    ol.appendChild(li);
  }
}
$('openProfile').onclick = () => {
  $('profile').hidden = false; document.body.classList.add('in-profile');
  renderProfile(); window.scrollTo({ top: 0 });
};
$('closeProfile').onclick = () => { $('profile').hidden = true; document.body.classList.remove('in-profile'); };
renderProfile();

// Hero: the filler drains out of the track once, then the shorts appear.
const press = document.querySelector('.press');
if (press) setTimeout(() => press.classList.add('pressed'), 500);

// Installable app + faster repeat visits.
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});
