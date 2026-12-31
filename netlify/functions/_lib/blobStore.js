// netlify/functions/_lib/blobStore.js
//
// Wspólny adapter dla Netlify Blobs — eliminuje zduplikowany wzorzec
// getStoreOptions + createInMemoryStore + resolveStore z kos-store,
// war-store i announce.
//
// Dwa style przechowywania:
//
// 1) Pojedynczy klucz (stary, nadal używany przez announce/announce-history):
//      getStoreAndData / defineStore / readStore
//
// 2) Jeden wpis = jeden blob (kos-store, war-store):
//      readEntryStore({ storeName, prefix, legacyKey, seed, toEntries })
//    - każdy cel/raport ma własny klucz (targets/personal/<nazwa>,
//      logs/<id>) i własny ETag — mutacje są atomiczne (onlyIfMatch /
//      onlyIfNew), koniec z last-write-wins przy dwóch adminach naraz,
//    - migracja legacy: stary pojedynczy klucz jest rozbijany na wpisy
//      i usuwany (idempotentnie — tylkoIfNew chroni przed duplikatami),
//    - seed: wpisy startowe trafiają do magazynu TYLKO przy pierwszym
//      uruchomieniu (marker "_meta/seeded") — dzięki temu skasowany cel
//      NIE wraca po odświeżeniu (stary merge-seed to przywracał).
//
// Store'y otwierane z consistency: "strong" na poziomie store'a — obejmuje
// też list(), więc wpisy po mutacji są widoczne od razu (bez tego list()
// bywa eventual-consistent i potrafi pokazywać stare dane do 60 s).

const { getStore } = require("@netlify/blobs");

// Cache per storeName — TU lądują WYŁĄCZNIE udane resolution przez Blobs.
// Magazyn awaryjny in-memory żyje w osobnej mapie (memoryFallbacks), żeby
// jedna nieudana próba nie zakleszczała store'a na zawsze (objaw: zapisy
// admina znikają po restarcie funkcji — szczegóły w resolveStore).
const storeCache = new Map();

// Magazyny awaryjne in-memory — jeden na storeName, ale NIE blokują
// ponownej próby Blobs przy kolejnym żądaniu.
const memoryFallbacks = new Map();

// Ostatnia zaobserwowana awaria Blobs (dla /api/health).
let lastFailure = null;

// Klucz markera "store był już zasiany" — gwarantuje, że seed wejdzie
// tylko raz (skasowane wpisy nie wracają).
const SEED_MARKER = "_meta/seeded";

// ============================================================
// 1. Store options — parsuje event.blobs (kontekst runtime / sandboxa)
// ============================================================
// KLUCZOWE: poświadczenia Blobs są PARĄ (siteID, token) i muszą się zgadzać.
// @netlify/blobs stosuje nadpisanie kontekstu dopiero, gdy są OBIE wartości:
//
//     const contextOverride = options?.siteID && options?.token ? {...} : void 0
//     (node_modules/@netlify/blobs/dist/main.js, getStore)
//
// Wcześniejsza wersja robiła `siteID: ctx.siteID || "unlinked"` — czyli gdy w
// kontekście brakowało siteID, wysyłała WYMYŚLONE "unlinked" wraz z PRAWDZIWYM
// tokenem. Obie wartości były truthy, więc nadpisanie wchodziło, a serwer
// dostawał żądanie adresowane do jednego site'a podpisane tokenem innego:
//
//     Invalid token claims: Expected site ID unlinked, got <realSiteID>
//
// Efekt: KAŻDY odczyt i ZAPIS odrzucony, cichy zrzut na magazyn in-memory,
// a zapisy ginęły po restarcie instancji funkcji. To była przyczyna
// „KOS / War Logs znikają po kilku minutach".
//
// Poprawka: NIE wymyślamy siteID. Brak pełnej pary = pusty obiekt, czyli
// pozostawiamy auto-kontekst (ten sam tor co na produkcji).
function getStoreOptions(event) {
  try {
    if (event && event.blobs) {
      const ctx = JSON.parse(Buffer.from(event.blobs, "base64").toString("utf8"));
      // Kontekst przychodzi z różnych warstw (runtime, netlify-cli), więc
      // przyjmujemy wszystkie częste zapisy tego pola — ale tylko prawdziwe.
      const siteID = ctx.siteID || ctx.siteId || ctx.site_id;
      if (siteID && ctx.token) {
        return {
          siteID,
          token: ctx.token,
          edgeURL: ctx.url,
          uncachedEdgeURL: ctx.url_uncached,
          apiURL: ctx.apiURL,
        };
      }
    }
  } catch (err) {
    /* ignore */
  }

  // 2) Zmienne środowiskowe. `@netlify/blobs` czyta WYŁĄCZNIE
  //    NETLIFY_BLOBS_CONTEXT (base64 JSON) albo globalThis.netlifyBlobsContext
  //    — NETLIFY_SITE_ID / NETLIFY_BLOBS_TOKEN biblioteka sama sobie bierze
  //    tylko wtedy, gdy podamy je ręcznie (dist/main.cjs:44).
  //
  //    Tor potrzebny zwłaszcza pod `netlify dev`, które celowo wycina
  //    NETLIFY_BLOBS_CONTEXT z funkcji nie-V2 (runtimeAPIVersion !== 2), a
  //    nasze funkcje są V1. Na produkcji kontekst jest i ten fallback
  //    nigdy nie zostaje osiągnięty.
  const envSiteID = process.env.NETLIFY_SITE_ID;
  const envToken = process.env.NETLIFY_BLOBS_TOKEN;
  if (envSiteID && envToken) return { siteID: envSiteID, token: envToken };

  return {};
}

