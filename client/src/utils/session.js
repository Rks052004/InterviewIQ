// How long a login lasts: until the browser is closed.
//
// Google sign-in is done with Firebase Auth, which remembers the user in the
// browser (IndexedDB), and the app keeps the candidate's details in
// localStorage (name, email, application uuid, resume file, ...). Both
// survive closing the browser, so on reopening the app the user used to be
// "already logged in".
//
// Now a session cookie marks the browser session: browsers delete cookies
// without an expiry date when they close. When the app starts and the cookie
// is gone, this is a new browser session: the candidate's data is cleared and
// Firebase is signed out, so they sign in again. The cookie is shared by all
// tabs, so opening a second tab doesn't log anyone out.
//
// (Chrome/Edge's "Continue where you left off" setting restores session
// cookies too - then the login survives a restart, as in most websites.)
import { signOut } from "firebase/auth";
import { auth } from "../pages/firebase";
import { clearGroqKeyChoice, getGroqKeyChoice } from "./groqKey";

const COOKIE = "iq_session";
let ready = Promise.resolve(); // resolves once a previous login has been signed out

// Kept when someone logs out: editor preferences (theme, font size) belong to
// the device, not to the candidate.
const KEEP_KEYS = ["iqEditorPrefs"];

function hasSessionCookie() {
  return document.cookie.split(";").some((c) => c.trim().startsWith(`${COOKIE}=`));
}

// Removes the candidate's details from this browser. `keepRememberedKey`:
// keep a Groq key the candidate chose to "remember on this device".
export function clearLogin({ keepRememberedKey = false } = {}) {
  const remembered = keepRememberedKey ? getGroqKeyChoice() : null;
  try {
    const keep = Object.fromEntries(KEEP_KEYS.map((k) => [k, localStorage.getItem(k)]));
    localStorage.clear();
    for (const [k, v] of Object.entries(keep)) if (v !== null) localStorage.setItem(k, v);
  } catch {
    /* storage blocked */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* storage blocked */
  }
  if (remembered?.remembered && remembered.apiKey) {
    try {
      localStorage.setItem("groqKeyMode", "own");
      localStorage.setItem("groqApiKey", remembered.apiKey);
    } catch {
      /* storage blocked */
    }
  } else if (!keepRememberedKey) {
    clearGroqKeyChoice();
  }
}

// Call once when the app starts, before anything reads localStorage.
export function startBrowserSession() {
  if (typeof document === "undefined") return;
  if (!hasSessionCookie()) {
    // A new browser session: whoever was signed in before has to sign in again.
    const wasLoggedIn = (() => {
      try {
        return Boolean(localStorage.getItem("loggedIn"));
      } catch {
        return false;
      }
    })();
    clearLogin({ keepRememberedKey: true });
    ready = signOut(auth).catch(() => {});
    if (wasLoggedIn) console.info("New browser session - signed out the previous login.");
  }
  // No expiry = deleted when the browser closes.
  document.cookie = `${COOKIE}=1; path=/; SameSite=Lax`;
}

// Wait for this before trusting Firebase's "who is signed in".
export function whenSessionReady() {
  return ready;
}
