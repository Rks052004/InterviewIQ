import React, { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { signOut } from "firebase/auth";
import { PersonCircle, HouseDoorFill, CodeSlash, GearFill, BoxArrowRight, KeyFill } from "react-bootstrap-icons";
import { auth } from "./firebase";
import { usePrefs, FONT_SIZE_MIN, FONT_SIZE_MAX } from "../utils/prefs";
import { clearLogin } from "../utils/session";
import "./TopBar.css";
import Logo from "../assets/logo.png";

// Left sidebar shown on most pages.
const NAV_ITEMS = [
  { label: "Profile", to: "/profilepage", Icon: PersonCircle },
  { label: "Home - upload resume", to: "/resumupload", Icon: HouseDoorFill },
  { label: "Coding round", to: "/coding", Icon: CodeSlash },
];

const SettingsPanel = ({ onClose, onNavigate }) => {
  const [prefs, setPrefs] = usePrefs();
  const ref = useRef(null);
  useEffect(() => {
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target) && !e.target.closest?.(".sidebar-settings-toggle")) onClose();
    };
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div ref={ref} role="dialog" aria-label="Settings" className="sidebar-panel">
      <p className="sidebar-panel-title">Settings</p>

      <p className="sidebar-panel-section">Code editor</p>
      <div className="sidebar-panel-row">
        <span>Theme</span>
        <div className="sidebar-segment" role="group" aria-label="Editor theme">
          {["dark", "light"].map((theme) => (
            <button key={theme} type="button" aria-pressed={prefs.theme === theme} onClick={() => setPrefs({ theme })} className={prefs.theme === theme ? "active" : ""}>
              {theme === "dark" ? "Dark" : "Light"}
            </button>
          ))}
        </div>
      </div>
      <div className="sidebar-panel-row">
        <span>Font size</span>
        <div className="sidebar-stepper">
          <button type="button" aria-label="Smaller font" disabled={prefs.fontSize <= FONT_SIZE_MIN} onClick={() => setPrefs((p) => ({ fontSize: p.fontSize - 1 }))}>
            −
          </button>
          <span>{prefs.fontSize}</span>
          <button type="button" aria-label="Larger font" disabled={prefs.fontSize >= FONT_SIZE_MAX} onClick={() => setPrefs((p) => ({ fontSize: p.fontSize + 1 }))}>
            +
          </button>
        </div>
      </div>

      <p className="sidebar-panel-section">Interview</p>
      <button type="button" className="sidebar-panel-link" onClick={() => onNavigate("/settingsDisplay")}>
        <KeyFill aria-hidden="true" /> AI key and interview rules
      </button>
    </div>
  );
};

const TopBar = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [showSettings, setShowSettings] = useState(false);
  const name = localStorage.getItem("name");

  const go = (to) => {
    setShowSettings(false);
    navigate(to);
  };

  // Sign out of Firebase too - otherwise the login page signs the user
  // straight back in from the saved Firebase session.
  const logout = async () => {
    try {
      await signOut(auth);
    } catch (err) {
      console.error("Sign-out failed:", err);
    }
    clearLogin(); // keeps only the editor preferences
    navigate("/");
  };

  const isActive = (to) => location.pathname.toLowerCase() === to.toLowerCase();

  return (
    <nav className="sidebar" aria-label="Main">
      <div className="sidebar-group">
        <button type="button" className="sidebar-logo" onClick={() => go("/")} aria-label="InterviewIQ home">
          <img src={Logo} alt="" />
        </button>
        {NAV_ITEMS.map(({ label, to, Icon }) => (
          <button
            key={to}
            type="button"
            className={`sidebar-btn ${isActive(to) ? "active" : ""}`}
            onClick={() => go(to)}
            aria-label={label}
            aria-current={isActive(to) ? "page" : undefined}
            data-tip={to === "/profilepage" && name ? `${label} - ${name}` : label}
          >
            <Icon aria-hidden="true" />
          </button>
        ))}
      </div>

      <div className="sidebar-group">
        <button
          type="button"
          className={`sidebar-btn sidebar-settings-toggle ${showSettings ? "active" : ""}`}
          onClick={() => setShowSettings((v) => !v)}
          aria-label="Settings"
          aria-expanded={showSettings}
          data-tip="Settings"
        >
          <GearFill aria-hidden="true" />
        </button>
        <button type="button" className="sidebar-btn" onClick={logout} aria-label="Log out" data-tip="Log out">
          <BoxArrowRight aria-hidden="true" />
        </button>
      </div>

      {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} onNavigate={go} />}
    </nav>
  );
};

export default TopBar;
