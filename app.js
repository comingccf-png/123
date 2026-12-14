import { FFmpeg } from './vendor/ffmpeg/index.js';
import { fetchFile } from './vendor/util/index.js';
import { transcribe, toAss } from './subs.js';
import { planShorts, planEdit } from './auto.js';
import { T, applyI18n, uiLang } from './i18n.js';
import { saveCut, listCuts, cutURL, deleteCut, usedBytes, LIMIT } from './storage.js';
let _gpuMod = null;
async function gpuMod() { return _gpuMod || (_gpuMod = await import('./gpu-render.js')); }

let fontReady = false;
async function ensureFont(ff) {
  if (fontReady) return;
  await ff.createDir('/fonts').catch(() => {});
  await ff.writeFile('/fonts/DejaVuSans-Bold.ttf', await fetchFile('./vendor/fonts/DejaVuSans-Bold.ttf'));
  await ff.writeFile('/fonts/Montserrat-Black.ttf', await fetchFile('./vendor/fonts/Montserrat-Black.ttf'));
  fontReady = true;
}

const $ = (id) => document.getElementById(id);
const video = $('video'), frame = $('frame'), pan = $('pan'), status = $('status');
let file = null, start = 0, end = 0, ffmpeg = null;
let inName = null, allWords = null; // input written to ffmpeg once; full-video transcript from auto mode


// Remember the user's choices between visits so they don't re-pick everything each time.
const PREFS_KEYS = ['speed', 'quality', 'subStyle', 'subFont', 'frameMode', 'len', 'lenMin', 'lenMax', 'count', 'lang', 'strength', 'hook', 'subs', 'emailTo', 'faceTrack'];
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem('SOK_PREFS') || '{}');
    for (const k of PREFS_KEYS) {
      const el = document.getElementById(k); if (!el || !(k in p)) continue;
      if (el.type === 'checkbox') el.checked = !!p[k]; else el.value = p[k];
    }
    if (p.mode && ['shorts','video'].includes(p.mode)) {
      const b = document.querySelector('.modes button[data-mode=' + p.mode + ']'); if (b) b.click();
    }
  } catch {}
}
function savePrefs() {
  try {
    const out = {};
    for (const k of PREFS_KEYS) { const el = document.getElementById(k); if (el) out[k] = el.type === 'checkbox' ? el.checked : el.value; }
    out.mode = (typeof mode !== 'undefined') ? mode : 'shorts';
    localStorage.setItem('SOK_PREFS', JSON.stringify(out));
  } catch {}
}
// Smart default for the speech model based on UI language: Russian/Spanish/Portuguese benefit
// a lot from a bigger model, so we start at Accurate (small) there; English — Fast (base).
function defaultSpeedForLang() {
  const lang = (document.getElementById('uiLang').value || 'ru');
  return (lang === 'en') ? 'fast' : 'accurate';
}

applyI18n();
$('uiLang').value = uiLang();
if (!localStorage.getItem('SOK_PREFS')) { try { const sp = document.getElementById('speed'); if (sp) sp.value = defaultSpeedForLang(); } catch {} }
loadPrefs();
// Save on any change.
document.addEventListener('change', (e) => { if (e.target && e.target.id && PREFS_KEYS.includes(e.target.id)) savePrefs(); });

const SPEECH = { ru: 'russian', en: 'english', es: 'spanish', pt: 'portuguese', de: 'german', fr: 'french' };
$('lang').value = SPEECH[uiLang()] || 'auto';
$('uiLang').onchange = () => { applyI18n($('uiLang').value); $('lang').value = SPEECH[uiLang()]; refreshModeTexts(); renderProfile();

 if (typeof subPreview === 'function') subPreview(); };
const speechLang = () => ($('lang').value === 'auto' ? null : $('lang').value);