// Zrzut tego, SKĄD brać się ma poświadczenia — do logów i /api/health.
// Bez tego awaria wygląda jak „magia": wiemy tylko, ŻE padło, nie WIM, i
// trzebagadać w ciemno przy kolejnej naprawie.
//
// Zwracamy SAME NAZWY pól i zmiennych, nigdy ich wartości — token to sekret
// i nie ma prawa wylądować w logach.
const BLOBS_ENV_NAMES = [
  "NETLIFY_SITE_ID",
  "NETLIFY_BLOBS_TOKEN",
  "NETLIFY_BLOBS_CONTEXT",
  "URL_PREFIX",
  "NETLIFY_AUTH_TOKEN",
];

function describeBlobsContext(event) {
  const parts = [];

  if (!event || !event.blobs) {
    parts.push("event.blobs: brak");
  } else {
    try {
      const ctx = JSON.parse(Buffer.from(event.blobs, "base64").toString("utf8"));
      const keys = Object.keys(ctx);
      parts.push(keys.length ? `event.blobs: [${keys.join(", ")}]` : "event.blobs: pusty");
    } catch (err) {
      parts.push("event.blobs: nieczytelny");
    }
  }

  // Czy auto-kontekst (krok 1 w resolveStore) ma z czego się złożyć?
  // Brak którychkolwiek z tych zmiennych tłumaczy, czemu auto-kontekst padł.
  const env = BLOBS_ENV_NAMES.filter((n) => Boolean(process.env[n]));
  parts.push(env.length ? `env: [${env.join(", ")}]` : "env: brak zmiennych Blobs");

  return parts.join(" | ");
}

// ============================================================
// 2. In-memory fallback — gdy Blobs niedostępne (dev bez Netlify)
// ============================================================
// Emuluje interfejs store'a Netlify Blobs (get / getWithMetadata /
// getMetadata / set / setJSON / delete / list) z ETagami i warunkami
// onlyIfMatch / onlyIfNew — lokalny dev działa end-to-end i zachowuje
// się jak prawdziwy magazyn (ten sam kod testuje adapter).
function createInMemoryStore() {
  const map = new Map(); // key → { value: string, etag }
  let etagCounter = 0;
  const nextEtag = () => `"mem-${++etagCounter}"`;
  return {
    async get(key, options) {
      const entry = map.get(key);
      if (!entry) return null;
      const raw = entry.value;
      return options && options.type === "json" ? JSON.parse(raw) : raw;
    },
    async getWithMetadata(key, options) {
      const entry = map.get(key);
      if (!entry) return null;
      let data = entry.value;
      if (options && options.type === "json") data = JSON.parse(data);
      return { data, etag: entry.etag, metadata: {} };
    },
    async getMetadata(key) {
      const entry = map.get(key);
      if (!entry) return null;
      return { etag: entry.etag, metadata: {} };
    },
    async set(key, value, options = {}) {
      const existing = map.get(key);
      if (options.onlyIfNew && existing) return { modified: false };
      if (options.onlyIfMatch) {
        if (!existing || existing.etag !== options.onlyIfMatch) {
          return { modified: false };
        }
      }
      const etag = nextEtag();
      map.set(key, { value: String(value), etag });
      return { modified: true, etag };
    },
    async setJSON(key, value, options = {}) {
      return this.set(key, JSON.stringify(value), options);
    },
    async delete(key) {
      map.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const blobs = [];
      for (const [key, entry] of map) {
        if (key.startsWith(prefix)) blobs.push({ key, etag: entry.etag });
      }
      return { blobs, directories: [] };
    },
  };
}

