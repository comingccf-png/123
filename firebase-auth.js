// Google Sign-In through Firebase, lazy-loaded.
// The video files themselves still stay in the browser (OPFS); only a small
// per-cut record (id, name, kind, length, text, savedAt) is synced to Firestore
// so the list of past cuts follows the user across devices.
let app = null, auth = null, db = null, provider = null;
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1';

async function cfg() {
  try {
    const r = await fetch('./firebase-config.json', { cache: 'no-store' });
    if (!r.ok) return null;
    const c = await r.json();
    if (!c.apiKey || !c.projectId) return null;
    return c;
  } catch { return null; }
}

export async function init() {
  if (app) return true;
  const c = await cfg(); if (!c) return false;
  const [{ initializeApp }, { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut }] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
  ]);
  app = initializeApp(c);
  auth = getAuth(app);
  // Keep the login across visits: stored in the browser, not in cookies. Falls back silently if blocked.
  try { const { setPersistence, browserLocalPersistence } = await import(`${SDK}/firebase-auth.js`); await setPersistence(auth, browserLocalPersistence); } catch {}
  provider = new GoogleAuthProvider();
  _api = { onAuthStateChanged, signInWithPopup, signOut, GoogleAuthProvider };
  // Firestore is optional: if the user's project has it on, metadata will sync.
  try {
    const fs = await import(`${SDK}/firebase-firestore.js`);
    db = fs.getFirestore(app);
    _api.fs = fs;
  } catch {}
  return true;
}
let _api = null;
export async function onUser(cb) { if (!await init()) { cb(null); return; } _api.onAuthStateChanged(auth, cb); }
export async function signIn() {
  if (!await init()) throw new Error('Не настроен Firebase');
  // Same-tab redirect instead of a popup: one window only. The page reloads
  // after Google and the signed-in state is restored by onAuthStateChanged.
  const { signInWithRedirect } = await import(`${SDK}/firebase-auth.js`);
  await signInWithRedirect(auth, provider);
}
export async function signOutUser() { if (!auth) return; await _api.signOut(auth); }
export async function saveMeta(m) {
  if (!auth?.currentUser || !db) return;
  const { doc, setDoc, collection } = _api.fs;
  const u = auth.currentUser.uid;
  await setDoc(doc(collection(db, 'users', u, 'cuts'), m.id), { ...m, device: navigator.userAgent.slice(0, 80) });
}
export async function listMeta() {
  if (!auth?.currentUser || !db) return [];
  const { getDocs, collection, query, orderBy } = _api.fs;
  const u = auth.currentUser.uid;
  const q = query(collection(db, 'users', u, 'cuts'), orderBy('savedAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data());
}
export function isReady() { return !!app; }

// ---- Anonymous site statistics (daily counters in Firestore, no names, no IP, no video) ----
// Documents: stats/d-YYYY-MM-DD with numeric fields. Anyone may increment today's counters;
// only the owner's account can read them (see firestore rules in firebase-setup.md).
const OWNER_EMAIL = 'comingccff@gmail.com';
// Telegram digest worker (telegram-stats/). Empty until it is deployed; then paste its URL here.
const STATS_WORKER = 'https://sok-stats.comingccf.workers.dev';
export async function stat(field, n = 1) {
  if (STATS_WORKER) { try { fetch(STATS_WORKER + '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [field]: n }), keepalive: true }).catch(() => {}); } catch {} }
  if (!await init() || !db || !_api.fs) return;
  const fs = _api.fs;
  const day = new Date().toISOString().slice(0, 10);
  try {
    await fs.setDoc(fs.doc(db, 'stats', 'd-' + day), { [field]: fs.increment(n), updated: fs.serverTimestamp() }, { merge: true });
  } catch {}
}
export async function readStats() {
  if (!await init() || !db) throw new Error('Firebase не настроен');
  const { getDocs, collection } = _api.fs;
  const snap = await getDocs(collection(db, 'stats'));
  return snap.docs.map((d) => ({ day: d.id.replace(/^d-/, ''), ...d.data() }))
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}
export { OWNER_EMAIL };
