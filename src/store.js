// 端末内保存（IndexedDB）。クラウド保存は cloud.js 側で後から追加する。
const DB_NAME = 'handwriting-memo';
const STORE = 'notes';

let dbPromise;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: 'id' });
      s.createIndex('updatedAt', 'updatedAt');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  }));
}

export const store = {
  list: () => tx('readonly', (s) => s.getAll())
    .then((all) => all.sort((a, b) => b.updatedAt - a.updatedAt)),
  get: (id) => tx('readonly', (s) => s.get(id)),
  put: (note) => tx('readwrite', (s) => s.put(note)),
  remove: (id) => tx('readwrite', (s) => s.delete(id)),
};

// 永続化を要求（ブラウザが容量不足時にデータを消しにくくなる）
export function requestPersist() {
  navigator.storage?.persist?.().catch(() => {});
}
