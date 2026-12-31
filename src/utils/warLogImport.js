// src/utils/warLogImport.js
//
// Import raportów wojennych z JSON — parsowanie i walidacja po stronie klienta.
//
// Serwer (netlify/functions/war-store.js) i tak waliduje i autoryzuje KAŻDY
// zapis osobno. Ta warstwa istnieje tylko po to, żeby admin zobaczył
// „12 poprawnych, 3 odrzucone i dlaczego" ZANIM kliknie Importuj — inaczej
// dowiaduje się o błędach z komunikatu po połowie importingu.
//
// Akceptowane kształty wejścia:
//   { "logs": [ ... ] }   — dokładnie plik, który panel potrafi wyeksportować
//   [ ... ]               — goła tablica raportów
//   { "log": { ... } }    — pojedynczy raport (ten sam klucz co zwraca POST)
//
// Reguły walidacji celnie odbijają isValidLog() z war-store.js. Rozjazd między
// nimi oznaczałby, że klient obiecuje jedno, a serwer odrzuca inne.

export const RESULT_VALUES = ["WIN", "LOSS", "EASY_WIN", "DRAW"];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FIELD_LEN = 2000;

// Sufit importu. Rate-limit na /api/war-store to 30 żądań / 60 s, a import
// wysyła po jednym żądaniu na raport — bez tego wklejenie tysiąca wpisów
// zakleiło by panel na kilkadziesiąt minut.
export const MAX_IMPORT_ENTRIES = 200;
const MAX_TEXT_LENGTH = 1024 * 1024; // 1 MB wklejonego JSON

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

// Odręczenie isValidLog() z serwera. Zwraca powód odrzucenia albo null.
export const rejectReason = (log) => {
  if (!log || typeof log !== "object" || Array.isArray(log)) {
    return "wpis nie jest obiektem";
  }
  if (typeof log.opponent !== "string" || log.opponent.trim() === "") {
    return "brak pola opponent (wymagane)";
  }
  if (log.date !== undefined && (typeof log.date !== "string" || !ISO_DATE.test(log.date))) {
    return "pole date musi mieć format RRRR-MM-DD";
  }
  if (log.result !== undefined && !RESULT_VALUES.includes(log.result)) {
    return `pole result musi być jednym z: ${RESULT_VALUES.join(", ")}`;
  }
  if (log.enemyKD !== undefined && !isValidKD(log.enemyKD)) {
    return "pole enemyKD musi być tablicą { name, kills, deaths }";
  }
  if (log.memberKD !== undefined && !isValidKD(log.memberKD)) {
    return "pole memberKD musi być tablicą { name, kills, deaths }";
  }
  for (const value of Object.values(log)) {
    if (typeof value === "string" && value.length > MAX_FIELD_LEN) {
      return `pole przekracza ${MAX_FIELD_LEN} znaków`;
    }
  }
  return null;
};

// Wyłuszcza z wejścia listę kandydatów na raporty. Zwraca null, gdy kształt
// dokumentu jest nieznany — wtedy nie ma sensu zgadywać dalej.
const extractCandidates = (doc) => {
  if (Array.isArray(doc)) return doc;
  if (doc && typeof doc === "object") {
    if (Array.isArray(doc.logs)) return doc.logs;
    if (doc.log && typeof doc.log === "object") return [doc.log];
  }
  return null;
};

/**
 * Parsuje i waliduje wklejony JSON.
 *
 * @param {string} text surowa treść
 * @returns {{ ok: boolean, logs: object[], rejected: {index:number, opponent:string, reason:string}[], error?: string }}
 *   `ok: false` tylko gdy nie da się tego w ogóle przetworzyć (zły JSON,
 *   nieznany kształt, za dużo wpisów). Pojedyncze wadliwe wpisy trafiają do
 *   `rejected`, a dobre do `logs` — import nie ma umierać przez jeden zły wpis.
 */
export const parseWarLogsImport = (text) => {
  const empty = { ok: false, logs: [], rejected: [] };

  if (typeof text !== "string" || text.trim() === "") {
    return { ...empty, error: "Wklej JSON albo wybierz plik." };
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return {
      ...empty,
      error: `Plik jest za duży (limit ${MAX_TEXT_LENGTH / 1024 / 1024} MB).`,
    };
  }

  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return { ...empty, error: `Nieprawidłowy JSON: ${err.message}` };
  }

  const candidates = extractCandidates(doc);
  if (!candidates) {
    return {
      ...empty,
      error:
        'Nie rozpoznaję kształtu. Oczekiwane { "logs": [...] }, goła tablica [...] albo { "log": {...} }.',
    };
  }
  if (candidates.length === 0) {
    return { ...empty, error: "Dokument nie zawiera żadnych raportów." };
  }
  if (candidates.length > MAX_IMPORT_ENTRIES) {
    return {
      ...empty,
      error: `Za dużo raportów na raz: ${candidates.length}. Limit to ${MAX_IMPORT_ENTRIES} (rate-limit API to 30 żądań/min).`,
    };
  }

  const logs = [];
  const rejected = [];
  candidates.forEach((candidate, index) => {
    const reason = rejectReason(candidate);
    if (reason) {
      rejected.push({
        index,
        opponent:
          candidate && typeof candidate === "object" && typeof candidate.opponent === "string"
            ? candidate.opponent
            : "",
        reason,
      });
      return;
    }
    // id z importu celowo usuwamy: serwer generuje własne (timestamp), a
    // podanie cudzego id NADPISAŁOBY istniejący raport zamiast dodać nowy.
    // Celowa edycja ma do tego osobną ścieżkę (formularz + editingId).
    const { id: _droppedId, ...rest } = candidate;
    logs.push(rest);
  });

  return { ok: logs.length > 0, logs, rejected };
};