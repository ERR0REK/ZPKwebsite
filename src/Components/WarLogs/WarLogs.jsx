import React, { useState, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import Navbar from "../Navbar/Navbar";
import WarLogCard from "./WarLogCard";
import WarLogModal from "./WarLogModal";
import DecodedText from "../Shared/DecodedText";
import WarLogsManagePanel from "./WarLogsManagePanel";
import useCloudStore from "../../hooks/useCloudStore";
import { isDiscordImageUrl, rehostImageUrl } from "../../utils/evidence";
import { parseWarLogsImport } from "../../utils/warLogImport";
import { useSession } from "../../Context/SessionContext";
import "./WarLogs.css";
import { AnimatePresence, motion } from "framer-motion";
import { Search, ShieldQuestion, Cloud, CloudOff } from "lucide-react";

import warLogsData from "../../data/warLogs.json";

const RESULT_FILTERS = ["ALL", "WIN", "LOSS", "EASY_WIN", "DRAW"];

// Stabilne referencje dla useCloudStore (poziom modułu) — inline-funkcja
// normalizeFn tworzyła nową referencję przy każdym renderze, co odpalało
// ponowny GET /api/war-store przy każdej zmianie stanu strony.
const WAR_SEED_LOGS = Array.isArray(warLogsData.logs) ? warLogsData.logs : [];
const WAR_NORMALIZE_FN = (res) => (Array.isArray(res.logs) ? res.logs : []);

// via.placeholder.com już nie istnieje (dead link) — własny baner zastępczy
const WAR_BANNER_FALLBACK = "https://placehold.co/1200x600/0b0b0b/fbbf24/png?text=ZPK+War+Report";

// Pusty formularz w jednym miejscu — stan początkowy, reset po zapisie
// i anulowanie edycji.
const emptyForm = () => ({
  opponent: "",
  date: new Date().toISOString().slice(0, 10),
  result: "WIN",
  reason: "",
  duration: "",
  members: "",
  mvp: "",
  img: "",
  videoUrl: "",
  enemyKD: "",
  memberKD: "",
});

// Odmiana „raport" przez liczebniki: 1 raport / 2-4 raporty / 5+ raportów.
const pluralRaport = (n) => {
  const last = n % 10;
  const lastTwo = n % 100;
  if (n === 1) return "raport";
  if (last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14)) return "raporty";
  return "raportów";
};

// KD z zapisanego raportu → tekst w formacie, który parsuje parseKD
// (nick|kills|deaths w linii).
const kdToText = (kd) =>
  Array.isArray(kd) ? kd.map((p) => `${p.name}|${p.kills}|${p.deaths}`).join("\n") : "";

// ═══════════════════════════════════════════════════════════
// Statystyki liczone z istniejących raportów (bez zmian serwera)
// ═══════════════════════════════════════════════════════════
const isWinResult = (result) => result === "WIN" || result === "EASY_WIN";

// Kolejność wyników przy sortowaniu kolumny WYNIK (wygrane na górze przy asc).
const RESULT_RANK = { WIN: 0, EASY_WIN: 1, DRAW: 2, LOSS: 3 };

const sameOpponent = (a, b) =>
  String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

// W/L/D i skuteczność (wygrane / wszystkie wojny, w %).
const tallyLogs = (list) => {
  const wins = list.filter((l) => isWinResult(l.result)).length;
  const losses = list.filter((l) => l.result === "LOSS").length;
  const draws = list.filter((l) => l.result === "DRAW").length;
  const total = list.length;
  return {
    wins,
    losses,
    draws,
    total,
    winRate: total ? Math.round((wins / total) * 100) : 0,
  };
};

// Ranking graczy z KD członków (memberKD) ze wszystkich raportów.
// Nick porównywany bez wielkości liter; sortowanie: K/D, potem kille, potem nick.
const computePlayerRanking = (logs) => {
  const players = new Map();
  for (const log of logs) {
    if (!Array.isArray(log.memberKD)) continue;
    const seenInThisWar = new Set();
    for (const p of log.memberKD) {
      if (!p || !p.name) continue;
      const key = String(p.name).trim().toLowerCase();
      if (!key) continue;
      if (!players.has(key)) {
        players.set(key, { name: String(p.name).trim(), wars: 0, kills: 0, deaths: 0 });
      }
      const row = players.get(key);
      if (!seenInThisWar.has(key)) {
        row.wars += 1;
        seenInThisWar.add(key);
      }
      row.kills += Number(p.kills) || 0;
      row.deaths += Number(p.deaths) || 0;
    }
  }
  return [...players.values()]
    .map((r) => ({ ...r, kd: r.kills / Math.max(1, r.deaths) }))
    .sort((a, b) => b.kd - a.kd || b.kills - a.kills || a.name.localeCompare(b.name));
};

