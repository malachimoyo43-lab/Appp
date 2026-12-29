import type { RecordingRecord } from './types';

const DB_NAME = 'vusani_sound_recorder_db';
const DB_VERSION = 1;
const STORE_NAME = 'recordings';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Local storage (IndexedDB) is unavailable in this browser.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Unable to open local recording storage.'));
  });
}

export async function saveRecordingToDb(record: RecordingRecord): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      const err = tx.error ?? new Error('Failed to save recording locally.');
      db.close();
      reject(err);
    };
    tx.onabort = () => {
      const err = tx.error ?? new Error('Saving recording was aborted (storage may be full).');
      db.close();
      reject(err);
    };
  });
}

export async function listRecordingsFromDb(): Promise<RecordingRecord[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.getAll();

    request.onsuccess = () => {
      const items = (request.result as RecordingRecord[]) ?? [];
      items.sort((a, b) => b.createdAt - a.createdAt);
      db.close();
      resolve(items);
    };

    request.onerror = () => {
      const err = request.error ?? new Error('Could not read saved recordings.');
      db.close();
      reject(err);
    };
  });
}

export async function renameRecordingInDb(id: string, name: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(id);

    getReq.onsuccess = () => {
      const existing = getReq.result as RecordingRecord | undefined;
      if (existing) {
        existing.name = name;
        store.put(existing);
      }
    };

    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      const err = tx.error ?? new Error('Failed to rename recording.');
      db.close();
      reject(err);
    };
  });
}

export async function deleteRecordingFromDb(id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(id);

    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      const err = tx.error ?? new Error('Failed to delete recording.');
      db.close();
      reject(err);
    };
  });
}

export async function clearAllRecordingsFromDb(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      const err = tx.error ?? new Error('Failed to clear recordings.');
      db.close();
      reject(err);
    };
  });
}