// Cloud list: metadata of cuts made on other devices (the videos themselves stay on those devices).
async function renderCloud() {
  const fb = window.__fb; if (!fb) return;
  let items = [];
  try { items = await fb.listMeta(); } catch (e) { console.warn('cloud list failed', e); return; }
  const local = new Set((await listCuts()).map((c) => c.id));
  const others = items.filter((m) => !local.has(m.id));
  const ol = $('cloudList'); ol.innerHTML = '';
  $('cloudTitle').hidden = !others.length; $('cloudNote').hidden = !others.length; ol.hidden = !others.length;
  for (const m of others) {
    const li = document.createElement('li');
    li.innerHTML = '<div><span class="n"></span><span class="txt"></span></div>';
    li.querySelector('.n').textContent = `${m.name || 'нарезка'} · ${Math.round(m.length || 0)} ${T('sec')} · ${new Date(m.savedAt || 0).toLocaleDateString()}`;
    li.querySelector('.txt').textContent = m.text || '';
    ol.appendChild(li);
  }
}

// Optional Google Sign-In. The import is dynamic so the page cost is zero
// when the user hasn't dropped a firebase-config.json into the site.
import('./firebase-auth.js').then(async (fb) => {
  await fb.onUser((user) => {
    const chip = document.getElementById('userChip');
    const btn  = document.getElementById('signIn');
    if (user) {
      if (btn) btn.hidden = true; if (chip) chip.hidden = false;
      document.getElementById('userPic').src = user.photoURL || '';
      document.getElementById('userName').textContent = user.displayName || user.email || '';
      document.getElementById('accPic').src = user.photoURL || '';
      document.getElementById('accName').textContent = user.displayName || '';
      document.getElementById('accMail').textContent = user.email || '';
      document.getElementById('accUser').hidden = false; document.getElementById('accGuest').hidden = true;
      renderProfile(); renderCloud();
    } else {
      if (btn) btn.hidden = !fb.isReady(); if (chip) chip.hidden = true;
      document.getElementById('accUser').hidden = true; document.getElementById('accGuest').hidden = false;
      document.getElementById('cloudTitle').hidden = true; document.getElementById('cloudNote').hidden = true; document.getElementById('cloudList').hidden = true;
    }
  });
  const btn = document.getElementById('signIn');
  const sheet = document.getElementById('authSheet');
  const showErr = (msg) => { const el = document.getElementById('authErr'); el.textContent = msg; el.hidden = !msg; };
  const closeSheet = () => { sheet.hidden = true; showErr(''); };
  if (btn) btn.onclick = () => { sheet.hidden = false; document.getElementById('authGo').focus(); };
  document.getElementById('authClose').onclick = closeSheet;
  document.getElementById('authLater').onclick = closeSheet;
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });
  document.getElementById('authGo').onclick = async () => {
    showErr('');
    try { await fb.signIn(); closeSheet(); }
    catch (e) { showErr('Вход не выполнен: ' + (e && (e.message || e.code)) + '. Попробуйте ещё раз или откройте сайт в обычном браузере.'); }
  };
  document.getElementById('accSignOut').onclick = () => fb.signOutUser();
  document.getElementById('accSignIn').onclick = () => { document.getElementById('authSheet').hidden = false; document.getElementById('authGo').focus(); };
  const chipEl = document.getElementById('userChip'); if (chipEl) chipEl.onclick = () => $('openProfile').click();
  window.__renderCloud = renderCloud;
  window.__fb = fb;
});


const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

// Browser notification + flashing tab title when the long cutting is done, so the user can leave the tab.
let notifPermTried = false;
async function askNotif() {
  if (notifPermTried) return;
  notifPermTried = true;
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') { try { await Notification.requestPermission(); } catch {} }
}
let titleTimer = null;
function flashTitle(text) {
  clearInterval(titleTimer);
  const orig = document.title;
  let on = true;
  titleTimer = setInterval(() => { document.title = on ? text : orig; on = !on; }, 1200);
  const stop = () => { clearInterval(titleTimer); document.title = orig; document.removeEventListener('visibilitychange', stop); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) stop(); });
}

// Fire-and-forget email notification via the user's Cloudflare Worker.
async function sendEmailDone(count) {
  const url = localStorage.getItem('SOK_EMAIL_URL');
  const to = (document.getElementById('emailTo')?.value || '').trim();
  if (!url || !to) return;
  try {
    await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: to,
        subject: 'SOK: нарезка готова',
        message: `Готово ${count} ${count === 1 ? 'нарезка' : 'нарезок'}. Откройте сайт, чтобы скачать.`,
      }),
    });
  } catch {}
}

