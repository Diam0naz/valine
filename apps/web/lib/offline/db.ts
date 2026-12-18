"use client";

// A small key-value store in IndexedDB for data the app shows: the last good copy of each request,
// and each chart's candles. IndexedDB holds megabytes where localStorage holds a few hundred KB.
// Falls back to memory when IndexedDB isn't available (private windows in some browsers).

const DB = "valine-cache";
const STORE = "kv";
const MAX_ENTRIES = 600;

export interface Entry<T> {
  at: number;
  value: T;
}

let dbp: Promise<IDBDatabase> | null = null;
const memory = new Map<string, Entry<unknown>>();

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("no IndexedDB"));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbp.catch(() => (dbp = null));
  return dbp;
}

function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const r = run(t.objectStore(STORE));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }),
  );
}

export async function cacheGet<T>(key: string): Promise<Entry<T> | undefined> {
  try {
    return ((await tx("readonly", (s) => s.get(key))) as Entry<T> | undefined) ?? (memory.get(key) as Entry<T> | undefined);
  } catch {
    return memory.get(key) as Entry<T> | undefined;
  }
}

let writes = 0;
export async function cacheSet<T>(key: string, value: T, at = Date.now()): Promise<void> {
  const e: Entry<T> = { at, value };
  memory.set(key, e);
  if (memory.size > 200) memory.delete(memory.keys().next().value!);
  try {
    await tx("readwrite", (s) => s.put(e, key));
    if (++writes % 50 === 0) void prune();
  } catch {
    /* memory copy is enough for this session */
  }
}

/** Keep the store bounded: drop the oldest entries past MAX_ENTRIES. */
async function prune(): Promise<void> {
  try {
    const keys = (await tx("readonly", (s) => s.getAllKeys())) as string[];
    if (keys.length <= MAX_ENTRIES) return;
    const all = (await tx("readonly", (s) => s.getAll())) as Entry<unknown>[];
    const order = keys.map((k, i) => ({ k, at: all[i]?.at ?? 0 })).sort((a, b) => a.at - b.at);
    for (const { k } of order.slice(0, keys.length - MAX_ENTRIES)) await tx("readwrite", (s) => s.delete(k));
  } catch {
    /* best effort */
  }
}