// ============================================================
// 3. Resolve store — auto-kontekst → event.blobs (dev) → in-memory
// ============================================================
// KOLEJNOŚĆ MA ZNACZENIE (bug produkcyjny): event.blobs istnieje w
// funkcjach Netlify ZAWSZE, nie tylko w netlify-cli dev! Stara wersja
// preferowała go, przez co na produkcji mockowy siteID "unlinked"
// (wartość sandboxa netlify-cli) kolidował z prawdziwym tokenem
// ("Invalid token claims: Expected site ID unlinked, got <siteID>")
// i CAŁY ruch po cichu szedł do in-memory: zapisy ginęły po odświeżeniu
// strony, koledzy nie widzieli nowych wpisów.
//
// Poprawna sekwencja:
//   1) getStore() z auto-kontekstem (env runtime Netlify) — produkcja,
//   2) getStore() z event.blobs (sandbox netlify-cli, siteID "unlinked")
//      — tylko gdy auto-kontekstu brak (MissingBlobsEnvironmentError),
//   3) in-memory — dev bez Netlify (testy).
async function openStore(storeName, options) {
  const store = getStore(storeName, { ...options, consistency: "strong" });
  // Ping — waliduje poświadczenia pierwszym żądaniem (SEED_MARKER jest
  // neutralny — nie ładuje danych użytkownika).
  await store.get(SEED_MARKER, { type: "json", consistency: "strong" });
  return store;
}

async function resolveStore(event, storeName, key, seedData) {
  const cached = storeCache.get(storeName);
  if (cached) return cached;

  // Awaryjny magazyn in-memory. ŚWIADOMIE nie trafia do storeCache:
  // przy kolejnym żądaniu próbujemy Blobs jeszcze raz, więc chwilowa awaria
  // (sieć, throttle, restart) nie przekuwa się w trwałą utratę zapisów.
  // W obrębie jednej instancji funkcji i tak wracamy do tego samego
  // magazynu, więc widok jest spójny.
  const toMemory = (reason) => {
    lastFailure = {
      store: storeName,
      reason: reason && reason.message ? String(reason.message).slice(0, 200) : String(reason),
      // Co realnie było do dyspozycji. Bez tego nie da się odróżnić
      // "Blobs niedostępne" od "wysłałem złe poświadczenia" — a to dwa
      // zupełnie różne naprawy.
      context: describeBlobsContext(event),
      at: new Date().toISOString(),
    };
    if (!memoryFallbacks.has(storeName)) {
      console.warn(
        `${storeName}: Netlify Blobs niedostępne — magazyn in-memory, ` +
          `zapisy znikną po restarcie funkcji (${lastFailure.reason}) ` +
          `[${lastFailure.context}]`
      );
      memoryFallbacks.set(storeName, createInMemoryStore());
    }
    return memoryFallbacks.get(storeName);
  };

  // Powrót do zdrowia = store znowu działa na prawdziwych Blobs.
  // Kasujemy flagę degradacji, inaczej /api/health utrzymywałby 503
  // do końca życia instancji nawet po ustąpieniu awarii — monitor nauczyłby
  // się ignorować alarm i przestał wyłapywać prawdziwą utratę zapisów.
  // `lastFailure` zostaje jako historyczna informacja.
  const markRecovered = () => memoryFallbacks.delete(storeName);

  // 1) Produkcja / dowolne środowisko z auto-kontekstem Blobs
  try {
    const store = await openStore(storeName, {});
    storeCache.set(storeName, store);
    markRecovered();
    return store;
  } catch (autoErr) {
    // 2) Jawne poświadczenia z event.blobs — TYLKO gdy mamy pełną parę
    //    (siteID + token). Gdy brakuje siteID, getStoreOptions zwraca pusty
    //    obiekt, czyli dokladnie to samo wolanie co w kroku 1 — więc nie
    //    ma sensu powtarzać tego samego zapytania i udawać, że była próba.
    const explicit = getStoreOptions(event);
    if (!explicit.siteID || !explicit.token) return toMemory(autoErr);
    try {
      const store = await openStore(storeName, explicit);
      storeCache.set(storeName, store);
      markRecovered();
      return store;
    } catch (explicitErr) {
      return toMemory(explicitErr);
    }
  }
}

