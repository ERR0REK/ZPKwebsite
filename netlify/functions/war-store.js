// netlify/functions/war-store.js
// Wspólna baza War Logs przechowywana w Netlify Blobs.
//
// Endpoint: /api/war-store
//   GET    → zwraca listę: { ok: true, logs: [...] }
//   POST   → dodaje raport wojenny (tylko admin) { access_token, log }
//   DELETE → usuwa raport po ID (tylko admin) { access_token, id }
//
// STORAGE (redesign: jeden wpis = jeden blob):
//   Każdy raport to osobny blob w store "zpk-war-logs": logs/<id>
//   Mutacje są atomiczne (onlyIfMatch / onlyIfNew na ETagu wpisu) — dwóch
//   adminów naraz nie gubi sobie nawzajem raportów (last-write-wins).
//
// MIGRACJA: stary pojedynczy klucz "logs" ({ logs: [...] } w jednym JSON)
// jest przy pierwszym GET rozbijany na wpisy i usuwany (idempotentnie).
//
// SEED: warSeed.json jest pusty ({ logs: [] }) — seed nie ma realnego
// zastosowania, ale ścieżka pozostaje spójna z rejestrem.
//
// LIVE: po każdej zmianie publikuje event na kanale Ably "zpk-war-status",
// żeby strona główna (ActivityFeed) i WarLogs pokazywały zmiany natychmiast.
//
// LOKALNY DEV: fallback in-memory (dane tymczasowe) gdy Blobs niedostępne.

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

const STORE_NAME = "zpk-war-logs";
const LEGACY_KEY = "logs"; // stary pojedynczy klucz (migracja)
const PREFIX = "logs/"; // prefiks wpisów
const MAX_LOG_SIZE = 100 * 1024; // 100 KB na raport
const MAX_ID_ATTEMPTS = 5;

// Kanał Ably — powiadomienia o zmianach w War Logs.
const ABLY_CHANNEL = "zpk-war-status";

// Etykiety wyniku (RESULT_VALUES w src/utils/warLogImport.js) — na Discordzie
// ma to czytać ludzkim słowem, nie "EASY_WIN".
const RESULT_LABELS = {
  WIN: "Zwycięstwo",
  EASY_WIN: "Łatwe zwycięstwo",
  LOSS: "Porażka",
  DRAW: "Remis",
};

// Publikuje zmianę na kanale Ably (natychmiastowa aktualizacja otwartych kart)
// ORAZ — przy dodaniu i edycji — na Discorda. Usunięcie milczy na Discordzie:
// powód w _lib/notify.js. Obaj adaptery nigdy nie rzucają, więc awaria
// któregokolwiek nie cofa zapisu w Blobs i nie zmienia odpowiedzi API.
const publishUpdate = async (action, logData) => {
  const title =
    action === "added"
      ? "NOWY RAPORT WOJENNY"
      : action === "updated"
      ? "ZAKTUALIZOWANO RAPORT"
      : "USUNIĘTO RAPORT";

  await publish(ABLY_CHANNEL, "update", {
    action, // 'added' | 'updated' | 'removed'
    name: logData?.opponent || logData?.name || "",
    title,
    message: logData?.opponent || "",
    severity: "info",
    timestamp: Date.now(),
  });

  await notifyDiscord({
    action,
    section: "ZPK — War Logs",
    title,
    description: logData?.opponent
      ? `Raport wojenny: **${logData.opponent}**`
      : "Raport wojenny",
    fields: [
      {
        name: "Wynik",
        value: RESULT_LABELS[logData?.result] || logData?.result || "—",
        inline: true,
      },
      { name: "Data", value: logData?.date || "—", inline: true },
    ],
  });
};

// Seed — dane startowe z kodu (puste — raporty tworzą admini)
const warSeed = require("./_lib/warSeed.json");

// Wspólne mapowanie dokumentu { logs: [...] } → wpisy.
// Używane zarówno przez migrację legacy, jak i seed.
const warToEntries = (doc) =>
  (doc && Array.isArray(doc.logs) ? doc.logs : []).map((l) => ({
    key: `${PREFIX}${l.id}`,
    data: l,
  }));

// Definicja entry-store'a War Logs (rejestr w blobStore)
const WAR_ENTRIES = {
  storeName: STORE_NAME,
  prefix: PREFIX,
  legacyKey: LEGACY_KEY,
  seed: warSeed,
  toEntries: warToEntries,
};

// Sortowanie jak na froncie: date desc, potem id desc (tie-break).
const sortLogs = (logs) =>
  [...logs].sort((a, b) => {
    const da = String(a.date || "");
    const db = String(b.date || "");
    if (da !== db) return db.localeCompare(da);
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  });

// Dozwolone wyniki — dokładnie te cztery, które renderują karta i modal
// (t(`warLogs.results.${r}`)). "ALL" z RESULT_FILTERS to filtr listy, nie wynik.
const RESULT_VALUES = ["WIN", "LOSS", "EASY_WIN", "DRAW"];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FIELD_LEN = 2000;

const isValidKD = (v) =>
  Array.isArray(v) &&
  v.every(
    (p) =>
      p &&
      typeof p.name === "string" &&
      p.name.trim() !== "" &&
      Number.isFinite(Number(p.kills)) &&
      Number.isFinite(Number(p.deaths))
  );

