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
 *   handleAddLog, handleRemoveLog,
 *   importText/onImportTextChange/onImportFile,
 *   importReport/onImport/importing/importProgress/importSummary,
 *   selectedIds/selectableCount/onToggleSelect/onToggleSelectAll,
 *   onBulkRemove/bulkDeleting/bulkProgress/bulkSummary
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { Shield, Plus, Trash2 } from 'lucide-react';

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
  handleAddLog,
  handleRemoveLog,
  importText,
  onImportTextChange,
  onImportFile,
  importReport,
  onImport,
  importing,
  importProgress,
  importSummary,
  selectedIds,
  selectableCount,
  onToggleSelect,
  onToggleSelectAll,
  onBulkRemove,
  bulkDeleting,
  bulkProgress,
  bulkSummary,
}) => {
  const { t } = useTranslation();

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
                    placeholder="https://..."
                  />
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
                DODAJ RAPORT
              </button>

              {adminMessage && (
                <div className="warlogs-admin-message">{adminMessage}</div>
              )}
            </form>
          )}

          {/* List tab */}
          {adminTab === "list" && (
            <div className="warlogs-admin-list">
              {logs.length === 0 ? (
                <div className="warlogs-admin-empty">Brak raportów</div>
              ) : (
                <>
                  <div className="warlogs-bulk-bar">
                    <label className="warlogs-bulk-all">
                      <input
                        type="checkbox"
                        checked={selectedIds.length > 0}
                        onChange={onToggleSelectAll}
                        disabled={bulkDeleting || selectableCount === 0}
                      />
                      <span>
                        {selectedIds.length > 0
                          ? `Zaznaczono ${selectedIds.length}`
                          : "Zaznacz wszystkie"}
                      </span>
                    </label>
                    <button
                      className="warlogs-bulk-remove-btn"
                      onClick={onBulkRemove}
                      disabled={bulkDeleting || selectedIds.length === 0}
                    >
                      <Trash2 size={12} />
                      {bulkDeleting
                        ? `USUWANIE ${bulkProgress.done}/${bulkProgress.total}…`
                        : `USUŃ ZAZNACZONE (${selectedIds.length})`}
                    </button>
                  </div>

                  {logs.map((log) => (
                    <div
                      key={log.id || log.opponent}
                      className={`warlogs-admin-item${
                        selectedIds.includes(log.id) ? " selected" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="warlogs-bulk-check"
                        checked={selectedIds.includes(log.id)}
                        onChange={() => onToggleSelect(log.id)}
                        disabled={bulkDeleting || log.id == null}
                        aria-label={`Zaznacz raport vs ${log.opponent}`}
                      />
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
                  ))}

                  {bulkSummary && (
                    <div className="warlogs-admin-message">
                      Usunięto: <strong>{bulkSummary.removed}</strong>
                      {bulkSummary.failed.length > 0 && (
                        <> · błędów: <strong>{bulkSummary.failed.length}</strong></>
                      )}
                    </div>
                  )}

                  {bulkSummary && bulkSummary.failed.length > 0 && (
                    <ul className="warlogs-import-rejected">
                      {bulkSummary.failed.map((f, i) => (
                        <li key={i}>
                          {f.id} — {f.error}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}
        </motion.div>
      )}
    </div>
  );
};

export default WarLogsManagePanel;