// ============================================================
// 4. Get store + data — resolve + read JSON + normalize fallback
// ============================================================
// Stary styl (pojedynczy klucz) — nadal używany przez announce-history.
async function getStoreAndData(event, storeName, key, seedData, normalizeFn) {
  const store = await resolveStore(event, storeName, key, seedData);
  const raw = await store.get(key, { type: "json", consistency: "strong" });
  const data = normalizeFn ? normalizeFn(raw) : (raw || {});
  return { store, data };
}

// ============================================================
// 5. Rejestr definicji store'ów (pojedynczy klucz) — readStore
// ============================================================
// Zamiast powtarzać resolveStore + get + seed w każdym handlerze,
// store OPISUJE się definicją, a readStore wykonuje mechanikę odczytu:
//
//   const warLogs = defineStore({
//     storeName: "zpk-war-logs",
//     key: "logs",
//     seed: warSeed,
//     normalize: normalizeLogs,
//     seedPolicy: "seed-if-missing", // domyślna
//   });
//
// Polityki wypełniania:
//   "seed-if-missing" — zasiej seed tylko gdy klucz nie istnieje (i zapisz),
//   "merge-seed"      — zawsze scal seed z danymi: merge(cloud, seed) →
//                       { data, changed }; zapis tylko gdy changed,
//   "read-only"       — czysty odczyt + normalize, zero zapisów.

function defineStore({ storeName, key, seed, normalize, seedPolicy = "seed-if-missing", merge }) {
  return { storeName, key, seed, normalize, seedPolicy, merge };
}

// Odczyt wg polityki zdefiniowanej w defineStore. Zwraca { store, data }.
async function readStore(event, def) {
  const store = await resolveStore(event, def.storeName, def.key, def.seed);
  const raw = await store.get(def.key, { type: "json", consistency: "strong" });
  const cloud = def.normalize ? def.normalize(raw) : raw;

  if (def.seedPolicy === "merge-seed" && def.merge) {
    const merged = def.merge(cloud, def.seed);
    if (merged && merged.changed) {
      await store.setJSON(def.key, merged.data);
    }
    return { store, data: merged ? merged.data : cloud };
  }

  if (raw == null && def.seed != null && def.seedPolicy !== "read-only") {
    const seeded = def.normalize ? def.normalize(def.seed) : def.seed;
    await store.setJSON(def.key, seeded);
    return { store, data: seeded };
  }

  return { store, data: cloud };
}

// ============================================================
// 6. Entry-based storage — jeden wpis = jeden blob
// ============================================================
// Lista → zbiór blobów pod wspólnym prefiksem (np. "logs/", "targets/").
// Zamiast read-modify-write całej tablicy (last-write-wins przy dwóch
// adminach), każdy wpis ma własny klucz i własny ETag:
//   - listEntries(store, prefix)          → klucze pod prefiksem
//   - readEntry(store, key)               → { data, etag } | null
//   - writeEntry(store, key, data, opts?) → { modified, etag }
//                                         (opts: onlyIfMatch | onlyIfNew)
//   - removeEntry(store, key)             → usunięcie wpisu
//   - readEntryStore(event, def)          → migracja + seed + odczyt wpisów

async function listEntries(store, prefix) {
  const { blobs } = await store.list({ prefix });
  return blobs.map((b) => b.key);
}

async function readEntry(store, key) {
  const entry = await store.getWithMetadata(key, { type: "json", consistency: "strong" });
  if (entry === null) return null;
  return { data: entry.data, etag: entry.etag };
}

async function writeEntry(store, key, data, opts = {}) {
  const options = {};
  if (opts.onlyIfMatch) options.onlyIfMatch = opts.onlyIfMatch;
  if (opts.onlyIfNew) options.onlyIfNew = true;
  return store.setJSON(key, data, options);
}