// Anonymous stats: one counter per event per day (see firebase-auth.js). Never blocks the page.
let stage = 'landing'; // where the visitor is now: landing -> uploaded -> working -> done
const stat = (field, n = 1) => { import('./firebase-auth.js').then((m) => m.stat(field, n)).catch(() => {}); };
if (!sessionStorage.getItem('sokVisit')) { sessionStorage.setItem('sokVisit', '1'); stat('visits'); }
// If the page closes before a result, count where the visitor left.
window.addEventListener('pagehide', () => { if (stage !== 'done') stat('left_' + stage); });
function notifyDone(count) {
  sendEmailDone(count);
  stage = 'done'; stat('done'); stat('shorts', count); stat(usedDevice === 'webgpu' ? 'engine_gpu' : 'engine_cpu');
  const text = count > 1 ? `SOK · ${count} ${T('short').toLowerCase()}, ${T('n.done')}` : `SOK · ${T('n.ready')}`;
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification(text, { body: T('n.body'), icon: './icon.svg', tag: 'sok-done' }); } catch {}
  }
  if (document.hidden) flashTitle('🟠 ' + text);
}

const vertical = () => document.querySelector('input[name=fmt]:checked').value === 'vertical';

function load(f) {
  stage = 'uploaded'; stat('uploads');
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
  // Heads-up before the user waits: very long videos, and big files on phones.
  const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  const bigFile = file && file.size > 700 * 1024 * 1024;
  const longOnPhone = mobile && video.duration > 15 * 60;
  if (bigFile || longOnPhone || video.duration > 2 * 3600) {
    const msg = video.duration > 2 * 3600 ? T('warn.long') : longOnPhone ? T('warn.phone') : T('warn.big');
    status.textContent = msg;
  }
  start = 0; end = Math.min(video.duration, 60);
  $('startLbl').textContent = fmt(start); $('endLbl').textContent = fmt(end);
  drawFrame();
});

// Yellow box shows which 9:16 part of the picture goes into the clip.
function drawFrame() {
  if (!video.videoWidth || (typeof mode !== 'undefined' && mode === 'video') || $('frameMode').value === 'fit') { frame.hidden = true; return; }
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
$('frameMode').addEventListener('change', drawFrame);
window.addEventListener('resize', drawFrame);
document.querySelectorAll('input[name=fmt]').forEach((r) => r.addEventListener('change', drawFrame));

$('setStart').onclick = () => { start = video.currentTime; if (end <= start) end = Math.min(video.duration, start + 30); update(); };
$('setEnd').onclick = () => { end = video.currentTime; if (end <= start) start = Math.max(0, end - 30); update(); };
function update() { $('startLbl').textContent = fmt(start); $('endLbl').textContent = fmt(end); }

$('file').addEventListener('change', (e) => load(e.target.files[0]));
$('cancelBtn').onclick = () => { window.__cancel = true; $('cancelBtn').disabled = true; };
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); load(e.dataTransfer.files[0]); });

