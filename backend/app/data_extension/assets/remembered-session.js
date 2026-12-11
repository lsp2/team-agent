/* IndexedDB belongs to the extension origin. The key cannot be exported. */
let sessionDatabase;
let encryptionKey;

function openSessionDatabase() {
  if (!sessionDatabase) {
    sessionDatabase = new Promise((resolve, reject) => {
      const request = indexedDB.open('agent-data-sessions', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('sessions');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error) => { sessionDatabase = undefined; throw error; });
  }
  return sessionDatabase;
}

async function sessionStorageRequest(mode, operation) {
  const db = await openSessionDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', mode);
    const request = operation(tx.objectStore('sessions'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

function sessionEncryptionKey() {
  if (!encryptionKey) {
    encryptionKey = (async () => {
      const existing = await sessionStorageRequest('readonly', (store) => store.get('key'));
      if (existing) return existing;
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await sessionStorageRequest('readwrite', (store) => store.put(key, 'key'));
      return key;
    })().catch((error) => { encryptionKey = undefined; throw error; });
  }
  return encryptionKey;
}

async function rememberLogin(key, fields) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoder = new TextEncoder();
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(key) },
    await sessionEncryptionKey(), encoder.encode(JSON.stringify(fields)),
  );
  await sessionStorageRequest('readwrite', (store) => store.put({ iv, ciphertext }, key));
}

async function forgetLogin(key) {
  if (key && typeof indexedDB !== 'undefined') await sessionStorageRequest('readwrite', (store) => store.delete(key));
}

async function hasRememberedLogin(key) {
  return !!(key && typeof indexedDB !== 'undefined' &&
    await sessionStorageRequest('readonly', (store) => store.get(key)));
}

async function recallLogin(key) {
  if (!key || typeof indexedDB === 'undefined') return null;
  const saved = await sessionStorageRequest('readonly', (store) => store.get(key));
  if (!saved) return null;
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: saved.iv, additionalData: new TextEncoder().encode(key) },
    await sessionEncryptionKey(), saved.ciphertext,
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}