async function removeEntry(store, key) {
  await store.delete(key);
}

// Główny odczyt entry-store'a. Definicja (def):
//   storeName  — nazwa store'a Netlify Blobs
//   prefix     — prefiks wpisów, np. "targets/" | "logs/"
//   legacyKey  — klucz starego pojedynczego wpisu (do migracji), opcjonalny
//   seed       — dane startowe (ta sama struktura co legacyKey), opcjonalne
//   toEntries  — (doc) → [{ key, data }]; wspólne dla migracji i seedu
//
// Kolejność:
//   1. Migracja legacy → wpisy (idempotentna, tylkoIfNew) + ustaw marker,
//      żeby seed nie przywracał celów skasowanych przed migracją.
//   2. Seed — tylko gdy marker jeszcze nie istnieje (seed-once).
//   3. Odczyt wszystkich wpisów (strong per-key).
async function readEntryStore(event, def) {
  const { storeName, prefix, legacyKey, seed, toEntries } = def;
  const store = await resolveStore(event, storeName, legacyKey || prefix, seed);

  // 1. Migracja: stary pojedynczy klucz → wpisy
  if (legacyKey) {
    const raw = await store.get(legacyKey, { type: "json", consistency: "strong" });
    if (raw != null) {
      for (const e of toEntries(raw)) {
        await writeEntry(store, e.key, e.data, { onlyIfNew: true });
      }
      await store.delete(legacyKey);
      await writeEntry(store, SEED_MARKER, { at: new Date().toISOString() }, { onlyIfNew: true });
    }
  }

  // 2. Seed-once: wpisy startowe TYLKO przy pierwszym uruchomieniu (marker _meta/seeded).
  // Po pierwszej inicjalizacji seed NIE jest dodawany ponownie — dzięki temu
  // cele/raporty skasowane przez adminów NIE wracają po odświeżeniu.
  //
  // UWAGA na kolejność: seed MUSI zostać zapisany PRZED listowaniem kluczy.
  // Wcześniej list() miało pierwszeństwo — na świeżym magazynie `keys` było
  // puste, seed zapisywał się już po nim i PIERWSZE wołanie zwracało
  // pustą listę (frontend masksował to fallbackiem na lokalny seed, ale
  // każdy inny konsument API widział pusto).
  if (seed) {
    // Sam getMetadata wystarczy, by wykryć istnienie markera — nie trzeba
    // pobierać treści (o jedno zapytanie mniej) i nie ryzykujemy, że
    // uszkodzony JSON wywiesi cały odczyt.
    const markerMeta = await store.getMetadata(SEED_MARKER, { consistency: "strong" });
    if (!markerMeta || !markerMeta.etag) {
      const seedEntries = toEntries(seed);
      for (const e of seedEntries) {
        await writeEntry(store, e.key, e.data, { onlyIfNew: true });
      }
      await writeEntry(store, SEED_MARKER, { at: new Date().toISOString() }, { onlyIfNew: true });
    }
  }

  // 3. Odczyt kluczy pod prefiksem — PO seedzie (store-level strong obejmuje list)
  const keys = await listEntries(store, prefix);

  // 4. Odczyt wpisów
  const entries = [];
  for (const key of keys) {
    const entry = await readEntry(store, key);
    if (entry) entries.push({ key, data: entry.data, etag: entry.etag });
  }
  return { store, entries };
}

// Diagnostyka dla /api/health — odpowiedź na pytanie "czy w ogóle
// korzystamy z prawdziwych Blobs, czy z awaryjnego magazynu in-memory".
// Bez tego degradacja jest niewidoczna: API zwraca ok:true, a zapisy
// znikają po restarcie instancji funkcji.
function getStoreDiagnostics() {
  return {
    // store'y rozwiązane przez prawdziwe Netlify Blobs
    resolved: [...storeCache.keys()],
    // store'y wpadłe w awaryjny magazyn in-memory (objaw utraty zapisów)
    degraded: [...memoryFallbacks.keys()],
    lastFailure,
  };
}

module.exports = {
  getStoreOptions,
  describeBlobsContext,
  createInMemoryStore,
  resolveStore,
  getStoreDiagnostics,
  getStoreAndData,
  defineStore,
  readStore,
  listEntries,
  readEntry,
  writeEntry,
  removeEntry,
  readEntryStore,
};