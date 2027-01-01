// Test _lib/notify.js — webhook Discorda.
// Scenariusze:
//   1. Usunięcie → cisza (brak fetcha), choć to jedyna reguła przyjęta świadomie
//   2. Brak DISCORD_WEBHOOK_URL → { sent: false, reason: "not_configured" }
//   3. fetch rzuca (sieć padła) → NIE wychodzi wyjątek na zewnątrz
//   4. Discord oddaje 429/500 → { sent: false, reason: "HTTP <kod>" }, bez retry
//   5. Sukces → { sent: true } i poprawne ciało embeda
// Uruchom: node tests/notify.test.js
//
// To jeden z dwóch adapterów, którego awaria MOŻE być cicha (jak w ably.js),
// więc test pilnuje dokładnie tego: że "cichy" znaczy "nie wysłał", a nie
// "wywrócił funkcję, która zapisuje raport".

const assert = require("assert");
const {
  notifyDiscord,
  SILENT_ACTIONS,
} = require("../netlify/functions/_lib/notify");

const FAKE_URL = "https://example.invalid/api/webhooks/000/aaaa";

// --- licznik i podstawka fetcha -------------------------------------------
let calls = [];
let nextResponse = { ok: true, status: 200 };
let nextError = null;

global.fetch = async (url, options) => {
  calls.push({ url, options });
  if (nextError) throw nextError;
  return nextResponse;
};

const withEnv = async (url, fn) => {
  const previous = process.env.DISCORD_WEBHOOK_URL;
  if (url === undefined) delete process.env.DISCORD_WEBHOOK_URL;
  else process.env.DISCORD_WEBHOOK_URL = url;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DISCORD_WEBHOOK_URL;
    else process.env.DISCORD_WEBHOOK_URL = previous;
  }
};

const reset = () => {
  calls = [];
  nextResponse = { ok: true, status: 200 };
  nextError = null;
};

(async () => {
  // ---- 1. Usunięcie milczy -------------------------------------------------
  reset();
  const r1 = await withEnv(FAKE_URL, () =>
    notifyDiscord({
      action: "removed",
      section: "ZPK — War Logs",
      title: "USUNIĘTO RAPORT",
    })
  );
  assert.strictEqual(r1.sent, false, "S1: sent=false");
  assert.strictEqual(r1.reason, "silent_action", "S1: reason=silent_action");
  assert.strictEqual(calls.length, 0, "S1: fetch NIE został wywołany");
  assert.ok(SILENT_ACTIONS.has("removed"), "S1: 'removed' jest w SILENT_ACTIONS");
  console.log("S1 OK — usunięcie nie wysyła niczego na Discorda");

  // ---- 2. Brak zmiennej środowiskowej --------------------------------------
  reset();
  const r2 = await withEnv(undefined, () =>
    notifyDiscord({ action: "added", section: "s", title: "t" })
  );
  assert.strictEqual(r2.sent, false, "S2: sent=false");
  assert.strictEqual(r2.reason, "not_configured", "S2: reason=not_configured");
  assert.strictEqual(calls.length, 0, "S2: fetch NIE został wywołany");
  console.log("S2 OK — brak DISCORD_WEBHOOK_URL = ciche pominięcie, nie błąd");

  // ---- 3. Sieć padła — adapter nigdy nie rzuca -----------------------------
  reset();
  nextError = new Error("getaddrinfo ENOTFOUND example.invalid");
  const r3 = await withEnv(FAKE_URL, () =>
    notifyDiscord({ action: "added", section: "s", title: "t" })
  );
  assert.strictEqual(r3.sent, false, "S3: sent=false");
  assert.match(r3.reason, /ENOTFOUND/, "S3: reason niesie przyczynę sieciową");
  assert.strictEqual(calls.length, 1, "S3: fetch próbował raz (bez retry)");
  console.log("S3 OK — wywrotka sieciowa nie wychodzi na zewnątrz");

  // ---- 4. Discord nas limittuje / sypie ------------------------------------
  for (const status of [429, 500]) {
    reset();
    nextResponse = { ok: false, status };
    const r4 = await withEnv(FAKE_URL, () =>
      notifyDiscord({ action: "added", section: "s", title: "t" })
    );
    assert.strictEqual(r4.sent, false, `S4/${status}: sent=false`);
    assert.strictEqual(
      r4.reason,
      `HTTP ${status}`,
      `S4/${status}: reason=HTTP ${status}`
    );
    assert.strictEqual(calls.length, 1, `S4/${status}: bez retry`);
  }
  console.log("S4 OK — 429 i 500 kończą się raz, bez pętli odwoływań");

  // ---- 5. Ścieżka sukcesu i kształt embeda ---------------------------------
  reset();
  const r5 = await withEnv(FAKE_URL, () =>
    notifyDiscord({
      action: "updated",
      section: "ZPK — KOS · cele osobiste",
      title: "ZAKTUALIZOWANO CEL W KOS",
      description: "**Kerainff**",
      fields: [{ name: "Typ", value: "Cel osobisty", inline: true }],
    })
  );
  assert.strictEqual(r5.sent, true, "S5: sent=true");
  assert.strictEqual(calls.length, 1, "S5: jedno żądanie");

  const { url, options } = calls[0];
  assert.strictEqual(url, FAKE_URL, "S5: celujemy pod adres z env");
  assert.strictEqual(options.method, "POST", "S5: metoda POST");

  const body = JSON.parse(options.body);
  assert.strictEqual(body.embeds.length, 1, "S5: jeden embed");
  const embed = body.embeds[0];
  assert.strictEqual(embed.title, "ZAKTUALIZOWANO CEL W KOS", "S5: tytuł");
  assert.strictEqual(embed.description, "**Kerainff**", "S5: opis");
  assert.strictEqual(embed.color, 0xfbbf24, "S5: kolor edycji = bursztyn");
  assert.deepStrictEqual(
    embed.fields,
    [{ name: "Typ", value: "Cel osobisty", inline: true }],
    "S5: pola przekazuje bez zmian"
  );
  assert.strictEqual(
    embed.footer.text,
    "ZPK — KOS · cele osobiste",
    "S5: stopka = sekcja"
  );
  console.log("S5 OK — dodanie/edycja wysyłają poprawnego embeda");

  console.log("\n✅ WSZYSTKIE TESTY NOTIFY PRZESZŁY (5/5)");
})().catch((err) => {
  console.error("❌ TEST FAILED:", err.message);
  process.exit(1);
});