// Aktualna seria z rzędu — lista posortowana od najnowszego raportu.
// Remis albo brak wyniku przerywa serię.
const computeStreak = (sortedLogs) => {
  let streak = null;
  for (const log of sortedLogs) {
    const kind = isWinResult(log.result)
      ? "W"
      : log.result === "LOSS"
      ? "P"
      : null;
    if (!kind) break;
    if (!streak) streak = { kind, count: 1 };
    else if (streak.kind === kind) streak.count += 1;
    else break;
  }
  return streak;
};



const WarLogs = () => {
  const { t } = useTranslation();
  const { session } = useSession();
  const [selectedLog, setSelectedLog] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [resultFilter, setResultFilter] = useState("ALL");
  const [showAdminPanel, setShowAdminPanel] = useState(false);
  const [adminTab, setAdminTab] = useState("add"); // add | list | import
  const [form, setForm] = useState(emptyForm);
  const [adminMessage, setAdminMessage] = useState("");
  // id raportu w trakcie edycji; null = formularz dodaje nowy raport
  const [editingId, setEditingId] = useState(null);
  // Ostatnio zapisany raport — panel pokazuje z niego JSON do skopiowania.
  const [lastSavedLog, setLastSavedLog] = useState(null);
  // Przeciwnik wybrany kliknięciem w nazwę na karcie (null = wszyscy).
  const [opponentFilter, setOpponentFilter] = useState(null);
  const [showRanking, setShowRanking] = useState(false);
  const [showOpponents, setShowOpponents] = useState(false);
  // Widok listy: karty (domyślnie) albo tabela z sortowaniem kolumn.
  const [viewMode, setViewMode] = useState("cards");
  const [sortKey, setSortKey] = useState("date");
  const [sortDir, setSortDir] = useState("desc");
  const [imageUploading, setImageUploading] = useState(false);
  const [imageUploadError, setImageUploadError] = useState("");
  // Import JSON: treść, wynik parsowania, postęp wysyłki i podsumowanie.
  const [importText, setImportText] = useState("");
  const [importReport, setImportReport] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState({ done: 0, total: 0 });
  const [importSummary, setImportSummary] = useState(null);
  // Masowe usuwanie: zaznaczenie, flaga trwania, licznik postępu i raport
  // z podsumowaniem (ile wyszło, co zostało i dlaczego).
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ done: 0, total: 0 });
  const [bulkSummary, setBulkSummary] = useState(null);

  const isAdmin = session?.is_admin === true;

  // ☁️ useCloudStore — fetch z chmury, fallback na seed, realtime (Ably)
  const { data: cloudLogs, cloudReady, refresh: refreshCloud, error: cloudError } = useCloudStore({
    endpoint: "/api/war-store",
    channel: "zpk-war-status",
    seedData: WAR_SEED_LOGS,
    normalizeFn: WAR_NORMALIZE_FN,
  });

  // Sync cloudLogs → local logs state (posortowane)
  const [logs, setLogs] = useState([]);
  useEffect(() => {
    if (cloudLogs) {
      setLogs(
        [...cloudLogs].sort(
          (a, b) => String(b.date || "").localeCompare(String(a.date || ""))
        )
      );
    }
  }, [cloudLogs]);

  // ═══════════════════════════════════════════════════════════
  // 3. Filtrowanie i sortowanie
  // ═══════════════════════════════════════════════════════════
  const sortedLogs = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const filtered = logs.filter((log) => {
      if (opponentFilter && !sameOpponent(log.opponent, opponentFilter)) {
        return false;
      }
      if (
        resultFilter !== "ALL" &&
        (log.result || "").toUpperCase() !== resultFilter
      ) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        log.opponent,
        log.reason,
        log.duration,
        log.mvp,
        log.members,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
    const dir = sortDir === "asc" ? 1 : -1;
    return filtered.sort((a, b) => {
      if (sortKey === "date") {
        return String(a.date || "").localeCompare(String(b.date || "")) * dir;
      }
      if (sortKey === "result") {
        return ((RESULT_RANK[a.result] ?? 9) - (RESULT_RANK[b.result] ?? 9)) * dir;
      }
      return String(a[sortKey] || "").localeCompare(String(b[sortKey] || ""), undefined, {
        sensitivity: "base",
      }) * dir;
    });
  }, [logs, searchTerm, resultFilter, opponentFilter, sortKey, sortDir]);

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "date" ? "desc" : "asc");
    }
  };
  const sortArrow = (key) => (sortKey === key ? (sortDir === "asc" ? " ▲" : " ▼") : "");

  const stats = useMemo(() => tallyLogs(logs), [logs]);
  const streak = useMemo(() => computeStreak(logs), [logs]);
  const opponentStats = useMemo(
    () =>
      opponentFilter
        ? tallyLogs(logs.filter((l) => sameOpponent(l.opponent, opponentFilter)))
        : null,
    [logs, opponentFilter]
  );
  const ranking = useMemo(() => computePlayerRanking(logs), [logs]);

  // Lista przeciwników — jeden wiersz na przeciwnika, bilans liczony z tych samych
  // raportów, które widzi strona (zero nowych danych, zero zmian serwera).
  // Kluczem jest znormalizowana nazwa, dokładnie taka, której używa sameOpponent,
  // inaczej "Viper" i "viper " rozeszłyby się na dwa wiersze.
  const opponentList = useMemo(() => {
    const byName = new Map();
    logs.forEach((log) => {
      const raw = String(log.opponent || "").trim();
      if (!raw) return;
      const key = raw.toLowerCase();
      const seen = byName.get(key);
      if (seen) seen.rows.push(log);
      else byName.set(key, { name: raw, key, rows: [log] });
    });
    return [...byName.values()]
      .map((entry) => ({ name: entry.name, key: entry.key, ...tallyLogs(entry.rows) }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "pl"));
  }, [logs]);

  // ═══════════════════════════════════════════════════════════
  // 4. Admin — dodawanie raportu
  // ═══════════════════════════════════════════════════════════
  const handleAddLog = async (e) => {
    e.preventDefault();
    const isEdit = editingId != null;
    if (!form.opponent.trim()) {
      // Cichy return tutaj był mylący: admin klikał "dodaj" i nie dostawał
      // żadnego znaku, że formularz odrzucił zgłoszenie.
      setAdminMessage("❌ Podaj przeciwnika — to pole jest wymagane");
      return;
    }
    setAdminMessage("");

    // Parse KD fields from form (supports JSON array or pipe-separated lines)
    const parseKD = (text) => {
      if (!text || !text.trim()) return [];
      const trimmed = text.trim();
      try {
        // Try JSON first
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((p) => ({
            name: String(p.name || "").trim(),
            kills: Number(p.kills) || 0,
            deaths: Number(p.deaths) || 0,
          })).filter((p) => p.name);
        }
      } catch {
        // Fallback: pipe-separated lines (name|kills|deaths)
        return trimmed
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const [name, kills, deaths] = line.split("|").map((s) => s.trim());
            if (!name) return null;
            return {
              name,
              kills: Number(kills) || 0,
              deaths: Number(deaths) || 0,
            };
          })
          .filter(Boolean);
      }
      return [];
    };

    const newLog = {
      opponent: form.opponent.trim(),
      date: form.date,
      result: form.result,
      reason: form.reason.trim(),
      duration: form.duration.trim(),
      members: form.members.trim(),
      mvp: form.mvp.trim(),
      img: form.img.trim() || WAR_BANNER_FALLBACK,
      videoUrl: form.videoUrl.trim(),
      enemyKD: parseKD(form.enemyKD),
      memberKD: parseKD(form.memberKD),
      // Edycja zapisuje pod tym samym id — serwer robi upsert (war-store.js)
      ...(isEdit ? { id: editingId } : {}),
    };

    // CROSS-PLATFORM: link obrazka z Discorda wygasa po ~24h — przenieś go
    // na Catbox (wieczny link). Nieudany rehost nie blokuje dodania raportu.
    if (cloudReady && session?.access_token && isDiscordImageUrl(newLog.img)) {
      setAdminMessage("⏳ Przenoszę obraz z Discorda na Catbox...");
      const rh = await rehostImageUrl(newLog.img, session.access_token);
      if (rh.ok) {
        newLog.img = rh.url;
      } else {
        setAdminMessage(`⚠️ Nie udało się przenieść obrazu (${rh.error}) — zostawiam oryginalny link`);
      }
    }

    if (cloudReady) {
      try {
        const res = await fetch("/api/war-store", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            access_token: session?.access_token,
            log: newLog,
          }),
        });
        const data = await res.json();
        if (res.ok && data && data.ok) {
          refreshCloud();
          setAdminMessage(
            isEdit
              ? "✅ Raport zaktualizowany w chmurze"
              : "✅ Raport dodany do chmury"
          );
          setForm(emptyForm());
          setEditingId(null);
          setLastSavedLog(data.log || newLog);
        } else {
          setAdminMessage(`❌ ${data.error || "Błąd zapisu"}`);
        }
      } catch (err) {
        setAdminMessage("❌ Błąd sieci");
      }
    } else {
      // Tryb lokalny
      if (isEdit) {
        newLog.id = editingId;
        setLogs((prev) =>
          prev.map((l) => (String(l.id) === String(editingId) ? newLog : l))
        );
        setAdminMessage("⚠️ Brak chmury — zmiany zapisano TYLKO lokalnie i znikną po odświeżeniu strony");
      } else {
        newLog.id = Date.now();
        setLogs((prev) => [newLog, ...prev]);
        // Bez chmury ten wpis żyje tylko w tej karcie. "✅" tutaj obiecywało
        // trwałość, której nie było — raport znikął po odświeżeniu bez śladu.
        setAdminMessage("⚠️ Brak chmury — raport zapamiętano TYLKO lokalnie i zniknie po odświeżeniu strony");
      }
      setForm(emptyForm());
      setEditingId(null);
      setLastSavedLog(newLog);
    }
  };

  // Admin — edycja raportu: formularz dostaje dane raportu, a zapis idzie
  // pod tym samym id (serwer robi upsert).
  const startEditLog = (log) => {
    setForm({
      opponent: log.opponent || "",
      date: log.date || new Date().toISOString().slice(0, 10),
      result: log.result || "WIN",
      reason: log.reason || "",
      duration: log.duration || "",
      members: log.members || "",
      mvp: log.mvp || "",
      img: log.img || "",
      videoUrl: log.videoUrl || "",
      enemyKD: kdToText(log.enemyKD),
      memberKD: kdToText(log.memberKD),
    });
    setEditingId(log.id);
    setAdminTab("add");
    setAdminMessage("");
    setLastSavedLog(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setAdminMessage("");
    setForm(emptyForm());
    setLastSavedLog(null);
  };

  // ═══════════════════════════════════════════════════════════
  // 5. Admin — usuwanie raportu
  // ═══════════════════════════════════════════════════════════
  const handleRemoveLog = async (logId) => {
    if (!window.confirm("Usunąć ten raport wojenny?")) return;

    if (cloudReady) {
      try {
        const res = await fetch("/api/war-store", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            access_token: session?.access_token,
            id: logId,
          }),
        });
        const data = await res.json();
        if (res.ok && data && data.ok) {
          refreshCloud();
          // Wyrzucamy id z zaznaczenia: inaczej zostaje w selectedIds i
          // kolejne "usuń zaznaczone" próbuje usunąć raport, którego już
          // nie ma, a admin dostaje listę błędów za coś, co zrobione.
          setSelectedIds((prev) => prev.filter((id) => id !== logId));
          setAdminMessage("✅ Raport usunięty z chmury");
        } else {
          setAdminMessage(`❌ ${data?.error || "Błąd usuwania"}`);
        }
      } catch (err) {
        setAdminMessage("❌ Błąd sieci");
      }
    } else {
      setLogs((prev) => prev.filter((l) => String(l.id) !== String(logId)));
      setSelectedIds((prev) => prev.filter((id) => id !== logId));
      setAdminMessage("⚠️ Brak chmury — usunięto TYLKO lokalnie, w chmurze raport nadal istnieje");
    }
  };

  // ═══════════════════════════════════════════════════════════
  // 5b. Admin — masowe usuwanie
  // ═══════════════════════════════════════════════════════════
  // Ten sam wniosek co przy imporcie: BEZ endpointu wsadowego, każdy id
  // osobnym DELETE. Odziedziczamy auth, rate-limit, audyt i publikację na
  // Ably. Koszt to rate-limit 30/min, więc 200 raportów jedzie kilka minut —
  // dlatego UI pokazuje postęp, inaczej wyglądałoby to jak zawieszenie.
  //
  // Raport bez id nie ma czego usuwać, więc pomijamy go przy zaznaczaniu —
  // "zaznacz wszystkie" nie może obiecywać czegoś, czego nie dowieziemy.
  const selectableIds = logs
    .map((l) => l.id)
    .filter((id) => id !== undefined && id !== null);

  const toggleSelect = (logId) => {
    setSelectedIds((prev) =>
      prev.includes(logId) ? prev.filter((id) => id !== logId) : [...prev, logId]
    );
    setBulkSummary(null);
  };

  const toggleSelectAll = () => {
    setSelectedIds((prev) => (prev.length > 0 ? [] : selectableIds));
    setBulkSummary(null);
  };

  const handleBulkRemove = async () => {
    if (bulkDeleting || selectedIds.length === 0) return;
    const total = selectedIds.length;
    if (
      !window.confirm(
        `Usunąć ${total} ${pluralRaport(total)}? Tej operacji nie da się cofnąć.`
      )
    ) {
      return;
    }

    setBulkDeleting(true);
    setBulkProgress({ done: 0, total });
    setAdminMessage("");
    setBulkSummary(null);

    const failed = [];
    let removed = 0;

    for (let i = 0; i < total; i += 1) {
      const logId = selectedIds[i];

      // Brak chmury — ten sam kontrakt co reszta panelu: usuwamy tylko z tej
      // karty i mówimy to wprost, zamiast udawać zapis w chmurze.
      if (!cloudReady) {
        setLogs((prev) => prev.filter((l) => String(l.id) !== String(logId)));
        removed += 1;
        setBulkProgress({ done: i + 1, total });
        continue;
      }

      let outcome = null; // null = jeszcze rozstrzygnięte
      for (let attempt = 0; attempt < 5 && outcome === null; attempt += 1) {
        try {
          const res = await fetch("/api/war-store", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ access_token: session?.access_token, id: logId }),
          });
          if (res.status === 429) {
            const wait = Math.min(Number(res.headers.get("Retry-After")) || 5, 30);
            setAdminMessage(`⏳ Limit żądań — wznawiam za ${wait} s…`);
            await new Promise((r) => setTimeout(r, wait * 1000));
            continue;
          }
          const data = await res.json().catch(() => null);
          outcome =
            res.ok && data && data.ok
              ? "ok"
              : (data && data.error) || `HTTP ${res.status}`;
        } catch (err) {
          if (attempt === 4) outcome = "Błąd sieci";
          else await new Promise((r) => setTimeout(r, 1000));
        }
      }
      if (outcome === "ok") removed += 1;
      else failed.push({ id: logId, error: outcome || "Nieznany błąd" });

      setBulkProgress({ done: i + 1, total });
    }

    setBulkDeleting(false);
    setSelectedIds([]);
    setBulkSummary({ removed, failed });
    if (cloudReady) {
      refreshCloud();
      setAdminMessage(
        failed.length === 0
          ? `✅ Usunięto ${removed} ${pluralRaport(removed)}`
          : `⚠️ Usunięto ${removed}, pozostawiono ${failed.length}`
      );
    } else {
      setAdminMessage(
        `⚠️ Usunięto ${removed} ${pluralRaport(removed)} TYLKO lokalnie — w chmurze nadal istnieją`
      );
    }
  };

  // ═══════════════════════════════════════════════════════════
  // 6. Admin — import raportów z JSON
  // ═══════════════════════════════════════════════════════════
  // Świadomie BEZ endpointu wsadowego po stronie serwera: każdy wpis idzie
  // osobnym POSTEM na istniejący /api/war-store. Zyskujemy darmowo autoryzację,
  // rate-limit, audyt, publikację na Ably i atomowy zapis (onlyIfNew) — czyli
  // nowa dziura w autoryzacji nie musiałby powstawać. Koszt: jedno żądanie na
  // raport, więc rate-limit (30/min) trzeba przeczekać, a nie podnieść sufitu.
  const runImportParse = (text) => {
    setImportText(text);
    setImportSummary(null);
    setImportReport(parseWarLogsImport(text));
  };

  const handleImportFile = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = ""; // pozwala wybrać ten sam plik drugi raz
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => runImportParse(String(reader.result || ""));
    reader.onerror = () =>
      setImportReport({
        ok: false,
        logs: [],
        rejected: [],
        error: "Nie udało się odczytać pliku.",
      });
    reader.readAsText(file);
  };

  const handleImportJson = async () => {
    if (!importReport || !importReport.ok || importing) return;
    const total = importReport.logs.length;
    setImporting(true);
    setImportProgress({ done: 0, total });
    setAdminMessage("");

    const failed = [];
    let added = 0;

    for (let i = 0; i < total; i += 1) {
      const log = importReport.logs[i];

      // Brak chmury — ten sam kontrakt co handleAddLog: informujemy wprost,
      // że zapis żyje tylko w tej karcie.
      if (!cloudReady) {
        setLogs((prev) => [{ ...log, id: Date.now() + i }, ...prev]);
        added += 1;
        setImportProgress({ done: i + 1, total });
        continue;
      }

      let outcome = null; // null = jeszcze rozstrzygnięte
      for (let attempt = 0; attempt < 5 && outcome === null; attempt += 1) {
        try {
          const res = await fetch("/api/war-store", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ access_token: session?.access_token, log }),
          });
          if (res.status === 429) {
            // Czekamy na Retry-After zamiast zrzucać wpisy — import ma się
            // dokończyć, nawet przy stu raportach naraz.
            const wait = Math.min(Number(res.headers.get("Retry-After")) || 5, 30);
            setAdminMessage(`⏳ Limit żądań — wznawiam za ${wait} s…`);
            await new Promise((r) => setTimeout(r, wait * 1000));
            continue;
          }
          const data = await res.json().catch(() => null);
          outcome =
            res.ok && data && data.ok
              ? "ok"
              : (data && data.error) || `HTTP ${res.status}`;
        } catch (err) {
          if (attempt === 4) outcome = "Błąd sieci";
          else await new Promise((r) => setTimeout(r, 1000));
        }
      }
      if (outcome === "ok") added += 1;
      else failed.push({ opponent: log.opponent, error: outcome || "Nieznany błąd" });

      setImportProgress({ done: i + 1, total });
    }

    setImporting(false);
    setImportSummary({ added, failed });
    if (cloudReady) {
      refreshCloud();
      setAdminMessage(
        failed.length === 0
          ? `✅ Zaimportowano ${added} ${pluralRaport(added)}`
          : `⚠️ Zaimportowano ${added}, odrzucono ${failed.length}`
      );
    } else {
      setAdminMessage(
        "⚠️ Brak chmury — zaimportowano TYLKO lokalnie, zniknie po odświeżeniu strony"
      );
    }
  };

  // Upload zrzutu ekranu (plik albo wklejenie ze schowka) do Catbox przez
  // /api/upload-evidence — ten sam endpoint co dowody w KOS.
  const uploadImageFile = async (file) => {
    if (!file) return;
    setImageUploading(true);
    setImageUploadError("");
    try {
      const reader = new FileReader();
      const base64 = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const res = await fetch("/api/upload-evidence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          access_token: session?.access_token,
          filename: file.name || "warlog.png",
          file_base64: base64,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok || !data.url) {
        throw new Error((data && data.error) || "UPLOAD_FAILED");
      }
      setForm((f) => ({ ...f, img: data.url }));
    } catch (err) {
      setImageUploadError(err.message || "UPLOAD_FAILED");
    } finally {
      setImageUploading(false);
    }
  };

  const handleImageUpload = (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) uploadImageFile(file);
    e.target.value = ""; // pozwala wybrać ten sam plik drugi raz
  };

  // „Kopiuj obraz” na Discordzie wkłada do schowka same piksele — Ctrl+V
  // w polu URL OBRAZKA wrzuca je na Catbox i wpisuje link.
  const handleImagePaste = (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === "file" && it.type && it.type.startsWith("image/")) {
        e.preventDefault();
        uploadImageFile(it.getAsFile());
        break;
      }
    }
  };

  return (
    <div className="warlogs-page">
      <Navbar />
      <div className="warlogs-bg"></div>

      <motion.div
        className="warlogs-container"
        variants={{
          hidden: { opacity: 0 },
          visible: {
            opacity: 1,
            transition: { staggerChildren: 0.1 },
          },
        }}
        initial="hidden"
        whileInView="visible"
        viewport={{ once: true, amount: 0.05 }}
      >
        <header className="warlogs-header">
          <h1
            className="glitch-text"
            data-text={t("warLogs.title", "WAR LOGS")}
          >
            <DecodedText
              text={t("warLogs.title", "WAR LOGS")}
              delay={0.2}
            />
          </h1>
          <div className="header-decoration">
            <span className="deco-line"></span>
            <span className="deco-tech">:: ARCHIVE ACCESS ::</span>
            <span className="deco-line"></span>
          </div>
          {/* Cloud status + Live indicator */}
          <div style={{ display: "flex", gap: "12px", justifyContent: "center", marginTop: "12px" }}>
            {cloudReady === true && (
              <span style={{
                fontFamily: "'Share Tech Mono', monospace",
                fontSize: "0.65rem",
                letterSpacing: "1px",
                color: "#4ade80",
                border: "1px solid rgba(74,222,128,0.3)",
                padding: "3px 10px",
              }}>
                <Cloud size={10} style={{ marginRight: "4px", verticalAlign: "middle" }} />
                CLOUD SYNC: ACTIVE
              </span>
            )}
            {/* Pierwszy fetch jeszcze się nie ended — bez tej plakietki strona
                przez chwilę twierdzi, że jest pusta ("COMING SOON"). */}
            {cloudReady === null && (
              <span style={{
                fontFamily: "'Share Tech Mono', monospace",
                fontSize: "0.65rem",
                letterSpacing: "1px",
                color: "#9ca3af",
                border: "1px solid rgba(156,163,175,0.3)",
                padding: "3px 10px",
              }}>
                <Cloud size={10} style={{ marginRight: "4px", verticalAlign: "middle" }} />
                ŁADOWANIE…
              </span>
            )}
            {/* Nieudany GET to nie to samo co tryb lokalny: w LOCAL MODE dane
                są z seeda i da się pracować, a przy błędzie każdy zapis
                admina trafi tylko do stanu tej karty. Rozróżnia je `error`. */}
            {cloudReady === false && (
              <span style={{
                fontFamily: "'Share Tech Mono', monospace",
                fontSize: "0.65rem",
                letterSpacing: "1px",
                color: cloudError ? "#f87171" : "#f59e0b",
                border: `1px solid ${cloudError ? "rgba(248,113,113,0.3)" : "rgba(245,158,11,0.3)"}`,
                padding: "3px 10px",
              }}>
                <CloudOff size={10} style={{ marginRight: "4px", verticalAlign: "middle" }} />
                {cloudError ? "CLOUD ERROR" : "LOCAL MODE"}
              </span>
            )}
          </div>
        </header>

        {logs.length > 0 && (
          <div className="warlogs-stats">
            <div className="warlogs-stat warlogs-stat-total">
              <span className="warlogs-stat-value">{stats.total}</span>
              <span className="warlogs-stat-label">WOJEN</span>
            </div>
            <div className="warlogs-stat warlogs-stat-wins">
              <span className="warlogs-stat-value">{stats.wins}</span>
              <span className="warlogs-stat-label">WYGRANE</span>
            </div>
            <div className="warlogs-stat warlogs-stat-losses">
              <span className="warlogs-stat-value">{stats.losses}</span>
              <span className="warlogs-stat-label">PRZEGRANE</span>
            </div>
            <div className="warlogs-stat warlogs-stat-draws">
              <span className="warlogs-stat-value">{stats.draws}</span>
              <span className="warlogs-stat-label">REMISY</span>
            </div>
            <div className="warlogs-stat warlogs-stat-rate">
              <span className="warlogs-stat-value">{stats.winRate}%</span>
              <span className="warlogs-stat-label">SKUTECZNOŚĆ</span>
            </div>
            <div className="warlogs-stat warlogs-stat-streak">
              <span className="warlogs-stat-value">
                {streak ? `${streak.count}${streak.kind}` : "—"}
              </span>
              <span className="warlogs-stat-label">SERIA</span>
            </div>
          </div>
        )}

        {opponentFilter && opponentStats && (
          <div className="warlogs-opponent-bar">
            <span className="warlogs-opponent-text">
              BILANS Z: <strong>{opponentFilter}</strong> — {opponentStats.total}{" "}
              wojen: {opponentStats.wins} W · {opponentStats.losses} P ·{" "}
              {opponentStats.draws} R ({opponentStats.winRate}%)
            </span>
            <button
              className="warlogs-opponent-clear"
              onClick={() => setOpponentFilter(null)}
            >
              WYCZYŚĆ
            </button>
          </div>
        )}

        {ranking.length > 0 && (
          <div className="warlogs-ranking">
            <button
              className="warlogs-ranking-toggle"
              onClick={() => setShowRanking((v) => !v)}
            >
              {showRanking ? "UKRYJ RANKING GRACZY" : "RANKING GRACZY (KD)"}
            </button>
            {showRanking && (
              <div className="warlogs-ranking-table">
                <div className="warlogs-ranking-row warlogs-ranking-head">
                  <span>#</span>
                  <span>GRACZ</span>
                  <span>WOJNY</span>
                  <span>KILLE</span>
                  <span>ŚMIERCI</span>
                  <span>K/D</span>
                </div>
                {ranking.map((p, i) => (
                  <div className="warlogs-ranking-row" key={p.name.toLowerCase()}>
                    <span>{i + 1}</span>
                    <span className="warlogs-ranking-name">{p.name}</span>
                    <span>{p.wars}</span>
                    <span>{p.kills}</span>
                    <span>{p.deaths}</span>
                    <span>{p.kd.toFixed(2)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {opponentList.length > 0 && (
          <div className="warlogs-ranking warlogs-opponents">
            <button
              className="warlogs-ranking-toggle"
              onClick={() => setShowOpponents((v) => !v)}
            >
              {showOpponents
                ? "UKRYJ LISTĘ PRZECIWNIKÓW"
                : `LISTA PRZECIWNIKÓW (${opponentList.length})`}
            </button>
            {showOpponents && (
              <div className="warlogs-ranking-table warlogs-opponents-table">
                <div className="warlogs-ranking-row warlogs-ranking-head warlogs-opponents-head">
                  <span>#</span>
                  <span>PRZECIWNIK</span>
                  <span>WOJNY</span>
                  <span>W</span>
                  <span>P</span>
                  <span>R</span>
                  <span>%</span>
                </div>
                {opponentList.map((o, i) => {
                  const active = sameOpponent(o.name, opponentFilter);
                  return (
                    <button
                      type="button"
                      key={o.key}
                      className={`warlogs-ranking-row warlogs-opponents-row${active ? " is-active" : ""}`}
                      onClick={() => setOpponentFilter(active ? null : o.name)}
                      title="Pokaż bilans i raporty z tym przeciwnikiem"
                    >
                      <span>{i + 1}</span>
                      <span className="warlogs-ranking-name">{o.name}</span>
                      <span>{o.total}</span>
                      <span className="warlogs-cell-w">{o.wins}</span>
                      <span className="warlogs-cell-l">{o.losses}</span>
                      <span>{o.draws}</span>
                      <span>{o.winRate}%</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ═══ Admin Panel (wydzielony moduł) ═══ */}
        {isAdmin && (
          <WarLogsManagePanel
            cloudReady={cloudReady}
            showAdminPanel={showAdminPanel}
            setShowAdminPanel={setShowAdminPanel}
            adminTab={adminTab}
            setAdminTab={setAdminTab}
            form={form}
            setForm={setForm}
            adminMessage={adminMessage}
            logs={logs}
            resultOptions={RESULT_FILTERS}
            editingId={editingId}
            onEdit={startEditLog}
            onCancelEdit={cancelEdit}
            lastSavedLog={lastSavedLog}
            onImageUpload={handleImageUpload}
            onImagePaste={handleImagePaste}
            imageUploading={imageUploading}
            imageUploadError={imageUploadError}
            handleAddLog={handleAddLog}
            handleRemoveLog={handleRemoveLog}
            importText={importText}
            onImportTextChange={runImportParse}
            onImportFile={handleImportFile}
            importReport={importReport}
            onImport={handleImportJson}
            importing={importing}
            importProgress={importProgress}
            importSummary={importSummary}
            selectedIds={selectedIds}
            selectableCount={selectableIds.length}
            onToggleSelect={toggleSelect}
            onToggleSelectAll={toggleSelectAll}
            onBulkRemove={handleBulkRemove}
            bulkDeleting={bulkDeleting}
            bulkProgress={bulkProgress}
            bulkSummary={bulkSummary}
          />
        )}

        {/* Toolbar */}
        <div className="warlogs-toolbar">
          <div className="warlogs-search">
            <Search size={15} className="warlogs-search-icon" />
            <input
              id="warlogs-search"
              name="search"
              type="text"
              placeholder={t(
                "warLogs.searchPlaceholder",
                "SZUKAJ... (przeciwnik, powód, członkowie)"
              )}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div className="warlogs-result-filters">
            {RESULT_FILTERS.map((r) => (
              <button
                key={r}
                className={`warlogs-filter-btn ${resultFilter === r ? "active" : ""}`}
                onClick={() => setResultFilter(r)}
              >
                {r === "ALL"
                  ? t("warLogs.tabs.all", "WSZYSTKIE")
                  : t(`warLogs.results.${r}`, r)}
              </button>
            ))}
          </div>
          <div className="warlogs-view-toggle">
            <button
              className={`warlogs-view-btn ${viewMode === "cards" ? "active" : ""}`}
              data-view="cards"
              onClick={() => setViewMode("cards")}
            >
              KARTY
            </button>
            <button
              className={`warlogs-view-btn ${viewMode === "table" ? "active" : ""}`}
              data-view="table"
              onClick={() => setViewMode("table")}
            >
              TABELA
            </button>
          </div>
        </div>

        {sortedLogs.length > 0 ? (
          viewMode === "table" ? (
            <div className="warlogs-table-wrap">
              <table className="warlogs-table">
                <thead>
                  <tr>
                    {[
                      ["opponent", "PRZECIWNIK"],
                      ["date", "DATA"],
                      ["result", "WYNIK"],
                      ["duration", "CZAS"],
                      ["mvp", "MVP"],
                    ].map(([key, label]) => (
                      <th key={key}>
                        <button
                          className="warlogs-sort-btn"
                          data-sort={key}
                          onClick={() => toggleSort(key)}
                        >
                          {label}
                          {sortArrow(key)}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sortedLogs.map((log, index) => (
                    <tr
                      key={log.id || index}
                      className="warlogs-table-row"
                      onClick={() => setSelectedLog(log)}
                    >
                      <td>{log.opponent}</td>
                      <td>{log.date}</td>
                      <td
                        className={`warlogs-table-result ${
                          isWinResult(log.result)
                            ? "win"
                            : log.result === "LOSS"
                            ? "loss"
                            : log.result === "DRAW"
                            ? "draw"
                            : ""
                        }`}
                      >
                        {t(`warLogs.results.${log.result}`, log.result || "")}
                      </td>
                      <td>{log.duration}</td>
                      <td>{log.mvp}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="warlogs-grid">
              {sortedLogs.map((log, index) => (
                <WarLogCard
                  key={log.id || index}
                  log={log}
                  onClick={() => setSelectedLog(log)}
                  onOpponentClick={(name) =>
                    setOpponentFilter((prev) =>
                      sameOpponent(prev || "", name) ? null : name
                    )
                  }
                  delay={index * 0.1}
                />
              ))}
            </div>
          )
        ) : cloudReady !== null ? (
          <motion.div
            className="warlogs-empty-state"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.8 }}
          >
            <div className="empty-icon-container">
              <div className="radar-sweep"></div>
              <div className="empty-icon">
                <ShieldQuestion size={34} />
              </div>
            </div>
            <h2 className="empty-title">
              {logs.length > 0
                ? t("warLogs.noResults", "BRAK WYNIKÓW")
                : t("common.comingSoon", "COMING SOON")}
            </h2>
            <p className="empty-subtitle">
              {logs.length > 0
                ? ":: NO REPORTS MATCH THE FILTERS ::"
                : ":: NO ACTIVE CONFLICTS DETECTED ::"}
            </p>
          </motion.div>
        ) : null}
      </motion.div>

      <AnimatePresence>
        {selectedLog && (
          <WarLogModal
            log={selectedLog}
            onClose={() => setSelectedLog(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
};

export default WarLogs;
