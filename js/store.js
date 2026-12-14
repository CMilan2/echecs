// Mémoire de l'app, sur le téléphone : IndexedDB pour les parties et les analyses,
// localStorage pour les petits réglages. Si l'une des deux manque, on garde tout en
// mémoire vive et l'app continue de marcher jusqu'à sa fermeture.

const STORES = ['months', 'imports', 'analyses', 'reviews'];
const fallback = Object.fromEntries(STORES.map((s) => [s, new Map()]));

let opening = null;
let frozen = false;
const active = new Set();

function open() {
  if (frozen) return Promise.reject(new Error('Page en veille'));
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('echecs', 1);
    request.onupgradeneeded = () => {
      for (const name of STORES) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = close;
      request.result.onclose = () => (opening = null);
      resolve(request.result);
    };
    request.onerror = request.onblocked = () => reject(request.error ?? new Error('IndexedDB bloquée'));
  });
  return opening;
}

function close() {
  opening?.then((db) => db.close(), () => {});
  opening = null;
}

async function attempt(store, mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    active.add(tx);
    const request = action(tx.objectStore(store));
    const end = (settle, value) => {
      active.delete(tx);
      settle(value);
    };
    tx.oncomplete = () => end(resolve, request.result);
    tx.onerror = tx.onabort = () => end(reject, tx.error ?? request.error ?? new Error('Interrompu'));
  });
}

// Deux précautions pour Safari : la connexion peut être coupée pendant que l'app dort (on la
// rouvre et on réessaie), et une lecture peut ne jamais répondre (on n'attend pas indéfiniment).
class Late extends Error {}
const within = (ms, work) => {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Late('IndexedDB ne répond pas')), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

let mute = false; // elle n'a pas répondu une fois : on ne la fait plus attendre jusqu'à ce qu'elle se réveille

async function run(...request) {
  if (mute) throw new Late('IndexedDB ne répond pas');
  const first = attempt(...request);
  try {
    return await within(2500, first);
  } catch (error) {
    if (error instanceof Late) {
      mute = true;
      first.catch(() => {}).then(() => (mute = false));
    }
    if (error instanceof Late || frozen) throw error;
    close();
    return within(2500, attempt(...request));
  }
}

// Une page qu'on quitte en pleine écriture garderait la base verrouillée pour la suivante.
addEventListener('pagehide', () => {
  frozen = true;
  for (const tx of active) {
    try {
      tx.abort();
    } catch { /* déjà terminée */ }
  }
  close();
});
addEventListener('pageshow', () => (frozen = false));

export async function get(store, key) {
  try {
    return (await run(store, 'readonly', (s) => s.get(key))) ?? fallback[store].get(key);
  } catch {
    return fallback[store].get(key);
  }
}

export async function set(store, key, value) {
  try {
    await run(store, 'readwrite', (s) => s.put(value, key));
  } catch {
    fallback[store].set(key, value);
  }
}

export async function remove(store, key) {
  fallback[store].delete(key);
  try {
    await run(store, 'readwrite', (s) => s.delete(key));
  } catch { /* rien à effacer */ }
}

export async function all(store) {
  try {
    const [keys, values] = await Promise.all([
      run(store, 'readonly', (s) => s.getAllKeys()),
      run(store, 'readonly', (s) => s.getAll()),
    ]);
    return new Map([...fallback[store], ...keys.map((k, i) => [k, values[i]])]);
  } catch {
    return new Map(fallback[store]);
  }
}

export const prefs = {
  get(key, otherwise) {
    try {
      const v = localStorage.getItem(`echecs:${key}`);
      return v == null ? otherwise : JSON.parse(v);
    } catch {
      return otherwise;
    }
  },
  set(key, value) {
    try {
      if (value == null) localStorage.removeItem(`echecs:${key}`);
      else localStorage.setItem(`echecs:${key}`, JSON.stringify(value));
    } catch { /* stockage plein ou refusé : le réglage vaudra jusqu'à la fermeture */ }
  },
};
