// The candidate's Groq key choice ("bring your own key").
//
// mode "shared" = use the server's key; mode "own" = use the key they typed.
// Kept in sessionStorage (gone when the tab closes) unless they tick
// "Remember on this device", which uses localStorage instead. The key is sent
// to our server only to make Groq calls for this interview - it is never saved
// in the database.
const MODE = "groqKeyMode";
const KEY = "groqApiKey";

const stores = () => {
  const list = [];
  try { list.push(sessionStorage); } catch { /* storage blocked */ }
  try { list.push(localStorage); } catch { /* storage blocked */ }
  return list;
};

const read = (name) => {
  for (const store of stores()) {
    const value = store.getItem(name);
    if (value) return value;
  }
  return null;
};

export function getGroqKeyChoice() {
  const mode = read(MODE);
  let remembered = false;
  try { remembered = Boolean(localStorage.getItem(KEY)); } catch { /* storage blocked */ }
  return {
    mode: mode === "own" || mode === "shared" ? mode : null,
    apiKey: mode === "own" ? read(KEY) : null,
    remembered,
  };
}

export function clearGroqKeyChoice() {
  for (const store of stores()) {
    store.removeItem(MODE);
    store.removeItem(KEY);
  }
}

export function saveGroqKeyChoice({ mode, apiKey = null, remember = false }) {
  clearGroqKeyChoice();
  try {
    const store = remember ? localStorage : sessionStorage;
    store.setItem(MODE, mode);
    if (mode === "own" && apiKey) store.setItem(KEY, apiKey.trim());
  } catch (e) {
    console.error("Could not save the Groq key choice:", e);
  }
}

// The candidate's own key, or null when they chose the shared key.
export function ownGroqKey() {
  const choice = getGroqKeyChoice();
  return choice.mode === "own" ? choice.apiKey : null;
}

// Header for REST calls that may need the candidate's key.
export function groqKeyHeaders() {
  const key = ownGroqKey();
  return key ? { "X-Groq-Api-Key": key } : {};
}

// Same cheap format check the server does.
export const looksLikeGroqKey = (value) => /^gsk_[A-Za-z0-9]{20,}$/.test((value || "").trim());
