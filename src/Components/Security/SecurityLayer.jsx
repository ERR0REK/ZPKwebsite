// src/Components/Security/SecurityLayer.jsx

import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ShieldAlert, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { loadValidSession } from '../../utils/session';
import './Security.css';

// ID admina zwolnionego z blokady klawiszy — wyłącznie z env, BEZ fallbacku.
// Gdy zmiennej nie ma, nikt nie dostaje bypassu i blokada obowiązuje też
// admina. To świadomy kierunek: zahardcodeowany ID w publicznym bundlu
// oznaczał, że przy braku env jedno konkretne konto jest cichutko
// uprzywilejowane, a każdy może je wyczytać z JS.
// Stała na POZIOMIE MODUŁU — stabilna referencja, więc useEffect
// z pustą tablicą zależności nie traktuje jej jako missing dependency (na
// Netlify CI=true zamienia warningi eslinta w błędy builda).
const AUTHORIZED_ADMIN_ID = process.env.REACT_APP_SECURITY_ADMIN_ID;

const SecurityLayer = () => {
    const { t } = useTranslation();
    const [showAlert, setShowAlert] = useState(false);
    const [violationType, setViolationType] = useState('');
    const alertTimer = useRef(null);

    useEffect(() => {
        const checkBypass = () => {
            // Walidowany odczyt (TTL 15 min) — wygasła/niepełna sesja NIE daje bypassu.
            const session = loadValidSession();
            return session && session.user_id === AUTHORIZED_ADMIN_ID;
        };

        // Prawy przycisk myszy nie jest blokowany: blokada context menu
        // wywoływała fałszywe alarmy przy zwykłym kopiowaniu tekstu/obrazka
        // (i nie chroni przed niczym — DevTools otwiera się z klawiatury).
        const handleKeyDown = (e) => {
            if (checkBypass()) return;
            // Przytrzymany klawisz nie powtarza alarmu w kółko.
            if (e.repeat) return;
            // Block F12
            if (e.keyCode === 123) {
                e.preventDefault();
                triggerAlert('UNAUTHORIZED_HARDWARE_F12');
            }
            // Block Ctrl+Shift+I (Inspect)
            if (e.ctrlKey && e.shiftKey && e.keyCode === 73) {
                e.preventDefault();
                triggerAlert('INSPECTION_BYPASS_DETECTED');
            }
            // Block Ctrl+Shift+J (Console)
            if (e.ctrlKey && e.shiftKey && e.keyCode === 74) {
                e.preventDefault();
                triggerAlert('CONSOLE_MANIPULATION_ATTEMPT');
            }
            // Block Ctrl+U (View Source)
            if (e.ctrlKey && e.keyCode === 85) {
                e.preventDefault();
                triggerAlert('SOURCE_EXTRACTION_FAIL');
            }
        };

        const triggerAlert = (type) => {
            setViolationType(type);
            setShowAlert(true);
            // Jeden timer na raz — bez tego szybkie naciśnięcia zostawiały
            // kilka setTimeoutów i overlay gasł/wracał losowo.
            if (alertTimer.current) clearTimeout(alertTimer.current);
            alertTimer.current = setTimeout(() => setShowAlert(false), 3000);
        };

        window.addEventListener('keydown', handleKeyDown);

        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            if (alertTimer.current) clearTimeout(alertTimer.current);
        };
    }, []);

    return (
        <AnimatePresence>
            {showAlert && (
                <motion.div
                    className="security-breach-overlay"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                >
                    <motion.div
                        className="security-alert-box"
                        initial={{ scale: 0.8, opacity: 0, y: -50 }}
                        animate={{ scale: 1, opacity: 1, y: 0 }}
                        exit={{ scale: 0.8, opacity: 0, y: -50 }}
                        transition={{ duration: 0.3, type: "spring", stiffness: 400 }}
                    >
                        {/* HUD Elements */}
                        <div className="s-tl"></div><div className="s-tr"></div>
                        <div className="s-bl"></div><div className="s-br"></div>

                        <div className="alert-header">
                            <ShieldAlert className="alert-icon" size={30} />
                            <div className="alert-title-main">{t('security.violation_title')}</div>
                        </div>

                        <div className="alert-content">
                            <div className="violation-label">
                                <Terminal size={12} />
                                <span>{violationType}</span>
                            </div>
                            <p className="alert-desc">
                                {t('security.unauthorized_access')}
                                <br />
                                <strong>{t('security.ip_logging')}</strong>
                            </p>
                        </div>

                        <div className="alert-footer">
                            <div className="scanning-bar"></div>
                            <span className="status-text">{t('security.status_text')}</span>
                        </div>
                    </motion.div>

                    {/* Glitch Overlay Effect */}
                    <div className="security-glitch-bg"></div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};

export default SecurityLayer;
