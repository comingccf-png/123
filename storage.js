// "My cuts": finished clips are kept in the browser's private file storage (OPFS) on the user's device.
// Free, no server, survives reloads. We cap it at 10 GB.
export const LIMIT = 10 * 1024 ** 3;
const META = 'cuts.json';

async function dir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('cuts', { create: true });
}

async function readMeta(d) {
  try {
    const f = await (await d.getFileHandle(META)).getFile();
    return JSON.parse(await f.text());
  } catch { return []; }
}

async function writeMeta(d, list) {
  const w = await (await d.getFileHandle(META, { create: true })).createWritable();
  await w.write(JSON.stringify(list));
  await w.close();
}

export async function listCuts() {
  if (!navigator.storage?.getDirectory) return [];
  return readMeta(await dir());
}

export async function usedBytes() {
  return (await listCuts()).reduce((n, c) => n + c.size, 0);
}

// Returns the saved entry, or null when the 10 GB limit would be exceeded.
export async function saveCut(bytes, info) {
  if (!navigator.storage?.getDirectory) return null;
  const d = await dir();
  const list = await readMeta(d);
  const used = list.reduce((n, c) => n + c.size, 0);
  if (used + bytes.length > LIMIT) return null;
  navigator.storage.persist?.();
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const w = await (await d.getFileHandle(id + '.mp4', { create: true })).createWritable();
  await w.write(bytes);
  await w.close();
  const entry = { id, size: bytes.length, date: Date.now(), ...info };
  list.unshift(entry);
  await writeMeta(d, list);
  return entry;
}

export async function cutURL(id) {
  const d = await dir();
  const f = await (await d.getFileHandle(id + '.mp4')).getFile();
  return URL.createObjectURL(f);
}

export async function deleteCut(id) {
  const d = await dir();
  await d.removeEntry(id + '.mp4').catch(() => {});
  await writeMeta(d, (await readMeta(d)).filter((c) => c.id !== id));
}
