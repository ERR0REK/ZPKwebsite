// netlify/functions/kos-store.js
// Wspólna baza KOS przechowywana w Netlify Blobs (darmowy magazyn na free planie).
//
// Endpoint: /api/kos-store
//   GET    → zwraca całą listę: { ok: true, personal: [...], factions: [...] }
//   POST   → dodaje/aktualizuje cel  (tylko admin) { access_token, type, target }
//   DELETE → usuwa cel po nazwie     (tylko admin) { access_token, type, name }
//
// Weryfikacja admina: reuse verifyAdmin z ./_lib/discord (rola z Discorda przez bota).
//
// STORAGE (redesign: jeden wpis = jeden blob):
//   Każdy cel to osobny blob w store "zpk-kos":
//     targets/personal/<nazwa>   (encodeURIComponent)
//     targets/faction/<nazwa>
//   Mutacje są atomiczne (onlyIfMatch / onlyIfNew na ETagu wpisu) — dwóch
//   adminów naraz nie nadpisuje sobie nawzajem całej listy (last-write-wins).
//
// MIGRACJA: stary pojedynczy klucz "targets" ({ personal, factions } w jednym
// JSON) jest przy pierwszym GET rozbijany na wpisy i usuwany (idempotentnie).
//
// SEED: kosSeed.json trafia do magazynu TYLKO przy pierwszym uruchomieniu
// (marker _meta/seeded) — skasowany cel NIE wraca po odświeżeniu.
// UWAGA: plik seed trzymaj w sync z src/data/kosTargets.json.
//
// LOKALNY DEV (netlify-cli lambda-local): poświadczenia Blobs przychodzą przez
// event.blobs (baza64 JSON z url+token, ALE bez siteID) — dodajemy mockowe
// "unlinked" (ta sama wartość, której używa netlify-cli dla sandboxa). Gdy Blobs
// w ogóle nie da się skonfigurować (MissingBlobsEnvironmentError), funkcja
// przełącza się na magazyn in-memory — lokalny dev działa end-to-end (seed,
// dodawanie, usuwanie) bez błędów. Produkcja: auto-kontekst z env, bez zmian.

const { verifyAdmin, json, corsHeaders } = require("./_lib/discord");
const { rateLimit, bodyTooLarge, audit, handleError } = require("./_lib/security");
const {
  resolveStore,
  readEntryStore,
  readEntry,
  writeEntry,
  removeEntry,
} = require("./_lib/blobStore");
const { publish } = require("./_lib/ably");
const { notifyDiscord } = require("./_lib/notify");

const STORE_NAME = "zpk-kos";
const LEGACY_KEY = "targets"; // stary pojedynczy klucz (migracja)
const PREFIX = "targets/"; // prefiks wpisów
const MAX_TARGET_SIZE = 50 * 1024; // 50 KB na pojedynczy cel
const ARCHIVE_PREFIX = "archive/"; // archiwum usuniętych celów (można przywrócić)

// Klucz wpisu archiwum — ten sam schemat co cele, inny prefiks.
const archiveEntryKey = (type, name) => `${ARCHIVE_PREFIX}${type}/${encodeURIComponent(name)}`;

// Kanał realtime (Ably) — powiadomienia o zmianach w liście KOS.
// Wymaga zmiennej ABLY_API_KEY (klucz ROOT) w panelu Netlify.
const ABLY_CHANNEL = "zpk-kos-updates";

// Publikuje informację o zmianie na kanał Ably, żeby wszystkie otwarte
// karty /kos zaktualizowały się natychmiast (live KOS), ORAZ — przy dodaniu
// i edycji — na Discorda. Usunięcie milczy na Discordzie: powód w
// _lib/notify.js. Adaptery nigdy nie rzucają — brak Ably to cichy fallback
// (lista i tak działa przez odświeżenie / Blobs), a niedostępny Discord nie
// może cofnąć zapisu w Blobs. Paczka Ably zostaje nietknięta: discordInfo
// steruje wyłącznie treścią na Discordzie, więc subskrybenci kanału
// (ActivityFeed, KOS.jsx, RealtimeProvider) nie widzą żadnej zmiany.
const publishUpdate = async (type, action, targetName, discordInfo = {}) => {
  await publish(ABLY_CHANNEL, "update", {
    type, // 'personal' | 'faction'
    action, // 'added' | 'removed'
    name: targetName,
    timestamp: Date.now()
  });

  await notifyDiscord({
    action: discordInfo.action || action,
    section:
      type === "faction" ? "ZPK — KOS · frakcje" : "ZPK — KOS · cele osobiste",
    title:
      discordInfo.title ||
      (action === "removed" ? "USUNIĘTO CEL" : "NOWY CEL W KOS"),
    description: targetName ? `**${targetName}**` : "—",
    fields: [
      {
        name: "Typ",
        value: type === "faction" ? "Frakcja" : "Cel osobisty",
        inline: true,
      },
    ],
  });
};

// Seed — dane startowe z kodu (fallback gdy Blobs puste)
const kosSeed = require("./_lib/kosSeed.json");