let usedDevice = null; // 'webgpu' (video card) or 'wasm' (processor), reported by the speech worker
let onTime = null; // seconds of output encoded so far, for the progress counter
async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  status.textContent = 'Загружаю видеоредактор (один раз, ~30 МБ)…';
  const make = () => {
    const f = new FFmpeg();
    f.on('progress', ({ progress, time }) => {
      if (onTime && time > 0) onTime(time / 1e6);
      if (progress > 0 && progress <= 1 && !phase) status.textContent = `${Math.round(progress * 100)} %`;
    });
    return f;
  };
  ffmpeg = make();
  // Big wasm files live on a public CDN so this project fits Cloudflare Pages' 25 MB/file limit.
  const base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm/';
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
    let vf = cropFilter(vertical());
    const seg = ['-ss', start.toFixed(2), '-i', input, '-t', (end - start).toFixed(2)];

    if ($('subs').checked) {
      let words;
      if (allWords) {
        words = allWords.filter((w) => w.start >= start - 0.05 && w.end <= end + 0.3)
          .map((w) => ({ ...w, start: w.start - start, end: w.end - start }));
      } else {
        status.textContent = 'Достаю звук…';
        const samples = normalizeMono(await audio(ff, seg));
        words = await transcribe(samples, speechLang(), (s) => { if (s !== 'webgpu' && s !== 'wasm') status.textContent = s; }, () => {}, $('speed').value);
      }
      if (words.length) {
        const { w, h } = outSize(vertical());
        await ensureFont(ff);
        await ff.writeFile('subs.ass', new TextEncoder().encode(toAss(words, w, h, $('subStyle').value, '', $('subFont').value)));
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


// Peak-normalize mono samples so quiet recordings aren't guessed as silence by Whisper.
function normalizeMono(samples) {
  let peak = 1e-6;
  for (let i = 0; i < samples.length; i += 32) { const a = Math.abs(samples[i]); if (a > peak) peak = a; }
  if (peak > 0.95) return samples; // already loud
  const g = Math.min(8, 0.9 / peak);
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i] * g));
  return out;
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
  { const sp = $('speed').value, q720 = $('quality').value === '720'; const mult = sp === 'fastest' ? 0.9 : sp === 'fast' ? (q720 ? 1.4 : 1.7) : sp === 'accurate' ? (q720 ? 2.4 : 2.8) : 4.0; est = Math.max(20, (video.duration || 60) * mult); } // first guess of the total time, seconds (measured on a 7-min podcast)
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
  // Ahead of the real work: brake smoothly instead of stopping dead (the editor reports progress in bursts).
  if (!finishing) speed *= Math.max(0.06, Math.min(1, 1 - (shown - real * 100 - 4) / 16));
  let next = shown + speed * dt;
  if (!finishing) next = Math.min(next, 99);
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
  drawFrame(); subPreview();
});