// Sanity check raportu.
//
// Pola opcjonalne: brak jest OK, śmieć nie. Walidujemy tylko to, co przyszło,
// żeby nie odrzucić wpisów zapisanych przed dopięciem schematu. Sufit długości
// pilnuje budżetu 100 KB — bez niego jedno pole mogłoby zająć cały raport.
const isValidLog = (log) => {
  if (!log || typeof log !== "object") return false;
  if (typeof log.opponent !== "string" || log.opponent.trim() === "") return false;
  if (log.date !== undefined && (typeof log.date !== "string" || !ISO_DATE.test(log.date))) return false;
  if (log.result !== undefined && !RESULT_VALUES.includes(log.result)) return false;
  if (log.enemyKD !== undefined && !isValidKD(log.enemyKD)) return false;
  if (log.memberKD !== undefined && !isValidKD(log.memberKD)) return false;
  for (const value of Object.values(log)) {
    if (typeof value === "string" && value.length > MAX_FIELD_LEN) return false;
  }
  return true;
};

// Generuj ID na podstawie timestampu (kolizje w tej samej ms rozwiązuje
// pętla z onlyIfNew w POST)
const generateId = () => Date.now();

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders(event), body: "" };
  }

  try {
    // ==================== GET ====================
    if (event.httpMethod === "GET") {
      const { entries } = await readEntryStore(event, WAR_ENTRIES);
      const logs = sortLogs(entries.map((e) => e.data));
      return json(200, { ok: true, logs }, {}, event);
    }

    // ============ POST / DELETE — admin only ============
    const rl = rateLimit(event, 30);
    if (!rl.allowed) {
      return json(429, { ok: false, error: "RATE_LIMITED" }, { "Retry-After": String(rl.retryAfterSec) }, event);
    }

    if (bodyTooLarge(event)) {
      return json(413, { ok: false, error: "BODY_TOO_LARGE" }, {}, event);
    }

    let body = {};
    try {
      body = JSON.parse(event.body || "{}");
    } catch (err) {
      return json(400, { ok: false, error: "BAD_JSON" }, {}, event);
    }

    const { access_token, log, id } = body;

    const admin = await verifyAdmin(access_token);
    if (!admin.ok) {
      return json(403, { ok: false, error: admin.error || "ADMIN_CHECK_FAILED" }, {}, event);
    }
    if (!admin.is_admin) {
      return json(403, { ok: false, error: "FORBIDDEN_NOT_ADMIN" }, {}, event);
    }

    // ==================== DELETE ====================
    if (event.httpMethod === "DELETE") {
      if (id == null) {
        return json(400, { ok: false, error: "MISSING_ID" }, {}, event);
      }
      const store = await resolveStore(event, STORE_NAME, LEGACY_KEY, warSeed);
      const key = `${PREFIX}${id}`;
      const existing = await readEntry(store, key);
      if (!existing) {
        return json(404, { ok: false, error: "NOT_FOUND" }, {}, event);
      }
      await removeEntry(store, key);
      await publishUpdate("removed", existing.data);
      await audit("war.remove", `id: ${id} opponent: ${existing.data.opponent || "?"}`, admin.user);

      // Świeży snapshot — odfiltruj skasowany wpis (list może go jeszcze
      // pokazywać przez chwilę przy eventual consistency edge'ów).
      const { entries } = await readEntryStore(event, WAR_ENTRIES);
      const logs = sortLogs(
        entries.filter((e) => e.key !== key).map((e) => e.data)
      );
      return json(200, { ok: true, logs }, {}, event);
    }

    // ==================== POST ====================
    if (event.httpMethod === "POST") {
      if (!isValidLog(log)) {
        return json(400, { ok: false, error: "INVALID_LOG" }, {}, event);
      }
      const size = Buffer.byteLength(JSON.stringify(log), "utf8");
      if (size > MAX_LOG_SIZE) {
        return json(413, { ok: false, error: "LOG_TOO_LARGE" }, {}, event);
      }
      const store = await resolveStore(event, STORE_NAME, LEGACY_KEY, warSeed);

      let id = log.id;
      let key;
      let action = "added";

      if (id == null) {
        // Nowy raport — wygeneruj unikalne id i zapisz atomowo (onlyIfNew).
        // Kolizja w tej samej ms (druga instancja) → retry z nowym id.
        let res = { modified: false };
        for (let attempt = 0; attempt < MAX_ID_ATTEMPTS && !res.modified; attempt += 1) {
          id = generateId();
          key = `${PREFIX}${id}`;
          res = await writeEntry(store, key, { ...log, id }, { onlyIfNew: true });
        }
        if (!res.modified) {
          return json(409, { ok: false, error: "CONFLICT" }, {}, event);
        }
      } else {
        // Upsert po id — atomiczny: nowy → onlyIfNew, istniejący → onlyIfMatch.
        key = `${PREFIX}${id}`;
        let res = await writeEntry(store, key, log, { onlyIfNew: true });
        if (!res.modified) {
          const existing = await readEntry(store, key);
          if (existing) {
            // Nadpisanie istniejącego wpisu = edycja raportu, nie nowy raport.
            action = "updated";
            res = await writeEntry(store, key, log, { onlyIfMatch: existing.etag });
          } else {
            res = await writeEntry(store, key, log, { onlyIfNew: true });
          }
        }
        if (!res.modified) {
          return json(409, { ok: false, error: "CONFLICT" }, {}, event);
        }
      }

      await publishUpdate(action, { ...log, id });
      await audit(
        action === "updated" ? "war.update" : "war.add",
        `opponent: ${log.opponent} id: ${id}`,
        admin.user
      );

      const { entries } = await readEntryStore(event, WAR_ENTRIES);
      const logs = sortLogs(entries.map((e) => e.data));
      // `log` z nadanym id pozwala frontowi pokazać JSON zapisanego raportu.
      return json(200, { ok: true, logs, log: { ...log, id } }, {}, event);
    }

    return json(405, { ok: false, error: "METHOD_NOT_ALLOWED" }, {}, event);
  } catch (err) {
    return handleError(err, "war-store", event);
  }
};