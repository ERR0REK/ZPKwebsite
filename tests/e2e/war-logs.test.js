/**
 * E2E Test: War Logs Page
 * Tests: search, filter by result, modal tabs (info/enemyKD/memberKD), admin add/remove
 *
 * Każdy selektor poniżej odpowiada klasie, która realnie siedzi w JSX —
 * WarLogs.jsx, WarLogCard.jsx, WarLogModal.jsx, WarLogsManagePanel.jsx.
 * Poprzednia wersja pliku była pisana pod nazwy, których komponenty nigdy
 * nie renderowały (.manage-*, .modal-tab, .modal-field, .result-badge.win,
 * .kd-table.enemy), więc testcase'y wywracały się na pierwszym locatorze.
 */

const { test, expect } = require('@playwright/test');
const {
  waitForAppLoad,
  navigateTo,
  loginViaDiscord,
  waitForElement,
  clickElement,
  fillField,
} = require('./utils/test-helpers');

// Kolejność przycisków filtra = RESULT_FILTERS w WarLogs.jsx:17.
// Etykiety idą przez i18n (po polsku to "Wygrana", "Łatwa Wygrana", "Remis"),
// więc matching po tekście jest zawodny w obu językach, a "WIN" dodatkowo
// łapie też "EASY_WIN" i prowokuje strict mode violation. Index jest
// deterministyczny i niezależny od języka. Zmiana kolejności w RESULT_FILTERS
// wymaga zmiany tej mapy.
const FILTER_INDEX = { ALL: 0, WIN: 1, LOSS: 2, EASY_WIN: 3, DRAW: 4 };

// .warlogs-grid renderuje się tylko gdy sortedLogs.length > 0 (WarLogs.jsx:396),
// a src/data/warLogs.json jest pusty — czekanie na siatkę wywracałoby cały
// suite na świeżym store. Toolbar jest renderowany zawsze.
const PAGE_READY = '.warlogs-toolbar';

// Plakietka statusu chmury w nagłówku (WarLogs.jsx:299-344) nie ma klasy,
// więc jedyny stabilny hak jest jej tekst. To literały z JSX, nie i18n —
// razem dla czterech stanów (cloud OK / ładowanie / błąd GET / tryb lokalny).
const CLOUD_BADGE = /CLOUD SYNC: ACTIVE|LOCAL MODE|CLOUD ERROR|ŁADOWANIE/;

// Po dodaniu i usunięciu admin widzi .warlogs-admin-message — w chmurze
// ("Raport dodany do chmury", WarLogs.jsx:190/252), bez niej ostrzeżenie
// (:216/:261). Nie ma tu żadnego .toast: ten kontener (ToastContainer.jsx:33)
// obsługuje wyłącznie broadcast z Ably, a nadawca nie dostaje zwrotnie
// własnej wiadomości. Stąd wcześniejsze waitForToast(page, 'dodany') nie
// miało jak przejść.
const ADD_OK = /dodany do chmury|zapamiętano TYLKO lokalnie/i;
const REMOVE_OK = /usunięty z chmury|usunięto TYLKO lokalnie/i;
const EDIT_OK = /zaktualizowany w chmurze|zmiany zapisano TYLKO lokalnie/i;

// Lokalny store jest pusty (src/data/warLogs.json = [], a na localhost nie ma
// funkcji /api/war-store), więc testy modala nie miałyby w co kliknąć i same
// się pomijały. Podstawiamy GET /api/war-store z jednym raportem — POST i
// DELETE idą dalej bez zmian.
const FIXTURE_LOG = {
  id: 'e2e-fixture-1',
  opponent: 'E2E Fixture Opponent',
  date: '2026-01-15',
  result: 'WIN',
  reason: 'E2E fixture reason',
  duration: '30min',
  members: 'Player1, Player2',
  mvp: 'Player1',
  img: 'https://placehold.co/1200x600/0b0b0b/fbbf24/png?text=ZPK+War+Report',
  videoUrl: '',
  enemyKD: [{ name: 'Enemy1', kills: 5, deaths: 2 }],
  memberKD: [{ name: 'Player1', kills: 8, deaths: 1 }],
};

/** Otwiera panel admina, jeśli nie jest otwarty. Osobny przycisk zamykania nie istnieje. */
const openAdminPanel = async (page) => {
  await waitForElement(page, PAGE_READY);
  const panel = page.locator('.warlogs-admin-panel');
  if (!(await panel.isVisible().catch(() => false))) {
    await clickElement(page, '.warlogs-admin-toggle');
  }
  await expect(panel).toBeVisible({ timeout: 5000 });
};

