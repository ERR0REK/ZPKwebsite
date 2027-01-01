/* src/Components/Shared/VersionNotice.jsx
 *
 * Baner „wyszła nowa wersja strony".
 *
 * Skąd bierze informację o wersji: scripts/write-version.js generuje
 * public/version.json przy KAŻDYM buildzie (buildId = short SHA + znacznik
 * czasu). Ten komponent pobiera plik i porównuje z tym, co zapamiętał w
 * localStorage. Różnica = w przeglądarce leży starsza kopia strony.
 *
 * Dlaczego nie Ably: realtime dociera tylko do kart otwartych w tej chwili
 * i wymaga kogoś, kto musi pamiętać o ogłoszeniu. Znacznik z buildu daje się
 * przeoczyć tylko raz — przy pierwszej wizycie — a potem działa sam.
 *
 * Zachowania celowe, nie przypadkowe:
 *  - pierwsza wizyta NIE pokazuje banera (nie ma z czym porównać), tylko
 *    cicho zapisuje bieżącą wersję. Nikt nie dostaje banera w pierwszej minucie;
 *  - baner nigdy nie odświeża strony sam. Ktoś może być w połowie wypełnianego
 *    formularza w KOS albo przewijać war logi — przeładowanie zawsze jest
 *    świadomym kliknięciem;
 *  - fetch z cache-busterem i cache: 'no-store'. CDN potrafi trzymać stary
 *    version.json dłużej niż resztę strony, a wtedy baner nie pokazałby się
 *    nigdy i byłoby to ciche;
 *  - link do changeloga WYMUSZA przeładowanie. Zmiana samego hasha nie podmienia
 *    bundla, a wpisy changeloga leżą w bundlu — bez reloadu czytałoby się
 *    starą listę zmian i cały sens banera by zniknął;
 *  - każda awaria (404 przed pierwszym buildem, brak sieci, zablokowany
 *    localStorage w trybie prywatnym) kończy się milczeniem. Baner jest
 *    dodatkiem, nie funkcją, i nie może być źródłem kolejnych błędów.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowUpRight, RefreshCw, X } from 'lucide-react';

import './VersionNotice.css';

const STORAGE_KEY = 'zpk_seen_build';
const VERSION_URL = '/version.json';

// Interwał na wypadek karty otwartej przez wiele godzin — deploy w trakcie
// nie powinien czekać na ręczne odświeżenie strony.
const RECHECK_MS = 15 * 60 * 1000;

const readSeenBuild = () => {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch (e) {
    return null;
  }
};

const writeSeenBuild = (buildId) => {
  try {
    window.localStorage.setItem(STORAGE_KEY, buildId);
  } catch (e) {
    // Bez localStorage baner po prostu wróci przy najbliższej wizycie.
    // Lepiej to niż przerywanie użytkownikowi komunikatem o błędzie.
  }
};

const VersionNotice = () => {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);

  // Nowej wersji nie trzymam w state, tylko w ref: zapis do state przy każdym
  // sprawdzeniu interwałowym prze-renderowywałby komponent na darmo, a
  // dismiss() i tak czyta już tylko ref.
  const pendingRef = useRef(null);
  const checkingRef = useRef(false);

  const check = useCallback(async () => {
    // visibilitychange potrafi odpalić się kilka razy z rzędu — jedno
    // równoległe zapytanie na raz, zamiast kilkunastu.
    if (checkingRef.current) return;
    checkingRef.current = true;

    let remote = null;
    try {
      const res = await fetch(`${VERSION_URL}?t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.buildId === 'string') {
          remote = data.buildId;
        }
      }
    } catch (e) {
      checkingRef.current = false;
      return; // brak pliku / brak sieci — milczymy
    }

    checkingRef.current = false;
    if (!remote) return;

    const seen = readSeenBuild();

    // Pierwsza wizyta: nie ma z czym porównać. Zapamiętujemy i chowamy się.
    if (!seen) {
      writeSeenBuild(remote);
      return;
    }

    if (seen === remote) return;

    pendingRef.current = remote;
    setVisible(true);
  }, []);

  useEffect(() => {
    check();

    const interval = setInterval(check, RECHECK_MS);

    // Powrót do karty po godzinie to najczęstszy scenariusz „starej" przeglądarki.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [check]);

  // „Zamknij" i „Co się zmieniło" oznaczają: tę wersję widziałem, nie
  // przypominaj. Bez zapisu baner wracałby przy każdym powrocie do karty.
  const dismiss = useCallback(() => {
    if (pendingRef.current) {
      writeSeenBuild(pendingRef.current);
    }
    setVisible(false);
  }, []);

  const goChangelog = useCallback(
    (e) => {
      e.preventDefault();
      dismiss();
      // replaceState podmienia URL bez nawigacji, więc reload() ładuje już
      // adres z#/changelog — to on decyduje, co pokaże się po przeładowaniu.
      const target = `${window.location.pathname}${window.location.search}#/changelog`;
      window.history.replaceState(null, '', target);
      window.location.reload();
    },
    [dismiss]
  );

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          className="version-notice"
          role="status"
          initial={{ opacity: 0, y: -40 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -40 }}
          transition={{ type: 'spring', stiffness: 260, damping: 26 }}
        >
          <span className="version-notice-icon">
            <RefreshCw size={15} />
          </span>

          <div className="version-notice-body">
            <span className="version-notice-tag">
              {t('versionNotice.tag', 'AKTUALIZACJA')}
            </span>
            <span className="version-notice-text">
              {t(
                'versionNotice.text',
                'Strona zaktualizowała się w trakcie Twojej wizyty. Odśwież, żeby zobaczyć zmiany.'
              )}
            </span>
          </div>

          <a className="version-notice-link" href="#/changelog" onClick={goChangelog}>
            {t('versionNotice.link', 'Co się zmieniło')}
            <ArrowUpRight size={13} />
          </a>

          <button
            className="version-notice-reload"
            onClick={() => window.location.reload()}
          >
            <RefreshCw size={13} />
            {t('versionNotice.reload', 'Odśwież')}
          </button>

          <button
            className="version-notice-close"
            onClick={dismiss}
            aria-label={t('versionNotice.dismiss', 'Zamknij')}
          >
            <X size={14} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default VersionNotice;