// Klucz wpisu dla celu — prefiks niesie typ, nazwa jest URL-encoded,
// żeby "/" w nazwie nie tworzyło zagnieżdżonych katalogów.
const entryKey = (type, name) => `${PREFIX}${type}/${encodeURIComponent(name)}`;

// Wspólne mapowanie dokumentu { personal, factions } → wpisy.
// Używane zarówno przez migrację legacy, jak i seed.
const kosToEntries = (doc) => [
  ...(doc && Array.isArray(doc.personal) ? doc.personal : []).map((t) => ({
    key: entryKey("personal", t.name),
    data: t,
  })),
  ...(doc && Array.isArray(doc.factions) ? doc.factions : []).map((t) => ({
    key: entryKey("faction", t.name),
    data: t,
  })),
];

// Definicja entry-store'a KOS (rejestr w blobStore)
const KOS_ENTRIES = {
  storeName: STORE_NAME,
  prefix: PREFIX,
  legacyKey: LEGACY_KEY,
  seed: kosSeed,
  toEntries: kosToEntries,
};

// Składa wpisy w odpowiedź API — grupa po typie (z klucza), posortowane po nazwie.
const groupTargets = (entries, prefix = PREFIX) => {
  const personal = [];
  const factions = [];
  for (const e of entries) {
    if (e.key.startsWith(`${prefix}personal/`)) personal.push(e.data);
    else if (e.key.startsWith(`${prefix}faction/`)) factions.push(e.data);
  }
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""));
  return { personal: personal.sort(byName), factions: factions.sort(byName) };
};

// Definicja entry-store'a archiwum (te same bloby, prefiks archive/)
const KOS_ARCHIVE_ENTRIES = {
  storeName: STORE_NAME,
  prefix: ARCHIVE_PREFIX,
  legacyKey: null,
  seed: null,
  toEntries: () => [],
};

// Archiwum usuniętych celów: { personal: [...], factions: [...] }
const readArchived = async (event) => {
  const { entries } = await readEntryStore(event, KOS_ARCHIVE_ENTRIES);
  return groupTargets(entries, ARCHIVE_PREFIX);
};

// Skład klanu to lista ludzi, więc limit liczy się w nickach, nie w bajtach.
// Ten sam sufit co w KOS.jsx — inaczej klient i serwer odrzucałyby inne wpisy.
const MAX_KOS_MEMBERS = 100;

