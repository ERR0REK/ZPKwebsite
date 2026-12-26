// netlify/functions/_lib/security.js
// Wspólne zabezpieczenia dla funkcji Netlify.
//
// Zawiera:
//   1. CORS — tylko dozwolone domeny (zamiast "*")
//   2. Rate limiting — limit zapytań na IP (in-memory, best-effort)
//   3. Limit rozmiaru body
//   4. Audit log — zapis działań adminów do Netlify Blobs
//   5. Bezpieczne komunikaty błędów (zero stack trace'ów w odpowiedziach)

const { getStore } = require("@netlify/blobs");

// ============================================================
// 1. CORS — tylko dozwolone domeny
// ============================================================

// Domena, na której działa funkcja (z nagłówka Host) + allowlista origins.
// Origin "*" jest zabroniony — obca strona nie może wywołać naszych funkcji.
const ALLOWED_ORIGINS = [
  "https://dev-zpkwebsite.netlify.app",
  // Produkcja (gałąź `official`). Był tu tylko wariant dev — dopóki frontend
  // i funkcje żyją na jednej domenie, CORS i tak nie jest wymuszany
  // (same-origin), więc brak tej pozycji był niewidoczny. Wyszedłby na jaw
  // dopiero przy preview deployu lub u dowolnego klienta cross-origin.
  "https://official-zpkwebsite.netlify.app",
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:3002",
  "http://localhost:3003",
  "http://localhost:3004",
  "http://localhost:3005",
  "http://localhost:3006",
  "http://localhost:3007",
  "http://localhost:3008",
  "http://localhost:3009",
];

function corsHeaders(event) {
  const origin = (event && event.headers && event.headers.origin) || "";
  // Bez nagłówka Origin (np. OPTIONS preflight, curl, same-origin fetch)
  // zwracamy "*" — przeglądarka i tak wymusi CORS dla cross-origin.
  const allowed = !origin ? "*" : ALLOWED_ORIGINS.includes(origin) ? origin : "";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS, DELETE",
    "Vary": "Origin",
  };
}

// ============================================================
// 2. Rate limiting — limit zapytań na IP
// ============================================================
// Funkcje serverless są efemeryczne — limit działa w obrębie "ciepłej"
// instancji. To ochrona "najlepszej starań" przed spamem, nie twardy
// firewall. Wystarcza, żeby odstraszyć skrypty brute-force.

const RATE_WINDOW_MS = 60 * 1000; // okno 60 s
const rateBuckets = new Map(); // ip -> { count, windowStart }

// Klucz kubełka wywodzi się z nagłówka X-Forwarded-For, a więc w części
// steruje nim klient — każda nowa wartość to nowy wpis w mapie, której
// dotąd nikt nie sprzątał. Przy limitach 15-60 żąd./min jedna ciepła
// instancja potrafiła to rozdmuchać do wyczerpania pamięci. Miótacz
// usuwa wygasłe kubełki raz na okno; twardy sufit chroni pamięć, gdyby
// mapa mimo to rosła szybciej, niż zdążała wygasać.
const MAX_RATE_BUCKETS = 10000;
let lastSweepAt = 0;

function sweepRateBuckets(now) {
  if (now - lastSweepAt < RATE_WINDOW_MS) return;
  lastSweepAt = now;
  for (const [key, bucket] of rateBuckets) {
    if (now - bucket.windowStart > RATE_WINDOW_MS) rateBuckets.delete(key);
  }
  if (rateBuckets.size > MAX_RATE_BUCKETS) {
    console.warn(
      `rateLimit: mapa ma ${rateBuckets.size} kubełków (sufit ${MAX_RATE_BUCKETS}) — reset liczników`
    );
    rateBuckets.clear();
  }
}

