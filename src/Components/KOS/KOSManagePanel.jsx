/**
 * src/Components/KOS/KOSManagePanel.jsx
 *
 * Panel zarządzania celami KOS (dla adminów).
 * Wydzielony z KOS.jsx (~250 linii JSX) jako deep module
 * z własnym interfacsem (propsy) i test surface.
 *
 * Odpowiada za:
 * - Formularz dodawania celów (osoby / klany)
 * - Tab personal/faction
 * - Upload zdjęć dowodów
 * - Listę zapisanych celów z przyciskiem usuwania
 * - Wskaźnik trybu (cloud / local)
 */

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import {
    Database,
    ShieldAlert,
    Wifi,
    Plus,
    Trash2,
    Pencil,
    RotateCcw,
    Upload,
    Loader2,
} from 'lucide-react';

const REASON_KEYS = [
    'reasonExploit',
    'reasonSpy',
    'reasonScam',
    'reasonRaid',
    'reasonGrief',
    'reasonImpersonation',
    'reasonHate',
];

const KOSManagePanel = ({
    cloudReady,
    isAdmin,
    manageTab,
    setManageTab,
    form,
    setForm,
    editingName = null,
    onEdit,
    onCancelEdit,
    lastSavedTarget = null,
    archivedPersonal = [],
    archivedFactions = [],
    onRestore,
    personalTargets,
    factionTargets,
    handleAddTarget,
    handleRemoveTarget,
    handleResetLocal,
    handleUpload,
    handleEvidencePaste,
    uploading,
    uploadError,
    adminMessage,
    getReasonText,
    onClose,
    activityLog = [],
    loadingActivity = false,
    fetchActivityLog,
}) => {
    const { t } = useTranslation();
    const intervalRef = useRef(null);
    const [copiedJson, setCopiedJson] = useState(false);

    // Ten sam kształt co src/data/kosTargets.json (personal / factions) —
    // da się wkleić lokalnie bez zmian.
    const savedJson = lastSavedTarget
        ? JSON.stringify(
            lastSavedTarget.type === 'personal'
                ? { personal: [lastSavedTarget.target] }
                : { factions: [lastSavedTarget.target] },
            null,
            2
        )
        : '';

    const handleCopyJson = async () => {
        try {
            await navigator.clipboard.writeText(savedJson);
            setCopiedJson(true);
            setTimeout(() => setCopiedJson(false), 1500);
        } catch (e) {
            /* schowek zablokowany — tekst zostaje widoczny do zaznaczenia */
        }
    };

    // Auto-refresh activity log when tab is active
    useEffect(() => {
        if (manageTab === 'activity') {
            // Initial fetch
            fetchActivityLog();
            // Poll every 30 seconds
            intervalRef.current = setInterval(() => {
                fetchActivityLog();
            }, 30000);
        }
        return () => {
            if (intervalRef.current) {
                clearInterval(intervalRef.current);
                intervalRef.current = null;
            }
        };
    }, [manageTab, fetchActivityLog]);

    const targets = manageTab === 'personal' ? personalTargets : factionTargets;

    // Archiwum: oba typy celu, najnowsze usunięcia na górze
    const archivedAll = [
        ...(archivedPersonal || []).map((x) => ({ ...x, _type: 'personal' })),
        ...(archivedFactions || []).map((x) => ({ ...x, _type: 'faction' })),
    ].sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0));

    return (
        <motion.div
            className="manage-modal"
            initial={{ scale: 0.9, y: 20 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.9, y: 20 }}
            onClick={(e) => e.stopPropagation()}
        >
            <div className="intel-header">
                <Database className="intel-icon" size={32} />
                <div>
                    <h2 className="intel-title">
                        {cloudReady === true ? t('kos.manage.titleCloud') : t('kos.manage.title')}
                    </h2>
                    <p className="intel-subtitle">
                        {cloudReady === true ? t('kos.manage.subtitleCloud') : t('kos.manage.subtitle')}
                    </p>
                </div>
            </div>

            {/* Wskaźnik trybu zapisu */}
            {cloudReady !== null && (
                <div className={`cloud-status ${cloudReady ? 'cloud-online' : 'cloud-offline'}`}>
                    <Wifi size={14} />
                    <span>
                        {cloudReady ? t('kos.manage.cloudOnline') : t('kos.manage.cloudOffline')}
                    </span>
                </div>
            )}

            {/* Komunikat po dodaniu/usunięciu celu (sukces chmura/lokalnie) */}
            {adminMessage && <div className="kos-admin-message">{adminMessage}</div>}

            {!isAdmin && (
                <div className="manage-admin-warning">
                    <ShieldAlert size={16} />
                    <span>{t('kos.manage.adminOnlyWarning')}</span>
                </div>
            )}

            <div className="manage-tabs">
                {['personal', 'faction', 'archive', 'activity'].map((tab) => (
                    <button
                        key={tab}
                        className={`manage-tab ${manageTab === tab ? 'active' : ''}`}
                        onClick={() => setManageTab(tab)}
                    >
                        {tab === 'archive' ? t('kos.manage.archiveTab') : t(`kos.filters.${tab}`)}
                    </button>
                ))}
            </div>

            {/* Formularz i lista celów — tylko dla zakładek personal/faction */}
            {(manageTab === 'personal' || manageTab === 'faction') && (
                <>
                    <form className="manage-form" onSubmit={handleAddTarget}>
                        <div className="manage-field">
                            <label htmlFor="kos-target-name">{t('kos.manage.nameLabel')}</label>
                            <input
                                id="kos-target-name"
                                name="targetName"
                                type="text"
                                value={form.name}
                                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                                placeholder={t('kos.manage.namePlaceholder')}
                                readOnly={editingName !== null}
                                required
                            />
                        </div>

                        <div className="manage-field">
                            <label>{t('kos.manage.reasonLabel')}</label>
                            <div className="reason-mode-tabs">
                                <button
                                    type="button"
                                    className={`reason-mode-tab ${form.reasonMode === 'preset' ? 'active' : ''}`}
                                    onClick={() => setForm((f) => ({ ...f, reasonMode: 'preset' }))}
                                >
                                    {t('kos.manage.reasonPreset')}
                                </button>
                                <button
                                    type="button"
                                    className={`reason-mode-tab ${form.reasonMode === 'custom' ? 'active' : ''}`}
                                    onClick={() => setForm((f) => ({ ...f, reasonMode: 'custom' }))}
                                >
                                    {t('kos.manage.reasonCustom')}
                                </button>
                            </div>
                            {form.reasonMode === 'preset' ? (
                                <select
                                    id="kos-target-reason"
                                    name="reasonKey"
                                    value={form.reasonKey}
                                    onChange={(e) => setForm((f) => ({ ...f, reasonKey: e.target.value }))}
                                >
                                    {REASON_KEYS.map((key) => (
                                        <option key={key} value={key}>
                                            {t(`kos.reasons.${key}`)}
                                        </option>
                                    ))}
                                </select>
                            ) : (
                                <input
                                    id="kos-target-custom-reason"
                                    name="customReason"
                                    type="text"
                                    value={form.customReason}
                                    onChange={(e) => setForm((f) => ({ ...f, customReason: e.target.value }))}
                                    placeholder={t('kos.manage.customReasonPlaceholder')}
                                />
                            )}
                        </div>

                        {manageTab === 'personal' ? (
                            <div className="manage-field">
                                <label htmlFor="kos-target-roblox">{t('kos.manage.robloxLinkLabel')}</label>
                                <input
                                    id="kos-target-roblox"
                                    name="robloxLink"
                                    type="url"
                                    value={form.robloxLink}
                                    onChange={(e) => setForm((f) => ({ ...f, robloxLink: e.target.value }))}
                                    placeholder="https://www.roblox.com/users/123456/profile"
                                />
                            </div>
                        ) : (
                            <div className="manage-field-row">
                                <div className="manage-field">
                                    <label htmlFor="kos-target-leaders">{t('kos.intel.factionLeaders')}</label>
                                    <input
                                        id="kos-target-leaders"
                                        name="leaders"
                                        type="text"
                                        value={form.leaders}
                                        onChange={(e) => setForm((f) => ({ ...f, leaders: e.target.value }))}
                                        placeholder="Lider1, Lider2"
                                    />
                                </div>
                                <div className="manage-field">
                                    <label htmlFor="kos-target-allies">{t('kos.intel.allies')}</label>
                                    <input
                                        id="kos-target-allies"
                                        name="allies"
                                        type="text"
                                        value={form.allies}
                                        onChange={(e) => setForm((f) => ({ ...f, allies: e.target.value }))}
                                        placeholder="Klan Sojuszniczy"
                                    />
                                </div>
                                <div className="manage-field">
                                    <label htmlFor="kos-target-firepower">{t('kos.intel.firepower')}</label>
                                    <input
                                        id="kos-target-firepower"
                                        name="firepower"
                                        type="text"
                                        value={form.firepower}
                                        onChange={(e) => setForm((f) => ({ ...f, firepower: e.target.value }))}
                                        placeholder="HEAVY_ARMORED"
                                    />
                                </div>
                            </div>
                        )}

                        {/* Skład klanu — osobno pod wierszem, na pełną szerokość.
                            W gridie trzech kolumn textarea dostałaby jedną wąską
                            kolumnę i pisać się w niej nie dało.
                            Osobny warunek, a nie druga gałąź trójki: w gałęzi JSX
                            mogą stać tylko sąsiednie elementy w jednym rodzicu. */}
                        {manageTab !== 'personal' && (
                            <div className="manage-field">
                                <label htmlFor="kos-target-members">{t('kos.manage.membersLabel')}</label>
                                <textarea
                                    id="kos-target-members"
                                    name="members"
                                    rows={3}
                                    value={form.membersText}
                                    onChange={(e) => setForm((f) => ({ ...f, membersText: e.target.value }))}
                                    placeholder={t('kos.manage.membersPlaceholder')}
                                />
                                <p className="paste-hint">{t('kos.manage.membersHint')}</p>
                            </div>
                        )}

                        <div className="manage-field">
                            <label htmlFor="kos-target-evidence">{t('kos.manage.evidenceLabel')}</label>
                            <textarea
                                id="kos-target-evidence"
                                name="evidence"
                                rows={4}
                                value={form.evidenceText}
                                onChange={(e) => setForm((f) => ({ ...f, evidenceText: e.target.value }))}
                                onPaste={handleEvidencePaste}
                                placeholder={t('kos.manage.evidenceHint')}
                            />
                            <p className="paste-hint">{t('kos.manage.pasteHint')}</p>
                        </div>

                        {isAdmin && (
                            <div className="upload-box">
                                <label className="upload-btn">
                                    {uploading ? (
                                        <Loader2 size={14} className="spin" />
                                    ) : (
                                        <Upload size={14} />
                                    )}
                                    <span>
                                        {uploading ? t('kos.manage.uploading') : t('kos.manage.uploadBtn')}
                                    </span>
                                    <input
                                        id="kos-target-upload"
                                        name="evidenceFile"
                                        type="file"
                                        accept="image/*"
                                        onChange={handleUpload}
                                        disabled={uploading}
                                    />
                                </label>
                                {uploadError && (
                                    <span className="upload-error">{t('kos.manage.uploadError')}</span>
                                )}
                            </div>
                        )}

                        <button
                            type="submit"
                            className="manage-add-btn"
                            disabled={form.reasonMode === 'custom' && !form.customReason.trim()}
                        >
                            {editingName !== null ? <Pencil size={14} /> : <Plus size={14} />}
                            <span>
                                {editingName !== null ? t('kos.manage.saveBtn') : t('kos.manage.addBtn')}
                            </span>
                        </button>
                        {editingName !== null && (
                            <button
                                type="button"
                                className="manage-cancel-edit"
                                onClick={onCancelEdit}
                            >
                                {t('kos.manage.cancelEdit')}
                            </button>
                        )}
                    </form>

                    <div className="manage-list">
                        <h4 className="manage-list-title">{t('kos.manage.listTitle')}</h4>
                        {targets.length === 0 ? (
                            <p className="manage-empty">{t('kos.manage.empty')}</p>
                        ) : (
                            targets.map((target) => (
                                <div key={target.name} className="manage-item">
                                    <span className="manage-item-name">{target.name}</span>
                                    <span className="manage-item-reason">{getReasonText(target)}</span>
                                    <button
                                        type="button"
                                        className="manage-edit-btn"
                                        onClick={() => onEdit && onEdit(target)}
                                        title={t('kos.manage.edit')}
                                    >
                                        <Pencil size={14} />
                                    </button>
                                    <button
                                        type="button"
                                        className="manage-remove-btn"
                                        onClick={() => handleRemoveTarget(target.name)}
                                        title={t('kos.manage.remove')}
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>
                            ))
                        )}
                    </div>

                    {lastSavedTarget && (
                        <div className="manage-json">
                            <div className="manage-json-head">
                                <span>{t('kos.manage.jsonTitle')}</span>
                                <button
                                    type="button"
                                    className="manage-json-copy"
                                    onClick={handleCopyJson}
                                >
                                    {copiedJson ? t('kos.manage.jsonCopied') : t('kos.manage.jsonCopy')}
                                </button>
                            </div>
                            <pre className="manage-json-code">{savedJson}</pre>
                        </div>
                    )}
                </>
            )}

            {/* Zakładka Archiwum — usunięte cele z możliwością przywrócenia */}
            {manageTab === 'archive' && (
                <div className="manage-list">
                    <h4 className="manage-list-title">{t('kos.manage.archiveTitle')}</h4>
                    {archivedAll.length === 0 ? (
                        <p className="manage-empty">{t('kos.manage.archiveEmpty')}</p>
                    ) : (
                        archivedAll.map((target) => (
                            <div key={`${target._type}-${target.name}`} className="manage-item">
                                <span className="manage-item-name">{target.name}</span>
                                <span className="manage-item-reason">
                                    {target._type === 'faction' ? t('kos.filters.faction') : t('kos.filters.personal')}
                                    {' • '}
                                    {getReasonText(target)}
                                </span>
                                <button
                                    type="button"
                                    className="manage-restore-btn"
                                    onClick={() => onRestore && onRestore(target, target._type)}
                                    title={t('kos.manage.restore')}
                                >
                                    <RotateCcw size={14} />
                                </button>
                            </div>
                        ))
                    )}
                </div>
            )}

            {/* Zakładka Aktywność — log operacji adminów */}
            {manageTab === 'activity' && (
                <div className="activity-log">
                    <div className="activity-log-header">
                        <h4 className="manage-list-title">{t('kos.manage.activityTitle')}</h4>
                        <button
                            type="button"
                            className="activity-refresh-btn"
                            onClick={fetchActivityLog}
                            disabled={loadingActivity}
                            title={t('kos.manage.refresh')}
                        >
                            {loadingActivity ? <Loader2 size={14} className="spin" /> : <Database size={14} />}
                        </button>
                    </div>
                    {loadingActivity ? (
                        <div className="activity-loading">
                            <Loader2 size={24} className="spin" />
                            <span>{t('kos.manage.loadingActivity')}</span>
                        </div>
                    ) : activityLog.length === 0 ? (
                        <p className="manage-empty">{t('kos.manage.activityEmpty')}</p>
                    ) : (
                        <div className="activity-list">
                            {activityLog.map((entry) => (
                                <div key={entry.id} className="activity-item">
                                    <div className="activity-main">
                                        <span className={`activity-action activity-action--${entry.action}`}>
                                            {entry.action === 'add' ? t('kos.manage.activityAdded') : t('kos.manage.activityRemoved')}
                                        </span>
                                        <span className="activity-target">{entry.targetName}</span>
                                        <span className="activity-type">
                                            {entry.targetType === 'personal' ? t('kos.filters.personal') : t('kos.filters.faction')}
                                        </span>
                                    </div>
                                    <div className="activity-meta">
                                        <span className="activity-admin">
                                            {t('kos.manage.activityBy', { admin: entry.adminUsername })}
                                        </span>
                                        <span className="activity-time">
                                            {new Date(entry.timestamp).toLocaleString('pl-PL')}
                                        </span>
                                        {entry.details?.evidenceCount && (
                                            <span className="activity-evidence">
                                                {t('kos.manage.activityEvidence', { count: entry.details.evidenceCount })}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {cloudReady !== true && (manageTab === 'personal' || manageTab === 'faction') && (
                <button type="button" className="manage-reset-btn" onClick={handleResetLocal}>
                    {t('kos.manage.resetBtn')}
                </button>
            )}

            <button className="close-intel-btn" onClick={onClose}>
                {t('kos.intel.close')}
            </button>

            <div className="intel-hud-corners">
                <div className="h-tl"></div><div className="h-tr"></div>
                <div className="h-bl"></div><div className="h-br"></div>
            </div>
        </motion.div>
    );
};

export default KOSManagePanel;


