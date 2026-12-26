/** Keeps the last game in the player's browser, so that it has to be chosen only once. */

const STORE = 'games';
const LAST = 'last';

/** Takes the place of the game before. The browser makes a copy, so the original may move or disappear. */
export async function rememberGame(file: File): Promise<void> {
  await withStore('readwrite', (store) => store.put(file, LAST));
}

export function recallGame(): Promise<File | undefined> {
  return withStore<File | undefined>('readonly', (store) => store.get(LAST));
}

async function withStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE, mode);
    const request = use(transaction.objectStore(STORE));
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      // Also when there is no room for the file.
      transaction.onabort = () => reject(transaction.error);
    });
    return request.result;
  } finally {
    database.close();
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('dendy', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
