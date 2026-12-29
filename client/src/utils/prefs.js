import { useEffect, useState } from "react";

// Code editor preferences (theme, font size, minimap, word wrap), shared by
// the coding round's toolbar and the sidebar's settings panel. Kept in
// localStorage on this device; every change is broadcast so all open
// components update together.
const KEY = "iqEditorPrefs";
const EVENT = "iq-prefs";

export const DEFAULT_PREFS = { theme: "dark", fontSize: 14, minimap: false, wordWrap: true };
export const FONT_SIZE_MIN = 10;
export const FONT_SIZE_MAX = 24;

export function getPrefs() {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function setPrefs(change) {
  const current = getPrefs();
  const next = { ...current, ...(typeof change === "function" ? change(current) : change) };
  next.fontSize = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Number(next.fontSize) || DEFAULT_PREFS.fontSize));
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage blocked - the change still applies until reload */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  return next;
}

export function usePrefs() {
  const [prefs, setState] = useState(getPrefs);
  useEffect(() => {
    const onChange = (e) => setState(e.detail);
    window.addEventListener(EVENT, onChange);
    return () => window.removeEventListener(EVENT, onChange);
  }, []);
  return [prefs, setPrefs];
}
