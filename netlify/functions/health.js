// Endpoint zdrowia: GET /api/health
//
// Do monitoringu (UptimeRobot / curl / bot) — NIE używa go frontend.
// Raportuje:
//   - per store: `ok`, `source` ("blobs" / "in-memory"), a dla entry-store'ów
//     też `entries` (faktyczna liczba wpisów pod realnym prefiksem),
//   - `blobs.degraded` + `blobs.lastFailure` — które store'y wpadły w
//     awaryjny magazyn in-memory i z jakim błędem,
//   - kontekst deploya (production / branch-deploy / ...),
//   - czy ABLY_API_KEY jest skonfigurowany (LIVE vs STANDBY na froncie).
//
// Odpowiedzi: 200 gdy wszystko działa, 503 gdy którykolwiek store padł LUB
// wpadł w magazyn in-memory. To drugie jest właśnie objawem "dane znikają
// po kilku minutach" — zapisy trafiają do pamięci efemerycznej instancji
// i giną przy jej restarcie, więc monitor MA to wyłapywać, nie przemilczać.
// Bez rate limitu celowo: to tani GET, a monitory nie mogą dostać 429
// (uznaliby awarię).

const { json, corsHeaders } = require("./_lib/discord");
const { handleError } = require("./_lib/security");
const { resolveStore, listEntries, getStoreDiagnostics } = require("./_lib/blobStore");

// Store'y, z których korzystają funkcje.
//
// WAŻNE: health przechodzi przez resolveStore — ten sam tor co kos-store /
// war-store — więc raportuje to, co realnie widzi aplikacja. Wcześniej
// wołał getStore + getStoreOptions(event) i pingował klucze LEGACY
// ("targets", "logs"), które migracja na model "jeden wpis = jeden blob"
// już usunęła. Testował więc wyłącznie łączność i nigdy nie zauważył, że
// cały ruch poszedł do awaryjnego magazynu in-memory.
//
// Entry-store'y (prefix) są liczone przez list() pod realnym prefiksem,
// więc `entries` to faktyczna liczba wpisów, a nie "store osiągalny".
// Store'y jednokluczowe (key) — announce i audit — tylko pingują klucz.
const STORES = [
  { name: "zpk-kos", prefix: "targets/" },
  { name: "zpk-war-logs", prefix: "logs/" },
  { name: "zpk-kos-activity", prefix: "activity/" },
  { name: "zpk-announce", key: "history" },
  { name: "zpk-audit", prefix: "actions/" },
];

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders(event), body: "" };
  }

  try {
    const started = Date.now();
    const blobs = { ok: true, stores: [], degraded: [] };
    let anyFail = false;

    for (const def of STORES) {
      const entry = { name: def.name, ok: false };
      try {
        const store = await resolveStore(event, def.name, def.key || def.prefix, null);
        entry.ok = true;
        if (def.prefix) {
          const keys = await listEntries(store, def.prefix);
          entry.entries = keys.length;
        }
      } catch (err) {
        entry.error = String((err && err.message) || err).slice(0, 150);
        anyFail = true;
      }
      blobs.stores.push(entry);
    }

    // Store'y w awaryjnym magazynie in-memory = cicha utrata zapisów.
    // resolveStore NIE rzuca w takim przypadku, więc bez tego health
    // pokazywałby "ok" przy faktycznie psującej się warstwie danych.
    const diag = getStoreDiagnostics();
    blobs.lastFailure = diag.lastFailure || null;
    for (const entry of blobs.stores) {
      const degraded = diag.degraded.includes(entry.name);
      entry.source = degraded
        ? "in-memory"
        : diag.resolved.includes(entry.name)
          ? "blobs"
          : "unknown";
      if (degraded) blobs.degraded.push(entry.name);
    }
    if (blobs.degraded.length > 0) anyFail = true;
    blobs.ok = !anyFail;

    // Informacje o deployu — tylko te, które Netlify faktycznie udostępni.
    const env = (key) => (process.env[key] ? process.env[key] : undefined);

    const payload = {
      ok: !anyFail,
      service: "zpkwebsite-api",
      timestamp: new Date().toISOString(),
      latencyMs: Date.now() - started,
      deploy: {
        context: env("CONTEXT") || "unknown",
        branch: env("BRANCH") || undefined,
        commitRef: env("COMMIT_REF") || undefined,
        deployId: env("DEPLOY_ID") || undefined,
      },
      runtime: {
        node: process.version,
      },
      ablyConfigured: !!env("ABLY_API_KEY"),
      blobs,
    };

    return json(anyFail ? 503 : 200, payload, {}, event);
  } catch (err) {
    return handleError(err, "health", event);
  }
};