// Auto mode: one click -> ready Shorts or one clean video.
// Step 2 of shorts: show the found moments with checkboxes and editable titles.
function showPicks(ff, input, items) {
  window.__pick = { ff, input, items };
  finishProgress();
  $('pstep').textContent = T('pick.ready');
  $('results').hidden = false; $('moments').innerHTML = '';
  const list = $('pickList'); list.innerHTML = '';
  items.forEach((it, i) => {
    const li = document.createElement('li');
    li.innerHTML = '<input type="checkbox" checked aria-label="' + T('pick.use') + '"><div><div class="meta"></div><input type="text" maxlength="90"><div class="snip"></div></div>';
    li.querySelector('.meta').textContent = `${T('short')} ${i + 1} · ${Math.round(it.length)} ${T('sec')}`;
    li.querySelector('input[type=text]').value = it.hook || '';
    li.querySelector('.snip').textContent = (it.text || '').slice(0, 220);
    list.appendChild(li);
  });
  $('pickBox').hidden = false;
  $('resTitle').textContent = T('res.shorts');
  $('pickBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('buildPick').onclick = async () => {
  const P = window.__pick; if (!P) return;
  const rows = [...document.querySelectorAll('#pickList li')];
  const chosen = rows.map((li, i) => ({ i, on: li.querySelector('input[type=checkbox]').checked, hook: li.querySelector('input[type=text]').value.trim() }))
    .filter((r) => r.on);
  if (!chosen.length) { $('pstep').textContent = T('pick.none'); return; }
  const btn = $('buildPick'); btn.disabled = true; $('export').disabled = true;
  window.__cancel = false; $('cancelBtn').hidden = false;
  $('pickBox').hidden = true; $('moments').innerHTML = ''; $('results').hidden = false;
  $('progress').hidden = false; resetProgress(); usedDevice = null; phase = 'build';
  $('moments').classList.toggle('wide', false);
  try {
    setStep('build');
    for (let k = 0; k < chosen.length; k++) {
      if (window.__cancel) { $('pstep').textContent = T('pick.stopped'); break; }
      const plan = P.items[chosen[k].i];
      if (chosen[k].hook) plan.hook = chosen[k].hook.replace(/[{}\\]/g, '');
      buildSlice = [k / chosen.length, (k + 1) / chosen.length];
      setFrac(0);
      const data = await renderShort(P.ff, P.input, plan, (f) => setFrac(f), true);
      addResult(k, plan, data, true);
    }
    buildSlice = [0, 1]; setFrac(1); finishProgress();
    const took = Math.round((performance.now() - t0) / 1000);
    $('pstep').textContent = `${T('done.shorts')}: ${chosen.length} · ${Math.floor(took / 60)}:${String(took % 60).padStart(2, '0')} · ${T(usedDevice === 'webgpu' ? 'dev.gpu' : 'dev.cpu')}`;
    renderProfile(); notifyDone(chosen.length);
    $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    console.error(e); $('pstep').textContent = window.__cancel ? T('pick.stopped') : T('err.fail') + ' ' + e.message;
  } finally { btn.disabled = false; $('export').disabled = false; $('cancelBtn').hidden = true; phase = null; if (!finishing) clearInterval(timer); }
};

$('findMoments').onclick = async () => { askNotif(); stage = 'working'; stat('runs');
  if (!file) return;
  const btn = $('findMoments'); btn.disabled = true; $('export').disabled = true; window.__cancel = false; $('cancelBtn').hidden = false;
  const ol = $('moments'); ol.innerHTML = ''; $('results').hidden = true;
  $('progress').hidden = false; resetProgress(); status.textContent = ''; usedDevice = null;
  $('progress').scrollIntoView({ behavior: 'smooth', block: 'center' });
  try {
    const ff = await getFFmpeg();
    const input = await writeInput(ff);
    setStep('audio');
    const samples = normalizeMono(await audio(ff, ['-i', input]));
    setStep('asr');
    const cacheKey = [file.name, file.size, file.lastModified, $('speed').value, speechLang() || 'auto'].join('|');
    if (window.__asrKey === cacheKey && window.__asrWords) {
      allWords = window.__asrWords; setFrac(0.4); // same file and settings: reuse the transcript
    } else {
      allWords = await transcribe(samples, speechLang(), (m) => { if (m === 'webgpu' || m === 'wasm') usedDevice = m; }, (f, fresh, kind) => { if (kind !== 'download') setFrac(f); }, $('speed').value);
      window.__asrKey = cacheKey; window.__asrWords = allWords;
    }
    setStep('pick');
    let items;
    if (mode === 'shorts') {
      const [mn, mx] = lenRange();
      const short = video.duration < 90;
      ({ shorts: items } = planShorts(allWords, samples, 16000, video.duration,
        short ? { minLen: 5, maxLen: mx, count: 2 } : { minLen: mn, maxLen: mx, count: Number($('count').value) }));
    } else {
      const plan = planEdit(allWords, samples, 16000, video.duration, $('strength').value);
      items = plan ? [plan] : [];
    }
    setFrac(1);
    if (!items.length) { $('pstep').textContent = T('err.nospeech'); return; }
    if (mode === 'shorts') { showPicks(ff, input, items); return; } // user chooses, then builds
    setStep('build');
    const vert = mode === 'shorts';
    $('resTitle').textContent = T(vert ? 'res.shorts' : 'res.video');
    $('moments').classList.toggle('wide', !vert);
    for (let i = 0; i < items.length; i++) {
      if (window.__cancel) { $('pstep').textContent = 'Остановлено. Готовые шортсы сохранены ниже.'; break; }
      buildSlice = [i / items.length, (i + 1) / items.length];
      setFrac(0);
      const data = await renderShort(ff, input, items[i], (f) => setFrac(f), vert);
      addResult(i, items[i], data, vert);
    }
    buildSlice = [0, 1]; setFrac(1); finishProgress();
    $('pstep').textContent = vert ? `${T('done.shorts')}: ${items.length}` : `${T('done.video')}: ${fmt(items[0].removed)}`;
    const took = Math.round((performance.now() - t0) / 1000);
    $('pstep').textContent += ` · ${Math.floor(took / 60)}:${String(took % 60).padStart(2, '0')} · ${T(usedDevice === 'webgpu' ? 'dev.gpu' : 'dev.cpu')}`;
    renderProfile();
    notifyDone(items.length);
    $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    console.error(e);
    $('pstep').textContent = window.__cancel ? T('pick.stopped') : T('err.fail') + ' ' + e.message;
  } finally { btn.disabled = false; $('export').disabled = false; $('cancelBtn').hidden = true; phase = null; if (!finishing) clearInterval(timer); }
};

// Output size from the quality choice: 720p renders about twice as fast as 1080p.
function outSize(vert = vertical()) {
  const hd = $('quality').value === '720';
  if (vert) return hd ? { w: 720, h: 1280 } : { w: 1080, h: 1920 };
  let w = video.videoWidth, h = video.videoHeight;
  if (hd && h > 720) { w = Math.round(w * 720 / h); h = 720; }
  return { w: w - (w % 2), h: h - (h % 2) };
}

function cropFilter(vert = vertical()) {
  const p = (pan.value / 100).toFixed(3);
  const { w, h } = outSize(vert);
  if (vert && $('frameMode').value === 'fit') {
    // Whole frame in the middle (everyone in the shot), the same picture enlarged and blurred above and below.
    // The background is blurred at quarter size, which is much faster in the browser.
    return `split[a][b];[a]scale=${w / 4}:${h / 4}:force_original_aspect_ratio=increase,crop=${w / 4}:${h / 4},boxblur=8:2,scale=${w}:${h},eq=brightness=-0.08[bg];`
      + `[b]scale=${w}:-2[fg];[bg][fg]overlay=0:(H-h)/2,setsar=1`;
  }
  return vert
    ? `crop='min(iw,ih*9/16)':ih:'(iw-min(iw,ih*9/16))*${p}':0,scale=${w}:${h},setsar=1`
    : `scale=${w}:${h},setsar=1`;
}

// One ffmpeg pass per short: every kept piece is opened as its own (seeked) input, the pieces are joined
// with the concat filter, then framing and subtitles are applied once and encoded once.
let gpuChecked = null;
// GPU detection is handled inline with the lazy-loaded gpu-render module.

async function renderShort(ff, input, plan, onFrac = () => {}, vert = vertical()) {
  const { w, h } = outSize(vert);
  // Try the hardware path first: WebCodecs + Mediabunny.
  const g = await gpuMod(); if (await g.gpuAvailable(w, h).catch(()=>false)) {
    try {
      const data = await g.gpuRender({
        cancelled: () => !!window.__cancel,
        file, plan, vert, outW: w, outH: h,
        subs: $('subs').checked, style: $('subStyle').value, font: $('subFont').value,
        hook: vert && $('hook').checked, frameMode: ($('faceTrack').checked && vert) ? 'fill' : $('frameMode').value, pan: pan.value / 100,
        faceTrack: $('faceTrack').checked && vert,
        onFrac,
      });
      if (!data || !data.length) throw new Error('empty result');
      usedDevice = 'webgpu';
      return data;
    } catch (e) {
      if (window.__cancel) throw e; // stopped by the user: no fallback
      console.warn('gpu render failed, falling back to ffmpeg:', e);
      gpuChecked[`${w}x${h}`] = false;
    }
  }
  return renderShortFF(ff, input, plan, onFrac, vert);
}

async function renderShortFF(ff, input, plan, onFrac = () => {}, vert = vertical()) {
  const args = [];
  plan.runs.forEach((r) => args.push('-ss', r.s.toFixed(3), '-t', (r.e - r.s).toFixed(3), '-i', input));
  const n = plan.runs.length;
  const ins = plan.runs.map((_, k) => `[${k}:v][${k}:a]`).join('');
  let tail = '';
  if ($('subs').checked && plan.words.length) {
    const { w, h } = outSize(vert);
    await ensureFont(ff);
    await ff.writeFile('subs.ass', new TextEncoder().encode(toAss(plan.words, w, h, $('subStyle').value, vert && $('hook').checked ? plan.hook : '', $('subFont').value)));
    tail = ',subtitles=subs.ass:fontsdir=/fonts';
  }
  const graph = `${ins}concat=n=${n}:v=1:a=1[cv][ca];[cv]fps=30,${cropFilter(vert)}${tail}[vo]`;
  onTime = (t) => onFrac(Math.min(0.99, t / Math.max(1, plan.length)));
  try {
    await ff.exec([...args, '-filter_complex', graph, '-map', '[vo]', '-map', '[ca]',
      '-c:v', 'libx264', '-preset', 'superfast', '-crf', '21', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
      '-movflags', '+faststart', 'short.mp4']);
  } finally { onTime = null; }
  onFrac(1);
  const data = await ff.readFile('short.mp4');
  for (const f of ['short.mp4', 'subs.ass']) await ff.deleteFile(f).catch(() => {});
  if (!data.length) throw new Error('empty result');
  return data;
}

// SRT subtitles from word timings: cues of up to 7 words, a new cue after a pause.
function toSrt(words) {
  const ts = (x) => { const ms = Math.round(Math.max(0, x) * 1000); const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60, r = ms % 1000; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(r).padStart(3, '0')}`; };
  const cues = []; let cur = [];
  const flush = () => { if (cur.length) cues.push(cur); cur = []; };
  words.forEach((w, k) => {
    const prev = words[k - 1];
    if (prev && (w.start - prev.end > 0.8 || cur.length >= 7)) flush();
    cur.push(w);
  });
  flush();
  return cues.map((c, n) => `${n + 1}\n${ts(c[0].start)} --> ${ts(c[c.length - 1].end)}\n${c.map((w) => w.text).join(' ')}\n`).join('\n');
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
  if (vert && plan.words && plan.words.length) {
    const srt = URL.createObjectURL(new Blob([toSrt(plan.words)], { type: 'application/x-subrip' }));
    const a = document.createElement('a'); a.className = 'btn'; a.href = srt; a.download = `sok-short-${i + 1}.srt`; a.textContent = T('srt.dl');
    li.querySelector('.two').appendChild(a);
  }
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
const STOP = new Set(('которого которые который которая которое которых совсем этого этому этими потому поэтому просто очень вообще именно сейчас тогда здесь там тоже будет было были есть может можно нужно ещё даже потом также всегда никогда иногда когда чтобы чтоб кстати короче конечно теперь сегодня вопрос ответ думаю знаешь понимаешь говорю говорит говорят their there which about would could should these those where being after before while still really actually think going thing things people'.split(' ')));
function postText(plan) {
  const words = (plan.text.toLowerCase().match(/[\p{L}]{6,}/gu) || []).filter((w) => !STOP.has(w));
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

// Welcome banner when a visitor comes from a marketplace listing (?src=playerok, ?src=funpay, ?src=vk, ...).
(() => {
  try {
    const src = new URLSearchParams(location.search).get('src');
    if (!src) return;
    localStorage.setItem('SOK_SRC', src);
    const name = { playerok: 'Playerok', funpay: 'FunPay', vk: 'ВКонтакте', tg: 'Telegram' }[src] || src;
    const el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;z-index:50;left:50%;top:14px;transform:translateX(-50%);background:var(--juice);color:#fff;padding:10px 16px;border-radius:999px;font:600 13px var(--body);box-shadow:0 10px 24px -8px rgba(29,27,24,.35);display:flex;align-items:center;gap:10px;max-width:92vw';
    el.innerHTML = `✓ Привет с ${name}! Доступ открыт, можно жать «Выжать видео». <button aria-label="Закрыть" style="background:none;border:0;color:#fff;cursor:pointer;font-size:18px;line-height:1;padding:0 2px">×</button>`;
    el.querySelector('button').onclick = () => el.remove();
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 9000);
  } catch {}
})();
// Hero: the filler drains out of the track once, then the shorts appear.
const press = document.querySelector('.press');
if (press) setTimeout(() => press.classList.add('pressed'), 500);

// Installable app + faster repeat visits.
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Own length: "custom" in the list shows two number fields (seconds).
function lenRange() {
  if ($('len').value !== 'custom') return $('len').value.split('-').map(Number);
  let a = Math.max(5, Number($('lenMin').value) || 15), b = Math.max(a + 5, Number($('lenMax').value) || 60);
  return [a, Math.min(b, 180)];
}
$('len').addEventListener('change', () => ($('lenCustom').hidden = $('len').value !== 'custom'));

// Live subtitle preview over the loaded video: words swap like in the real short, in the chosen style and font.
let pvTimer = null;
function subPreview() {
  const box = $('subPreview'), st = $('subStyle').value;
  clearInterval(pvTimer);
  if (st === 'none' || !video.videoWidth) { box.hidden = true; return; }
  box.hidden = false;
  box.className = `subpv s-${st} f-${$('subFont').value}`;
  const words = (allWords && allWords.length ? allWords.slice(0, 9).map((w) => w.text) : T('sub.sample').split(' '))
    .map((w) => w.replace(/[.,!?…]+$/, '').toUpperCase()).filter(Boolean);
  let k = 0;
  const show = () => {
    if (st === 'karaoke') {
      const g = Math.floor(k / 3) * 3, grp = words.slice(g, g + 3);
      box.innerHTML = grp.map((w, j) => `<span${g + j === k ? ' class="cur"' : ''}>${w}</span>`).join(' ');
    } else {
      box.innerHTML = `<span${st === 'pop' ? ' class="pop"' : ''}>${words[k]}</span>`;
    }
    k = (k + 1) % words.length;
  };
  show(); pvTimer = setInterval(show, 450);
  // Place it at 70 % of the shown picture's height.
  const r = video.getBoundingClientRect(), sc = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const shownH = video.videoHeight * sc, top = (r.height - shownH) / 2;
  box.style.top = top + shownH * 0.7 + 'px';
  box.style.fontSize = Math.max(14, shownH * 0.075) + 'px';
}
['subStyle', 'subFont'].forEach((id) => $(id).addEventListener('change', subPreview));
video.addEventListener('loadedmetadata', subPreview);
window.addEventListener('resize', subPreview);

// Theme toggle: browser theme by default; a click picks the opposite and remembers it.
$('themeBtn').onclick = () => {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
};

// Scroll reveal for the landing blocks (quiet fade-up, staggered per group).
(() => {
  const groups = [['.how li', 0.08], ['.who article', 0.08], ['.faq details', 0.05], ['.facts li', 0.06]];
  const items = [];
  for (const [sel, step] of groups) {
    document.querySelectorAll(sel).forEach((el, i) => { el.classList.add('rv'); el.style.setProperty('--d', (i * step) + 's'); items.push(el); });
  }
  if (!('IntersectionObserver' in window)) { items.forEach((el) => el.classList.add('in')); return; }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
  items.forEach((el) => io.observe(el));
})();

// Load a video by a direct file link (the file must allow browser access, i.e. CORS).
// Platform pages (YouTube and similar) are not supported.
(() => {
  const form = document.getElementById('urlForm'); if (!form) return;
  const msg = document.getElementById('urlMsg');
  const say = (text) => { msg.textContent = text; msg.hidden = !text; };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    let u; try { u = new URL(document.getElementById('urlIn').value.trim()); } catch { say(T('url.bad')); return; }
    if (u.protocol !== 'https:') { say(T('url.https')); return; }
    if (!/\.(mp4|webm|mov|m4v)(\?|$)/i.test(u.pathname)) { say(T('url.ext')); return; }
    const btn = document.getElementById('urlGo'); btn.disabled = true; say(T('url.loading'));
    try {
      const r = await fetch(u.href, { mode: 'cors' });
      if (!r.ok) throw new Error('http ' + r.status);
      const len = Number(r.headers.get('content-length') || 0);
      if (len > 1.5 * 1024 ** 3) throw new Error('too big');
      const blob = await r.blob();
      if (blob.size > 1.5 * 1024 ** 3) throw new Error('too big');
      const name = decodeURIComponent(u.pathname.split('/').pop() || 'video.mp4');
      say('');
      load(new File([blob], name, { type: blob.type || 'video/mp4' }));
    } catch (err) {
      say(String(err.message).includes('too big') ? T('url.big') : T('url.cors'));
    } finally { btn.disabled = false; }
  });
})();

// Opened from the hero button in its own tab: go straight to the drop zone.
if (new URLSearchParams(location.search).get('work') === '1') {
  const dz = document.getElementById('drop');
  if (dz) setTimeout(() => dz.scrollIntoView({ behavior: 'smooth', block: 'center' }), 200);
}
