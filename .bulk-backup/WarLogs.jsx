import React, { useState, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import Navbar from "../Navbar/Navbar";
import WarLogCard from "./WarLogCard";
import WarLogModal from "./WarLogModal";
import DecodedText from "../Shared/DecodedText";
import WarLogsManagePanel from "./WarLogsManagePanel";
import useCloudStore from "../../hooks/useCloudStore";
import { isDiscordImageUrl, rehostImageUrl } from "../../utils/evidence";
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



const WarLogs = () => {
  const { t } = useTranslation();
  const { session } = useSession();
  const [selectedLog, setSelectedLog] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [resultFilter, setResultFilter] = useState("ALL");
  const [showAdminPanel, setShowAdminPanel] = useState(false);
  const [adminTab, setAdminTab] = useState("add"); // add | list
  const [form, setForm] = useState({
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
  const [adminMessage, setAdminMessage] = useState("");
  // id raportu w trakcie edycji; null = formularz dodaje nowy raport
  const [editingId, setEditingId] = useState(null);
  // Ostatnio zapisany raport — panel pokazuje z niego JSON do skopiowania.
  const [lastSavedLog, setLastSavedLog] = useState(null);
  // Przeciwnik wybrany kliknięciem w nazwę na karcie (null = wszyscy).
  const [opponentFilter, setOpponentFilter] = useState(null);
  const [showRanking, setShowRanking] = useState(false);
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
  // Masowe usuwanie: id zaznaczonych raportów, postęp i podsumowanie.
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ done: 0, total: 0 });
  const [bulkSummary, setBulkSummary] = useState(null);

  const isAdmin = session?.is_admin === true;

  // ☁️ useCloudStore — fetch z chmury, fallback na seed, realtime (Ably)
  const { data: cloudLogs, cloudReady, refresh: refreshCloud } = useCloudStore({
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
    return [...logs]
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
      .filter((log) => {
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
  }, [logs, searchTerm, resultFilter]);

  // ═══════════════════════════════════════════════════════════
  // 4. Admin — dodawanie raportu
  // ═══════════════════════════════════════════════════════════
  const handleAddLog = async (e) => {
    e.preventDefault();
    if (!form.opponent.trim()) return;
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
          setAdminMessage("✅ Raport dodany do chmury");
          setForm({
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
        } else {
          setAdminMessage(`❌ ${data.error || "Błąd zapisu"}`);
        }
      } catch (err) {
        setAdminMessage("❌ Błąd sieci");
      }
    } else {
      // Tryb lokalny
      newLog.id = Date.now();
      setLogs((prev) => [newLog, ...prev]);
      setAdminMessage("✅ Raport dodany (lokalnie)");
      setForm({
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
    }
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
            {cloudReady === false && (
              <span style={{
                fontFamily: "'Share Tech Mono', monospace",
                fontSize: "0.65rem",
                letterSpacing: "1px",
                color: "#f59e0b",
                border: "1px solid rgba(245,158,11,0.3)",
                padding: "3px 10px",
              }}>
                <CloudOff size={10} style={{ marginRight: "4px", verticalAlign: "middle" }} />
                LOCAL MODE
              </span>
            )}
          </div>
        </header>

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
        </div>

        {sortedLogs.length > 0 ? (
          <div className="warlogs-grid">
            {sortedLogs.map((log, index) => (
              <WarLogCard
                key={log.id || index}
                log={log}
                onClick={() => setSelectedLog(log)}
                delay={index * 0.1}
              />
            ))}
          </div>
        ) : (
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
        )}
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
