import type { Engine } from '../shared/protocol';

/** Files waiting to be unpacked into a project that was just created (from a ZIP, or as a copy). */
export interface Handoff {
  zip: Blob;
  engine?: Engine;
  mainFile?: string;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('wl-handoff', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('pending');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction('pending', mode);
        const req = fn(tx.objectStore('pending'));
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onerror = tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      }),
  );
}

/** Kept in the browser's database so it survives the page load that opens the new project. */
export function putHandoff(projectId: string, handoff: Handoff): Promise<unknown> {
  return run('readwrite', (store) => store.put(handoff, projectId));
}

/** Returns the waiting files for this project, once. */
export async function takeHandoff(projectId: string): Promise<Handoff | null> {
  try {
    const found = await run<Handoff | undefined>('readonly', (store) => store.get(projectId));
    if (found) await run('readwrite', (store) => store.delete(projectId));
    return found ?? null;
  } catch {
    return null;
  }
}