// Sanity check celu — chroni magazyn przed śmieciowymi danymi.
const isValidTarget = (target, type) => {
  if (!target || typeof target !== "object") return false;
  if (typeof target.name !== "string" || target.name.trim() === "") return false;
  if (type === "faction" && target.intel && typeof target.intel !== "object") return false;
  // Pola opcjonalne: brak = OK, obecne muszą mieć sens. Wpisy bez "members"
  // przechodzą walidację bez zmian, więc migracja magazynu nie jest potrzebna.
  if (type === "faction" && target.members !== undefined) {
    if (!Array.isArray(target.members)) return false;
    if (target.members.length > MAX_KOS_MEMBERS) return false;
    if (target.members.some((m) => typeof m !== "string" || m.trim() === "")) return false;
  }
  return true;
};

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders(event), body: "" };
  }

  try {
    // ==================== GET (odczyt dla wszystkich) ====================
    if (event.httpMethod === "GET") {
      const { entries } = await readEntryStore(event, KOS_ENTRIES);
      return json(200, { ok: true, ...groupTargets(entries), archived: await readArchived(event) }, {}, event);
    }

    // ============ Zabezpieczenia dla POST / DELETE ============
    // Rate limit — 30 zapytań/min na IP (zmiany KOS są rzadkie)
    const rl = rateLimit(event, 30);
    if (!rl.allowed) {
      return json(429, { ok: false, error: "RATE_LIMITED" }, { "Retry-After": String(rl.retryAfterSec) }, event);
    }

    if (bodyTooLarge(event)) {
      return json(413, { ok: false, error: "BODY_TOO_LARGE" }, {}, event);
    }

    // ============ POST / DELETE (tylko administratorzy) ============
    let body = {};
    try {
      body = JSON.parse(event.body || "{}");
    } catch (err) {
      return json(400, { ok: false, error: "BAD_JSON" }, {}, event);
    }

    const { access_token, type, name, target } = body;

    // 1. Weryfikacja roli administracyjnej
    const admin = await verifyAdmin(access_token);
    if (!admin.ok) {
      return json(403, { ok: false, error: admin.error || "ADMIN_CHECK_FAILED" }, {}, event);
    }
    if (!admin.is_admin) {
      return json(403, { ok: false, error: "FORBIDDEN_NOT_ADMIN" }, {}, event);
    }

    if (type !== "personal" && type !== "faction") {
      return json(400, { ok: false, error: "BAD_TYPE" }, {}, event);
    }

    // 2. DELETE — usuń cel po nazwie
    if (event.httpMethod === "DELETE") {
      if (typeof name !== "string" || name.trim() === "") {
        return json(400, { ok: false, error: "MISSING_NAME" }, {}, event);
      }
      const store = await resolveStore(event, STORE_NAME, LEGACY_KEY, kosSeed);
      const key = entryKey(type, name);
      const existing = await readEntry(store, key);
      if (!existing) {
        return json(404, { ok: false, error: "NOT_FOUND" }, {}, event);
      }
      // Zamiast trwałego kasowania — cel trafia do archiwum (można przywrócić).
      await writeEntry(store, archiveEntryKey(type, name), {
        ...existing.data,
        archivedAt: Date.now(),
        archivedBy: (admin.user && admin.user.username) || null,
      });
      await removeEntry(store, key);
      await publishUpdate(type, "removed", name);
      await audit("kos.remove", `${type}: ${name}`, admin.user);

      // Świeży snapshot — odfiltruj skasowany wpis (list może go jeszcze
      // pokazywać przez chwilę przy eventual consistency edge'ów).
      const { entries } = await readEntryStore(event, KOS_ENTRIES);
      return json(200, { ok: true, ...groupTargets(entries.filter((e) => e.key !== key)) }, {}, event);
    }

    // 3. POST — dodaj/aktualizuj cel albo przywróć z archiwum (restore: true)
    if (event.httpMethod === "POST") {
      if (body.restore === true) {
        if (typeof name !== "string" || name.trim() === "") {
          return json(400, { ok: false, error: "MISSING_NAME" }, {}, event);
        }
        const store = await resolveStore(event, STORE_NAME, LEGACY_KEY, kosSeed);
        const aKey = archiveEntryKey(type, name);
        const archived = await readEntry(store, aKey);
        if (!archived) {
          return json(404, { ok: false, error: "NOT_FOUND" }, {}, event);
        }
        // Usuń metadane archiwum — cel wraca do listy w oryginalnym kształcie.
        const restored = { ...(archived.data || {}) };
        delete restored.archivedAt;
        delete restored.archivedBy;
        const key = entryKey(type, name);
        let res = await writeEntry(store, key, restored, { onlyIfNew: true });
        if (!res.modified) {
          const existing = await readEntry(store, key);
          if (existing) {
            res = await writeEntry(store, key, restored, { onlyIfMatch: existing.etag });
          } else {
            res = await writeEntry(store, key, restored, { onlyIfNew: true });
          }
        }
        if (!res.modified) {
          return json(409, { ok: false, error: "CONFLICT" }, {}, event);
        }
        await removeEntry(store, aKey);
        await publishUpdate(type, "added", name, {
          title: "PRZYWRÓCONO CEL Z ARCHIWUM",
        });
        await audit("kos.restore", `${type}: ${name}`, admin.user);
        const { entries } = await readEntryStore(event, KOS_ENTRIES);
        return json(200, { ok: true, ...groupTargets(entries), archived: await readArchived(event) }, {}, event);
      }
      if (!isValidTarget(target, type)) {
        return json(400, { ok: false, error: "INVALID_TARGET" }, {}, event);
      }
      const size = Buffer.byteLength(JSON.stringify(target), "utf8");
      if (size > MAX_TARGET_SIZE) {
        return json(413, { ok: false, error: "TARGET_TOO_LARGE" }, {}, event);
      }
      const store = await resolveStore(event, STORE_NAME, LEGACY_KEY, kosSeed);
      const key = entryKey(type, target.name);

      // Atomiczny zapis: nowy wpis → onlyIfNew; istniejący → onlyIfMatch (etag).
      // Jeśli wpis zmienił się między odczytem a zapisem (drugi admin),
      // onlyIfMatch zwróci modified:false → 409 zamiast cichego nadpisania.
      let res = await writeEntry(store, key, target, { onlyIfNew: true });
      // res.modified po samym onlyIfNew mówi wprost, czy cel był nowy.
      // Zapisujemy to tylko po to, by Discord napisał "nowy" zamiast
      // "zaktualizowany" — logika zapisu jest nietknięta.
      let isNew = res.modified;
      if (!res.modified) {
        const existing = await readEntry(store, key);
        if (existing) {
          res = await writeEntry(store, key, target, { onlyIfMatch: existing.etag });
        } else {
          // Wpis zniknął między próbą a odczytem (ktoś równolegle go usunął) —
          // ponowny onlyIfNew to faktycznie dodanie, nie edycja.
          res = await writeEntry(store, key, target, { onlyIfNew: true });
          isNew = res.modified;
        }
      }
      if (!res.modified) {
        return json(409, { ok: false, error: "CONFLICT" }, {}, event);
      }

      await publishUpdate(
        type,
        "added",
        target.name,
        isNew
          ? { title: "NOWY CEL W KOS" }
          : { action: "updated", title: "ZAKTUALIZOWANO CEL W KOS" }
      );
      await audit("kos.add", `${type}: ${target.name}`, admin.user);

      const { entries } = await readEntryStore(event, KOS_ENTRIES);
      return json(200, { ok: true, ...groupTargets(entries) }, {}, event);
    }

    return json(405, { ok: false, error: "METHOD_NOT_ALLOWED" }, {}, event);
  } catch (err) {
    return handleError(err, "kos-store", event);
  }
};