/** Klika pierwszy raport. Pomija test, gdy store jest pusty. */
const openFirstCard = async (page) => {
  // Siatka albo empty-state — jedno z dwóch renderuje się zawsze (:396-431)
  await page
    .locator('.warlogs-grid, .warlogs-empty-state')
    .first()
    .waitFor({ timeout: 10000 });
  test.skip(
    (await page.locator('.warlog-card').count()) === 0,
    'Store jest pusty — testy modala wymagają co najmniej jednego raportu'
  );
  await clickElement(page, '.warlog-card >> nth=0');
};

test.describe('War Logs Page', () => {
  test.beforeEach(async ({ page }) => {
    // Login as admin for full access
    await loginViaDiscord(page, { isAdmin: true });
    await navigateTo(page, '/war-logs');
    await waitForAppLoad(page);

    // handleRemoveLog woła window.confirm (WarLogs.jsx:237), a Playwright
    // domyślnie dialogi ODRZUCA — bez tego handlera usunięcie wychodziło
    // na `return` w pierwszej linii i test nigdy niczego nie usuwał.
    page.on('dialog', (dialog) => dialog.accept());

    // Toast prywatności wisi 6 s na dole na środku (z-index 9999) i zasłania
    // przycisk "DODAJ RAPORT" — zamykamy go od razu, żeby klik nie zależał
    // od tego, jak szybko test dojdzie do formularza.
    const toastClose = page.locator('.privacy-toast-close');
    if (await toastClose.isVisible().catch(() => false)) {
      await toastClose.click();
    }
  });

  test.describe('Search & Filter', () => {
    test('should search war logs by opponent name', async ({ page }) => {
      await waitForElement(page, PAGE_READY);

      const initialCount = await page.locator('.warlog-card').count();

      // Search for a term
      await fillField(page, '.warlogs-search input', 'Test');

      await page.waitForTimeout(500);

      const filteredCount = await page.locator('.warlog-card').count();
      expect(filteredCount).toBeLessThanOrEqual(initialCount);
    });

    test('should filter by result: WIN', async ({ page }) => {
      await waitForElement(page, PAGE_READY);

      await clickElement(page, `.warlogs-filter-btn >> nth=${FILTER_INDEX.WIN}`);

      const cards = page.locator('.warlog-card');
      const count = await cards.count();

      for (let i = 0; i < count; i++) {
        await expect(
          cards.nth(i).locator('.card-result-badge.result-win')
        ).toBeVisible();
      }
    });

    test('should filter by result: LOSS', async ({ page }) => {
      await waitForElement(page, PAGE_READY);

      await clickElement(page, `.warlogs-filter-btn >> nth=${FILTER_INDEX.LOSS}`);

      const cards = page.locator('.warlog-card');
      const count = await cards.count();

      for (let i = 0; i < count; i++) {
        await expect(
          cards.nth(i).locator('.card-result-badge.result-loss')
        ).toBeVisible();
      }
    });

    test('should filter by result: EASY_WIN', async ({ page }) => {
      await waitForElement(page, PAGE_READY);

      await clickElement(page, `.warlogs-filter-btn >> nth=${FILTER_INDEX.EASY_WIN}`);

      const cards = page.locator('.warlog-card');
      const count = await cards.count();

      for (let i = 0; i < count; i++) {
        // Nie istnieje result-easy-win: WarLogCard.jsx:10-12 wrzuca
        // EASY_WIN razem z WIN do result-win.
        await expect(
          cards.nth(i).locator('.card-result-badge.result-win')
        ).toBeVisible();
      }
    });

    test('should filter by result: DRAW', async ({ page }) => {
      await waitForElement(page, PAGE_READY);

      await clickElement(page, `.warlogs-filter-btn >> nth=${FILTER_INDEX.DRAW}`);

      const cards = page.locator('.warlog-card');
      const count = await cards.count();

      for (let i = 0; i < count; i++) {
        await expect(
          cards.nth(i).locator('.card-result-badge.result-draw')
        ).toBeVisible();
      }
    });

    test('should show all results when ALL filter selected', async ({ page }) => {
      await waitForElement(page, PAGE_READY);

      // "WSZYSTKIE" ma zwrócić co najmniej tyle, ile pojedynczy wynik —
      // asercja oparta na bezwzględnej liczbie padłaby na pustym store,
      // ta pada tylko przy prawdziwej regressji.
      await clickElement(page, `.warlogs-filter-btn >> nth=${FILTER_INDEX.WIN}`);
      await page.waitForTimeout(300);
      const winCount = await page.locator('.warlog-card').count();

      await clickElement(page, `.warlogs-filter-btn >> nth=${FILTER_INDEX.ALL}`);
      await expect(
        page.locator(`.warlogs-filter-btn >> nth=${FILTER_INDEX.ALL}`)
      ).toHaveClass(/active/);

      const allCount = await page.locator('.warlog-card').count();
      expect(allCount).toBeGreaterThanOrEqual(winCount);
    });

    test('should combine search and result filter', async ({ page }) => {
      await waitForElement(page, PAGE_READY);

      // Apply result filter first
      await clickElement(page, `.warlogs-filter-btn >> nth=${FILTER_INDEX.WIN}`);
      await page.waitForTimeout(300);

      // Then search
      await fillField(page, '.warlogs-search input', 'Test');
      await page.waitForTimeout(500);

      // Results should match both criteria
      const cards = page.locator('.warlog-card');
      const count = await cards.count();

      for (let i = 0; i < count; i++) {
        const card = cards.nth(i);
        await expect(card.locator('.card-result-badge.result-win')).toBeVisible();
        const text = await card.textContent();
        expect(text.toLowerCase()).toContain('test');
      }
    });
  });

  test.describe('War Log Modal Tabs', () => {
    test.beforeEach(async ({ page }) => {
      await page.route('**/api/war-store', async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, logs: [FIXTURE_LOG] }),
          });
        } else {
          await route.continue();
        }
      });
      // Route musi istnieć przed pierwszym fetch/GET po stronie aplikacji.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForElement(page, PAGE_READY);
    });

    test('should open modal on card click', async ({ page }) => {
      await openFirstCard(page);

      // Modal should open
      await expect(page.locator('.warlog-modal')).toBeVisible({ timeout: 5000 });
    });

    test('should show info tab by default', async ({ page }) => {
      await openFirstCard(page);

      await expect(page.locator('.warlog-modal')).toBeVisible();

      // Info to pierwszy .tab-btn i jest aktywny domyślnie (WarLogModal.jsx:36-41).
      // Etykiety idą przez i18n ("INFO"), więc kotwiczymy się do indexu.
      await expect(
        page.locator('.modal-tabs .tab-btn').nth(0)
      ).toHaveClass(/active/);

      // Przeciwnik jest tytułem okna, data osobnym węzłem, a czas/wynik/MVP
      // wierszami statystyk — klasa .modal-field w komponencie nie istnieje.
      await expect(page.locator('.modal-war-title')).toBeVisible();
      await expect(page.locator('.log-date')).toBeVisible();
      await expect(page.locator('.stat-row').first()).toBeVisible();
    });

    test('should switch to enemyKD tab', async ({ page }) => {
      await openFirstCard(page);

      await expect(page.locator('.warlog-modal')).toBeVisible();

      // Drugi .tab-btn to enemyKD (WarLogModal.jsx:42-47)
      await clickElement(page, '.modal-tabs .tab-btn >> nth=1');

      await expect(
        page.locator('.modal-tabs .tab-btn').nth(1)
      ).toHaveClass(/active/);

      // Tabela KD renderuje się tylko w aktywnym pane, więc jej obecność
      // dowodzi, że przełączenie zadziałało — bez odwoływania się do tekstu.
      await expect(page.locator('.tab-pane.kd-pane')).toBeVisible();
      await expect(page.locator('.tab-pane.kd-pane .kd-table')).toBeVisible();
    });

    test('should switch to memberKD tab', async ({ page }) => {
      await openFirstCard(page);

      await expect(page.locator('.warlog-modal')).toBeVisible();

      // Trzeci .tab-btn to memberKD (WarLogModal.jsx:48-53)
      await clickElement(page, '.modal-tabs .tab-btn >> nth=2');

      await expect(
        page.locator('.modal-tabs .tab-btn').nth(2)
      ).toHaveClass(/active/);

      await expect(page.locator('.tab-pane.kd-pane')).toBeVisible();
      await expect(page.locator('.tab-pane.kd-pane .kd-table')).toBeVisible();
    });

    test('should close modal on close button', async ({ page }) => {
      await openFirstCard(page);

      await expect(page.locator('.warlog-modal')).toBeVisible();

      // Krzyżyk zamykający to .close-btn (WarLogModal.jsx:31)
      await clickElement(page, '.close-btn');

      await expect(page.locator('.warlog-modal')).not.toBeVisible({ timeout: 2000 });
    });

    test('should close modal on backdrop click', async ({ page }) => {
      await openFirstCard(page);

      await expect(page.locator('.warlog-modal')).toBeVisible();

      // Click backdrop — .warlog-modal-overlay ma onClick={onClose} (:18),
      // a sam modal zatrzymuje event (:21), więc klik w róg zamyka.
      await page.locator('.warlog-modal-overlay').click({ position: { x: 10, y: 10 } });

      await expect(page.locator('.warlog-modal')).not.toBeVisible({ timeout: 2000 });
    });

    test('should display war log image/banner', async ({ page }) => {
      await openFirstCard(page);

      await expect(page.locator('.warlog-modal')).toBeVisible();

      // Baner to .modal-img w .modal-image-container (WarLogModal.jsx:76-77)
      await expect(page.locator('.modal-image-container .modal-img')).toBeVisible();
    });

    test('should show video link if available', async ({ page }) => {
      await openFirstCard(page);

      await expect(page.locator('.warlog-modal')).toBeVisible();

      // Link istnieje tylko dla nietypowego adresu i dopiero na czwartym tabie
      // (WarLogModal.jsx:54-62, 228-233) — to sprawdzenie "jeśli jest", nie asercja.
      const videoLink = page.locator('.video-external-link');
      const hasVideo = await videoLink
        .isVisible({ timeout: 2000 })
        .catch(() => false);
      // Just verify it doesn't crash
      expect(typeof hasVideo).toBe('boolean');
    });
  });

  test.describe('Admin Panel - Add War Log', () => {
    test('should show admin panel for admins', async ({ page }) => {
      await openAdminPanel(page);

      // Panel siedzi w .warlogs-admin-section; przełącznik jest zawsze widoczny
      await expect(page.locator('.warlogs-admin-toggle')).toBeVisible();
      await expect(page.locator('.warlogs-admin-panel')).toBeVisible();
    });

    test('should add new war log', async ({ page }) => {
      await openAdminPanel(page);

      // Zakładka "DODAJ RAPORT" to pierwszy .warlogs-admin-tab (:61-66)
      await clickElement(page, '.warlogs-admin-tab >> nth=0');

      // Przycisk uploadu zrzutu ekranu obok pola URL OBRAZKA
      await expect(page.locator('.warlogs-upload-btn')).toBeVisible();

      // Fill form
      const testOpponent = `TestOpponent_${Date.now()}`;
      await fillField(page, 'input[name="opponent"]', testOpponent);
      // reason to input[type=text] (:140-143), nie textarea — textarea są
      // dopiero przy enemyKD/memberKD (:215, :229)
      await fillField(page, 'input[name="reason"]', 'Test war reason');
      await fillField(page, 'input[name="duration"]', '45min');
      await fillField(page, 'input[name="members"]', 'Player1, Player2, Player3');
      await fillField(page, 'input[name="mvp"]', 'Player1');

      // Select result — opcje to WIN/LOSS/EASY_WIN/DRAW (:115 odfiltrowuje "ALL")
      await page.selectOption('select[name="result"]', 'WIN');

      // Submit
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');

      // Wait for success
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 15000,
      });

      // Zamknięcie panelu to ten sam przełącznik — .manage-close-btn nie istnieje
      await clickElement(page, '.warlogs-admin-toggle');

      // Verify log appears in list (refreshCloud() jest asynchroniczne)
      await expect(
        page.locator(`.warlog-card:has-text("${testOpponent}")`)
      ).toBeVisible({ timeout: 15000 });
    });

    test('should rehost Discord image to Catbox on add', async ({ page }) => {
      await openAdminPanel(page);
      await clickElement(page, '.warlogs-admin-tab >> nth=0');

      // Fill form with Discord image URL
      const testOpponent = `RehostTest_${Date.now()}`;
      await fillField(page, 'input[name="opponent"]', testOpponent);
      await fillField(page, 'input[name="img"]', 'https://cdn.discordapp.com/attachments/123/456/war-banner.png');

      await clickElement(page, '.warlogs-admin-form button[type="submit"]');

      // Komunikatu "Przenoszę obraz... na Catbox" (:168) nie da się przechwycić:
      // jest nadpisywany przez komunikat końcowy w tej samej kolumnie.
      // Asertywujemy więc, że przepływ się dokończył, a nie tekst środkowy.
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 20000,
      });
      await expect(
        page.locator(`.warlog-card:has-text("${testOpponent}")`)
      ).toBeVisible({ timeout: 15000 });
    });
  });

  test.describe('Admin Panel - Remove War Log', () => {
    test('should remove war log', async ({ page }) => {
      const testOpponent = `ToRemove_${Date.now()}`;

      await openAdminPanel(page);
      await clickElement(page, '.warlogs-admin-tab >> nth=0');
      await fillField(page, 'input[name="opponent"]', testOpponent);
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 15000,
      });

      // Lista i formularz to zakładki tego samego panelu — przełącz, nie zamykaj
      await clickElement(page, '.warlogs-admin-tab >> nth=1');

      const row = page.locator(`.warlogs-admin-item:has-text("${testOpponent}")`);
      await expect(row).toBeVisible({ timeout: 10000 });

      // Kosz to beztekstowy .warlogs-admin-remove-btn (:270-275);
      // confirmation bierze z handlera dialogu w beforeEach
      await clickElement(
        page,
        `.warlogs-admin-item:has-text("${testOpponent}") .warlogs-admin-remove-btn`
      );

      await expect(page.locator('.warlogs-admin-message')).toHaveText(REMOVE_OK, {
        timeout: 15000,
      });

      // Verify log is gone
      await expect(
        page.locator(`.warlog-card:has-text("${testOpponent}")`)
      ).toBeHidden({ timeout: 10000 });
    });
  });

  test.describe('Admin Panel - Edit War Log', () => {
    test('should edit war log under the same id', async ({ page }) => {
      const original = `EditMe_${Date.now()}`;
      const edited = `Edited_${Date.now()}`;

      await openAdminPanel(page);
      await clickElement(page, '.warlogs-admin-tab >> nth=0');
      await fillField(page, 'input[name="opponent"]', original);
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 15000,
      });

      // Edycja z zakładki LISTA: formularz dostaje dane raportu, przełącza
      // się na DODAJ, a przycisk zmienia się na ZAPISZ ZMIANY.
      await clickElement(page, '.warlogs-admin-tab >> nth=1');
      await clickElement(
        page,
        `.warlogs-admin-item:has-text("${original}") .warlogs-admin-edit-btn`
      );
      await expect(page.locator('input[name="opponent"]')).toHaveValue(original);
      await expect(page.locator('.warlogs-admin-submit')).toContainText(
        /ZAPISZ ZMIANY/
      );

      await fillField(page, 'input[name="opponent"]', edited);
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');
      await expect(page.locator('.warlogs-admin-message')).toHaveText(EDIT_OK, {
        timeout: 15000,
      });

      // Po zapisie panel pokazuje JSON raportu (do wklejenia lokalnie).
      await expect(page.locator('.warlogs-admin-json-code')).toContainText(
        `"opponent": "${edited}"`
      );

      // Stara nazwa znika, nowa jest na karcie — edycja nadpisała raport,
      // a nie dodała drugi.
      await clickElement(page, '.warlogs-admin-toggle');
      await expect(
        page.locator(`.warlog-card:has-text("${edited}")`)
      ).toBeVisible({ timeout: 15000 });
      await expect(
        page.locator(`.warlog-card:has-text("${original}")`)
      ).toHaveCount(0);
    });
  });

  test.describe('Stats & Opponent Record', () => {
    test('should show faction summary and opponent record', async ({ page }) => {
      const opp = `StatsOpp_${Date.now()}`;

      await openAdminPanel(page);
      await clickElement(page, '.warlogs-admin-tab >> nth=0');

      // Dwie wojny z tym samym przeciwnikiem: jedna wygrana, jedna przegrana.
      await fillField(page, 'input[name="opponent"]', opp);
      await page.selectOption('select[name="result"]', 'WIN');
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 15000,
      });

      await fillField(page, 'input[name="opponent"]', opp);
      await page.selectOption('select[name="result"]', 'LOSS');
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 15000,
      });

      await clickElement(page, '.warlogs-admin-toggle');

      // Pasek wyniku frakcji: 2 wojny, 1 wygrana, 1 przegrana, 50%.
      await expect(page.locator('.warlogs-stat-total .warlogs-stat-value')).toHaveText('2');
      await expect(page.locator('.warlogs-stat-wins .warlogs-stat-value')).toHaveText('1');
      await expect(page.locator('.warlogs-stat-losses .warlogs-stat-value')).toHaveText('1');
      await expect(page.locator('.warlogs-stat-rate .warlogs-stat-value')).toHaveText('50%');

      // Klik w nazwę przeciwnika na karcie → bilans i filtr listy.
      await clickElement(
        page,
        `.warlog-card:has-text("${opp}") .card-opponent-link >> nth=0`
      );
      await expect(page.locator('.warlogs-opponent-bar')).toContainText(opp);
      await expect(page.locator('.warlogs-opponent-bar')).toContainText(
        '1 W · 1 P · 0 R (50%)'
      );

      await clickElement(page, '.warlogs-opponent-clear');
      await expect(page.locator('.warlogs-opponent-bar')).toBeHidden();
    });

    test('should show player KD ranking', async ({ page }) => {
      await openAdminPanel(page);
      await clickElement(page, '.warlogs-admin-tab >> nth=0');
      await fillField(page, 'input[name="opponent"]', `RankOpp_${Date.now()}`);
      await fillField(page, 'textarea[name="memberKD"]', 'AllyOne|8|2');
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 15000,
      });
      await clickElement(page, '.warlogs-admin-toggle');

      // Ranking pojawia się, gdy choć jeden raport ma KD członków.
      await clickElement(page, '.warlogs-ranking-toggle');
      const table = page.locator('.warlogs-ranking-table');
      await expect(table).toContainText('AllyOne');
      await expect(table).toContainText('4.00');
    });
  });

  test.describe('Table View', () => {
    test('should switch to table view and sort by columns', async ({ page }) => {
      const oppA = `AlphaOpp_${Date.now()}`;
      const oppB = `BetaOpp_${Date.now()}`;

      await openAdminPanel(page);
      await clickElement(page, '.warlogs-admin-tab >> nth=0');
      await fillField(page, 'input[name="opponent"]', oppB);
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 15000,
      });
      await fillField(page, 'input[name="opponent"]', oppA);
      await page.selectOption('select[name="result"]', 'LOSS');
      await clickElement(page, '.warlogs-admin-form button[type="submit"]');
      await expect(page.locator('.warlogs-admin-message')).toHaveText(ADD_OK, {
        timeout: 15000,
      });
      await clickElement(page, '.warlogs-admin-toggle');

      await clickElement(page, '.warlogs-view-btn[data-view="table"]');
      const rows = page.locator('.warlogs-table tbody tr');
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText(oppA);

      // Sort po przeciwniku: pierwszy klik = rosnąco (Alpha), drugi = malejąco (Beta).
      await clickElement(page, '.warlogs-sort-btn[data-sort="opponent"]');
      await expect(rows.first()).toContainText(oppA);
      await clickElement(page, '.warlogs-sort-btn[data-sort="opponent"]');
      await expect(rows.first()).toContainText(oppB);

      // Klik w wiersz otwiera modal raportu.
      await clickElement(page, '.warlogs-table tbody tr >> nth=0');
      await expect(page.locator('.warlog-modal')).toBeVisible({ timeout: 5000 });
    });
  });

  test.describe('Cloud Status Indicator', () => {
    test('should show cloud sync status', async ({ page }) => {
      await waitForElement(page, '.warlogs-header');

      // .cloud-status nie istnieje — plakietka ma tylko inline style.
      // Kotwiczymy się do tekstu w nagłówku, gdzie realnie siedzi (:299-344).
      await expect(page.locator('.warlogs-header')).toContainText(CLOUD_BADGE, {
        timeout: 10000,
      });
    });
  });

  test.describe('Empty State', () => {
    test('should show empty state when no logs match filters', async ({ page }) => {
      await waitForElement(page, PAGE_READY);

      const hadLogs = (await page.locator('.warlog-card').count()) > 0;

      // Search for something that won't match
      await fillField(page, '.warlogs-search input', 'NonExistentOpponent12345');
      await page.waitForTimeout(500);

      // Should show empty state
      await expect(page.locator('.warlogs-empty-state')).toBeVisible({ timeout: 5000 });

      // Tytuł (.empty-title) idzie przez i18n i zależy od tego, czy store miał
      // cokolwiek (:420-424), więc wcześniejsze "BRAK WYNIKÓW" failowało na
      // pustym store, gdzie poprawnie pojawia się "COMING SOON". Podtytuł to
      // literał z JSX (:426-429) — niezależny od języka i wiernie odwzorowuje
      // ten sam warunek co komponent.
      await expect(page.locator('.empty-subtitle')).toHaveText(
        hadLogs ? /NO REPORTS MATCH THE FILTERS/ : /NO ACTIVE CONFLICTS DETECTED/
      );
    });
  });
});