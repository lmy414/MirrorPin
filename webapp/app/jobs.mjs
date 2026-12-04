const DB_NAME = 'mirrorpin-webapp';
const DB_STORE = 'kv';
const DB_VERSION = 2;
const LATEST = 'latest-job';
const jobKey = (jobId) => `job:${jobId}`;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function transact(mode, run) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('本地存储事务已取消'));
      try {
        run(tx.objectStore(DB_STORE), (value) => { result = value; });
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

function read(store, key, onValue) {
  const req = store.get(key);
  req.onsuccess = () => onValue(req.result);
}

export function createJob(jobId, img, params) {
  return transact('readwrite', (store) => {
    store.add({ jobId, img, params, status: 'pending' }, jobKey(jobId));
    store.put(jobId, LATEST);
  });
}

export function getJob(jobId) {
  return transact('readonly', (store, setResult) => {
    if (jobId) read(store, jobKey(jobId), setResult);
    else read(store, LATEST, (id) => { if (id) read(store, jobKey(id), setResult); });
  });
}

export function getLegacyDraft() {
  return transact('readonly', (store, setResult) => {
    // Old results were written independently and cannot be bound to a job.
    read(store, 'img', (img) => read(store, 'params', (params) => setResult({ img, params })));
  });
}

export function settleJob(jobId, outcome) {
  return transact('readwrite', (store, setResult) => {
    read(store, jobKey(jobId), (job) => {
      if (job?.status === 'pending') {
        store.put({ ...job, ...outcome }, jobKey(jobId));
        setResult(outcome.status);
      } else {
        setResult(job?.status);
      }
    });
  });
}
