// netlify/functions/_lib/notify.js
//
// Powiadomienia wychodzące na Discorda przez webhook.
//
// Zasady — celowo te same co w ably.js, bo to ten sam gatunek kodu:
//   - NIGDY nie rzuca. Powiadomienie to dodatek do zapisu, nie jego część:
//     niedostępny Discord nie może cofnąć dodanego raportu ani celu KOS.
//   - Brak DISCORD_WEBHOOK_URL → { sent: false, reason: "not_configured" }.
//   - Krótki timeout: wolny Discord nie może zawieszać odpowiedzi API.
//   - Błąd HTTP (w tym 429 = rate limit Discorda) → log i cisza, bez retry.
//
// DLACZEGO USUWANIE MILCZY
// Masowe usuwanie i import JSON kręcą osobnym żądaniem na każdy wpis, więc
// 200 raportów to 200 wywołań. Webhooki Discorda limittują się w okolicach
// 5 żądań na 2 sekundy i potrafią czasowo zablokować adres za przesadzenie.
// Usunięcie jest rutynowe i nikt nie czeka na nie na Discordzie, więc
// SILENT_ACTIONS wycina je tutaj — w jednym miejscu, dla obu magazynów.
// Dodanie i edycja zostają: to one są informacją, której ludzie chcą w kanale.

const WEBHOOK_URL_ENV = "DISCORD_WEBHOOK_URL";
const TIMEOUT_MS = 2500;

// Czynności, o których Discord nie jest powiadomiony — celowo.
const SILENT_ACTIONS = new Set(["removed"]);

const COLORS = {
  added: 0x22c55e, // zielony
  updated: 0xfbbf24, // bursztyn
};

/**
 * Wysyła jeden embed na webhook Discorda.
 *
 * @param {object} opts
 * @param {"added"|"updated"|"removed"} opts.action  Decyduje o kolorze i o tym,
 *        czy wysyłamy w ogóle (usunięcie → cisza).
 * @param {string} opts.section                     Np. "ZPK — War Logs".
 * @param {string} opts.title
 * @param {string} [opts.description]
 * @param {Array<{name: string, value: string, inline?: boolean}>} [opts.fields]
 * @returns {Promise<{sent: boolean, reason?: string}>}
 */
async function notifyDiscord({
  action,
  section,
  title,
  description,
  fields = [],
}) {
  if (SILENT_ACTIONS.has(action)) {
    return { sent: false, reason: "silent_action" };
  }

  const url = process.env[WEBHOOK_URL_ENV];
  if (!url) {
    return { sent: false, reason: "not_configured" };
  }

  // Timeout trzyma górną granicę opóźnienia odpowiedzi API. Bez tego
  // zawieszony Discord wstrzymałby zapis raportu do końca timeoutu fetcha.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        username: "ZPK",
        embeds: [
          {
            title,
            description,
            color: COLORS[action] || 0x94a3b8,
            fields,
            footer: { text: section },
          },
        ],
      }),
    });

    // 429 celowo bez retry: funkcja Netlify nie ma gdzie tego odłożyć,
    // a czekanie na retry_after przy 200 wpisach zamieniłoby import
    // w dziesiątki minut. Tempa pilnuje rateLimit(event, 30) w magazynie.
    if (!res.ok) {
      return { sent: false, reason: `HTTP ${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    console.warn(
      `discord notify skipped:`,
      err && err.message ? err.message : err
    );
    return { sent: false, reason: String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { notifyDiscord, SILENT_ACTIONS, WEBHOOK_URL_ENV };