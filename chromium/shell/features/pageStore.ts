/**
 * The pages kept for finding them by meaning, in IndexedDB. The whole list is small enough to
 * stay in memory once it was needed, which makes a search quick.
 */
import { idOf, tooMany, type KeptPage } from '../lib/pageSearch';

const STORE = 'pages';

let opened: Promise<IDBDatabase> | undefined;
function database() {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('pageSearch', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: ['space', 'url'] });
    request.onsuccess = () => {
      request.result.onclose = () => (opened = undefined);
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  opened.catch(() => (opened = undefined));
  return opened;
}

/** One transaction; resolves once it's on disk. */
async function change(fn: (store: IDBObjectStore) => void) {
  const transaction = (await database()).transaction(STORE, 'readwrite');
  fn(transaction.objectStore(STORE));
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error);
  });
}

let loading: Promise<Map<string, KeptPage>> | undefined;
/** Every kept page, by idOf(). */
export function pages() {
  loading ??= database().then(
    (db) =>
      new Promise<Map<string, KeptPage>>((resolve, reject) => {
        const request = db.transaction(STORE).objectStore(STORE).getAll();
        request.onsuccess = () => resolve(new Map((request.result as KeptPage[]).map((page) => [idOf(page), page])));
        request.onerror = () => reject(request.error);
      }),
  );
  loading.catch(() => (loading = undefined));
  return loading;
}

/** Adds pages or replaces them, and lets the oldest go when there are too many. */
export async function keep(changed: KeptPage[]) {
  const all = await pages();
  for (const page of changed) all.set(idOf(page), page);
  const gone = tooMany([...all.values()]);
  for (const page of gone) all.delete(idOf(page));
  await change((store) => {
    for (const page of changed) store.put(page);
    for (const page of gone) store.delete([page.space, page.url]);
  });
}

export async function forget(which: (page: KeptPage) => boolean) {
  const all = await pages();
  const gone = [...all.values()].filter(which);
  for (const page of gone) all.delete(idOf(page));
  if (gone.length) await change((store) => gone.forEach((page) => store.delete([page.space, page.url])));
}

export async function forgetAll() {
  (await pages()).clear();
  await change((store) => store.clear());
}
