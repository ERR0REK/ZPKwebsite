/**
 * src/Components/WarLogs/WarLogsManagePanel.jsx
 *
 * Panel zarządzania raportami wojennymi (dla adminów).
 * Wydzielony z WarLogs.jsx — wzorzec jak KOSManagePanel:
 * strona trzyma stan i handlery (fetch, cloud/local, refresh),
 * panel jest presentational (propsy = interfejs, test surface).
 *
 * Propsy:
 *   cloudReady, showAdminPanel/setShowAdminPanel, adminTab/setAdminTab,
 *   form/setForm, adminMessage, logs, resultOptions,
 *   editingId/onEdit/onCancelEdit, lastSavedLog,
 *   onImageUpload/onImagePaste/imageUploading/imageUploadError,
 *   handleAddLog, handleRemoveLog
 */

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { Shield, Plus, Trash2, Pencil } from 'lucide-react';

const WarLogsManagePanel = ({
  cloudReady,
  showAdminPanel,
  setShowAdminPanel,
  adminTab,
  setAdminTab,
  form,
  setForm,
  adminMessage,
  logs,
  resultOptions,
  editingId,
  onEdit,
  onCancelEdit,
  lastSavedLog,
  onImageUpload,
  onImagePaste,
  imageUploading,
  imageUploadError,
  handleAddLog,
  handleRemoveLog,
}) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  // Ten sam kształt co lokalny plik src/data/warLogs.json — da się wkleić
  // lokalnie bez zmian.
  const savedJson = lastSavedLog
    ? JSON.stringify({ logs: [lastSavedLog] }, null, 2)
    : '';

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(savedJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      /* clipboard zablokowany — tekst zostaje widoczny do zaznaczenia */
    }
  };

  return (
    <div className="warlogs-admin-section">
      <button
        className="warlogs-admin-toggle"
        onClick={() => setShowAdminPanel(!showAdminPanel)}
      >
        <Shield size={14} />
        <span>
          {showAdminPanel
            ? t("kos.manage.close", "ZAMKNIJ")
            : cloudReady
            ? "ZARZĄDZAJ CHMURĄ"
            : "ZARZĄDZAJ LOKALNIE"}
        </span>
      </button>

      {showAdminPanel && (
        <motion.div
          className="warlogs-admin-panel"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
        >
          {/* Tabs */}
          <div className="warlogs-admin-tabs">
            <button
              className={`warlogs-admin-tab ${adminTab === "add" ? "active" : ""}`}
              onClick={() => setAdminTab("add")}
            >
              <Plus size={12} /> DODAJ RAPORT
            </button>
            <button
              className={`warlogs-admin-tab ${adminTab === "list" ? "active" : ""}`}
              onClick={() => setAdminTab("list")}
            >
              <Trash2 size={12} /> LISTA ({logs.length})
            </button>
          </div>

          {/* Add tab */}
          {adminTab === "add" && (
            <form className="warlogs-admin-form" onSubmit={handleAddLog}>
              <div className="warlogs-form-row">
                <div className="warlogs-form-group">
                  <label htmlFor="warlog-opponent">PRZECIWNIK *</label>
                  <input
                    id="warlog-opponent"
                    name="opponent"
                    type="text"
                    value={form.opponent}
                    onChange={(e) =>
                      setForm({ ...form, opponent: e.target.value })
                    }
                    placeholder="np. ESF (Elite Strike Forces)"
                    required
                  />
                </div>
                <div className="warlogs-form-group">
                  <label htmlFor="warlog-date">DATA</label>
                  <input
                    id="warlog-date"
                    name="date"
                    type="date"
                    value={form.date}
                    onChange={(e) =>
                      setForm({ ...form, date: e.target.value })
                    }
                  />
                </div>
                <div className="warlogs-form-group">
                  <label htmlFor="warlog-result">WYNIK</label>
                  <select
                    id="warlog-result"
                    name="result"
                    value={form.result}
                    onChange={(e) =>
                      setForm({ ...form, result: e.target.value })
                    }
                  >
                    {resultOptions.filter((r) => r !== "ALL").map((r) => (
                      <option key={r} value={r}>
                        {t(`warLogs.results.${r}`, r)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="warlogs-form-row">
                <div className="warlogs-form-group">
                  <label htmlFor="warlog-duration">CZAS TRWANIA</label>
                  <input
                    id="warlog-duration"
                    name="duration"
                    type="text"
                    value={form.duration}
                    onChange={(e) =>
                      setForm({ ...form, duration: e.target.value })
                    }
                    placeholder="np. 4 godziny 30 minut"
                  />
                </div>
                <div className="warlogs-form-group">
                  <label htmlFor="warlog-reason">POWÓD</label>
                  <input
                    id="warlog-reason"
                    name="reason"
                    type="text"
                    value={form.reason}
                    onChange={(e) =>
                      setForm({ ...form, reason: e.target.value })
                    }
                    placeholder="np. raid bez powodu"
                  />
                </div>
              </div>

              <div className="warlogs-form-row">
                <div className="warlogs-form-group flex-2">
                  <label htmlFor="warlog-members">CZŁONKOWIE (przez przecinek)</label>
                  <input
                    id="warlog-members"
                    name="members"
                    type="text"
                    value={form.members}
                    onChange={(e) =>
                      setForm({ ...form, members: e.target.value })
                    }
                    placeholder="@user1, @user2, @user3"
                  />
                </div>
                <div className="warlogs-form-group">
                  <label htmlFor="warlog-mvp">MVP</label>
                  <input
                    id="warlog-mvp"
                    name="mvp"
                    type="text"
                    value={form.mvp}
                    onChange={(e) =>
                      setForm({ ...form, mvp: e.target.value })
                    }
                    placeholder="@best_player"
                  />
                </div>
              </div>

              <div className="warlogs-form-row">
                <div className="warlogs-form-group flex-2">
                  <label htmlFor="warlog-img">URL OBRAZKA (opcjonalnie)</label>
                  <input
                    id="warlog-img"
                    name="img"
                    type="text"
                    value={form.img}
                    onChange={(e) =>
                      setForm({ ...form, img: e.target.value })
                    }
                    onPaste={onImagePaste}
                    placeholder="https://..."
                  />
                  <div className="warlogs-img-upload">
                    <label className="warlogs-upload-btn">
                      {imageUploading ? "WYSYŁANIE..." : "WGRYJ ZDJĘCIE"}
                      <input
                        id="warlog-img-upload"
                        name="imgFile"
                        type="file"
                        accept="image/*"
                        onChange={onImageUpload}
                        disabled={imageUploading}
                      />
                    </label>
                    <span className="warlogs-upload-hint">
                      albo wklej zrzut ekranu (Ctrl+V) w polu powyżej
                    </span>
                    {imageUploadError && (
                      <span className="warlogs-upload-error">
                        Nie udało się wysłać zdjęcia ({imageUploadError})
                      </span>
                    )}
                  </div>
                </div>
                <div className="warlogs-form-group flex-2">
                  <label htmlFor="warlog-video">LINK DO NAGRANIA (YouTube / Medal.tv / Discord)</label>
                  <input
                    id="warlog-video"
                    name="videoUrl"
                    type="text"
                    value={form.videoUrl}
                    onChange={(e) =>
                      setForm({ ...form, videoUrl: e.target.value })
                    }
                    placeholder="https://www.youtube.com/watch?v=..."
                  />
                </div>
              </div>

              {/* KD Statistics */}
              <div className="warlogs-form-row">
                <div className="warlogs-form-group flex-2">
                  <label htmlFor="warlog-enemyKD">KD WROGÓW (JSON lub po jednym w linii: nick|kills|deaths)</label>
                  <textarea
                    id="warlog-enemyKD"
                    name="enemyKD"
                    value={form.enemyKD || ""}
                    onChange={(e) =>
                      setForm({ ...form, enemyKD: e.target.value })
                    }
                    placeholder='np. [{"name":"Player1","kills":10,"deaths":5}]&#10;lub:&#10;Player1|10|5&#10;Player2|8|3'
                    rows={3}
                    style={{ fontFamily: "monospace", fontSize: "0.8rem" }}
                  />
                </div>
                <div className="warlogs-form-group flex-2">
                  <label htmlFor="warlog-memberKD">KD CZŁONKÓW (JSON lub po jednym w linii: nick|kills|deaths)</label>
                  <textarea
                    id="warlog-memberKD"
                    name="memberKD"
                    value={form.memberKD || ""}
                    onChange={(e) =>
                      setForm({ ...form, memberKD: e.target.value })
                    }
                    placeholder='np. [{"name":"Player1","kills":15,"deaths":3}]&#10;lub:&#10;Player1|15|3&#10;Player2|12|4'
                    rows={3}
                    style={{ fontFamily: "monospace", fontSize: "0.8rem" }}
                  />
                </div>
              </div>

              <button type="submit" className="warlogs-admin-submit">
                <Plus size={14} />
                {editingId != null ? "ZAPISZ ZMIANY" : "DODAJ RAPORT"}
              </button>
              {editingId != null && (
                <button
                  type="button"
                  className="warlogs-admin-cancel"
                  onClick={onCancelEdit}
                >
                  ANULUJ EDYCJĘ
                </button>
              )}
            </form>
          )}

          {/* List tab */}
          {adminTab === "list" && (
            <div className="warlogs-admin-list">
              {logs.length === 0 ? (
                <div className="warlogs-admin-empty">Brak raportów</div>
              ) : (
                logs.map((log) => (
                  <div key={log.id || log.opponent} className="warlogs-admin-item">
                    <div className="warlogs-admin-item-info">
                      <span className="warlogs-admin-item-name">
                        {log.opponent}
                      </span>
                      <span className="warlogs-admin-item-date">
                        {log.date} • {log.result || "N/A"}
                      </span>
                    </div>
                    <div className="warlogs-admin-item-actions">
                      <button
                        className="warlogs-admin-edit-btn"
                        onClick={() => onEdit(log)}
                        aria-label="Edytuj raport"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        className="warlogs-admin-remove-btn"
                        onClick={() => handleRemoveLog(log.id)}
                        aria-label="Usuń raport"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Komunikat jest poza zakładkami: usunięcie dzieje się na
              "LIŚCIE", a wcześniej komunikat żył tylko w formularzu
              "DODAJ RAPORT", więc admin nie widział potwierdzenia. */}
          {adminMessage && (
            <div className="warlogs-admin-message">{adminMessage}</div>
          )}

          {lastSavedLog && (
            <div className="warlogs-admin-json">
              <div className="warlogs-admin-json-head">
                <span>
                  JSON RAPORTU — wklej lokalnie do src/data/warLogs.json
                </span>
                <button
                  type="button"
                  className="warlogs-admin-copy"
                  onClick={handleCopyJson}
                >
                  {copied ? 'SKOPIOWANO' : 'KOPIUJ'}
                </button>
              </div>
              <pre className="warlogs-admin-json-code">{savedJson}</pre>
            </div>
          )}
        </motion.div>
      )}
    </div>
  );
};

export default WarLogsManagePanel;