// Zwraca { allowed: true } albo { allowed: false, retryAfterSec }
function rateLimit(event, maxRequestsPerMinute = 60) {
  const ip = (event && event.headers && (event.headers["x-forwarded-for"] || ""))
    .split(",")[0]
    .trim() || "unknown";
  const now = Date.now();
  sweepRateBuckets(now);
  const bucket = rateBuckets.get(ip) || { count: 0, windowStart: now };

  if (now - bucket.windowStart > RATE_WINDOW_MS) {
    bucket.count = 0;
    bucket.windowStart = now;
  }

  bucket.count += 1;
  rateBuckets.set(ip, bucket);

  if (bucket.count > maxRequestsPerMinute) {
    const retryAfterSec = Math.ceil((bucket.windowStart + RATE_WINDOW_MS - now) / 1000);
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true };
}

// ============================================================
// 3. Limit rozmiaru body
// ============================================================

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function bodyTooLarge(event, maxBytes = MAX_BODY_BYTES) {
  const raw = event.body || "";
  return Buffer.byteLength(raw, "utf8") > maxBytes;
}

// ============================================================
// 4. Audit log — zapis działań adminów do Blobs
// ============================================================

const AUDIT_STORE = "zpk-audit";
const AUDIT_PREFIX = "actions/";
const AUDIT_LIMIT = 100; // trzymamy ostatnie 100 akcji

// adminInfo: { id, username } (z verifyAdmin)
//
// Zapis jest APPEND-ONLY (jedna akcja = jeden klucz), a nie read-modify-write
// na jednym kluczu. Blobs nie ma kontroli współbieżności — dwa równoległe
// `audit()` czytałyby tę samą historię i jedno cicho nadpisało drugie, więc
// wpisy gubiłyby się bez śladu. Przy unikalnych kluczach zapis nie zależy od
// tego, co leżało w store w tej samej chwili. (Reguła domowa Netlify: nie
// budować liczników ani read-modify-write na kluczu bloba.)
async function audit(action, detail, adminInfo = {}) {
  try {
    const store = getStore({ name: AUDIT_STORE, consistency: "strong" });
    const entry = {
      at: new Date().toISOString(),
      action,
      detail: String(detail || "").slice(0, 200),
      admin_id: adminInfo.id || "unknown",
      admin_username: adminInfo.username || "unknown",
    };
    // Klucze sortują się chronologicznie: base36 z epoch ma stałą długość.
    // Sufitet rozstrzyga dwie akcje z tej samej milisekundy — to nie jest
    // liczba security-sensitive, tylko rozstrzygnięcie kolizji kluczy.
    const key =
      AUDIT_PREFIX +
      Date.now().toString(36) +
      "-" +
      Math.random().toString(36).slice(2, 8);
    await store.setJSON(key, entry);
    await pruneAudit(store);
  } catch (err) {
    // Audit to bonus — nie może wywalić głównej akcji.
    console.warn("audit log skipped:", err.message);
  }
}

// Przycina log do AUDIT_LIMIT, kasując najstarsze. Leniwe: wołane po zapisie,
// więc koszt amortyzuje się przy każdej akcji admina. Pominięty cleanup nie
// gubi wpisów — zostawia tylko log dłuższy niż trzeba.
async function pruneAudit(store) {
  const { blobs } = await store.list({ prefix: AUDIT_PREFIX });
  if (blobs.length <= AUDIT_LIMIT) return;
  const stale = blobs
    .sort((a, b) => a.key.localeCompare(b.key))
    .slice(0, blobs.length - AUDIT_LIMIT);
  await Promise.all(stale.map((b) => store.delete(b.key)));
}

// ============================================================
// 5. Bezpieczne błędy — zero stack trace'ów w odpowiedziach
// ============================================================

// Loguje pełny błąd na serwerze, ale do odpowiedzi zwraca generyczny kod.
// event opcjonalny — CORS z allowlisty, gdy znamy origin.
function handleError(err, context, event) {
  console.error(`${context} error:`, err && err.message ? err.message : err);
  return {
    statusCode: 500,
    headers: corsHeaders(event),
    body: JSON.stringify({ ok: false, error: "SERVER_ERROR" }),
  };
}

module.exports = {
  corsHeaders,
  rateLimit,
  bodyTooLarge,
  audit,
  handleError,
  ALLOWED_ORIGINS,
  json: (statusCode, body, headers, event) => ({
    statusCode,
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }),
};
