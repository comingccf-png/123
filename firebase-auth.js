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
  try {
    await _api.signInWithPopup(auth, provider);
  } catch (e) {
    // Popup blocked (common in in-app browsers and some mobiles): fall back to a full-page sign-in.
    if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/cancelled-popup-request' || e.code === 'auth/operation-not-supported-in-this-environment')) {
      const { signInWithRedirect } = await import(`${SDK}/firebase-auth.js`);
      await signInWithRedirect(auth, provider);
      return;
    }
    throw e;
  }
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
