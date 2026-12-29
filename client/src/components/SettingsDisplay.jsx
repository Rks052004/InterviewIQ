import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import TopBar from "../pages/TopBar";
import { toast, ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { SERVER_URL } from "../config";
import { getGroqKeyChoice, saveGroqKeyChoice, looksLikeGroqKey } from "../utils/groqKey";

const RULES = [
  ["The interviewer starts", "It greets you and asks the first question as soon as the interview loads."],
  ["Voice or text", "Speak naturally - your answer is sent when you pause. You can also type with the keyboard button."],
  ["Two rounds", "Technical & Project, then HR - 15 minutes each."],
  ["Answer timer", "Each question has a time limit (Technical 1:30, Project 2:00, HR 1:00, follow-up questions 1:00). The clock starts when the interviewer finishes asking. When it runs out, what you've said so far is sent and the interview moves on."],
  ["Follow-up questions", "The interviewer may ask up to two follow-ups on an answer (one in HR) before moving to the next question."],
];

const optionStyle = (selected, disabled) => ({
  display: "flex",
  gap: "10px",
  alignItems: "flex-start",
  padding: "12px 14px",
  borderRadius: "10px",
  border: `2px solid ${selected ? "#6366f1" : "#e5e7eb"}`,
  backgroundColor: disabled ? "#f3f4f6" : "#fff",
  cursor: disabled ? "not-allowed" : "pointer",
  opacity: disabled ? 0.6 : 1,
});

const SettingsDisplay = () => {
  const navigate = useNavigate();
  const saved = getGroqKeyChoice();

  const [options, setOptions] = useState({ loading: true, sharedKeyAvailable: false, error: null });
  const [keyMode, setKeyMode] = useState(saved.mode || "shared"); // "shared" | "own"
  const [apiKey, setApiKey] = useState(saved.apiKey || "");
  const [showKey, setShowKey] = useState(false);
  const [remember, setRemember] = useState(saved.remembered);
  const [check, setCheck] = useState({ state: "idle", message: "" }); // idle | checking | valid | invalid
  const [starting, setStarting] = useState(false);

  // Ask the server whether its shared key may be used.
  useEffect(() => {
    let cancelled = false;
    fetch(`${SERVER_URL}/api/groq/options`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        const sharedKeyAvailable = Boolean(data.sharedKeyAvailable);
        setOptions({ loading: false, sharedKeyAvailable, error: null });
        if (!sharedKeyAvailable) setKeyMode("own");
      })
      .catch(() => {
        if (!cancelled) setOptions({ loading: false, sharedKeyAvailable: false, error: "Can't reach the interview server. Make sure it's running." });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const onKeyChange = (value) => {
    setApiKey(value);
    setCheck({ state: "idle", message: "" });
  };

  // Asks the server to try the key against Groq. Returns true if it works.
  const verifyKey = async () => {
    const key = apiKey.trim();
    if (!looksLikeGroqKey(key)) {
      setCheck({ state: "invalid", message: "That doesn't look like a Groq API key (it should start with gsk_)." });
      return false;
    }
    setCheck({ state: "checking", message: "Checking your key..." });
    try {
      const res = await fetch(`${SERVER_URL}/api/groq/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: key }),
      });
      const data = await res.json();
      if (data.ok) {
        setCheck({ state: "valid", message: "Key works." });
        return true;
      }
      setCheck({ state: "invalid", message: data.message || "That key didn't work." });
      return false;
    } catch {
      setCheck({ state: "invalid", message: "Couldn't reach the server to check the key." });
      return false;
    }
  };

  const handleStart = async () => {
    if (keyMode === "own") {
      const ok = check.state === "valid" || (await verifyKey());
      if (!ok) {
        toast.error("Please enter a working Groq API key, or use the provided key.");
        return;
      }
      saveGroqKeyChoice({ mode: "own", apiKey, remember });
    } else {
      if (!options.sharedKeyAvailable) {
        toast.error("The provided key isn't available. Please use your own Groq API key.");
        return;
      }
      saveGroqKeyChoice({ mode: "shared" });
    }

    setStarting(true);
    localStorage.setItem("interviewStartTime", Date.now());
    localStorage.removeItem("questionStartTime");
    localStorage.setItem("interviewStarted", true);
    navigate("/Interview");
  };

  const busy = options.loading || check.state === "checking" || starting;
  const checkColor = { valid: "#16a34a", invalid: "#dc2626", checking: "#4b5563", idle: "#4b5563" }[check.state];

  return (
    <>
      <div style={{ position: "fixed", top: 0, left: 0, width: "200px", zIndex: 1000 }}>
        <ToastContainer />
        <TopBar />
      </div>
      <div style={{ display: "flex", justifyContent: "center", alignItems: "center", marginTop: "50px" }}>
        <div
          className="settingsContainer"
          style={{
            width: "50%",
            minWidth: "420px",
            marginTop: "35px",
            marginLeft: "30px",
            backgroundColor: "#f3f4f6",
            color: "black",
            borderRadius: "10px",
            boxShadow: "0 4px 8px rgba(0, 0, 0, 0.2)",
            padding: "24px",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            gap: "20px",
          }}
        >
          <h1 style={{ textAlign: "center" }}>
            <strong>BEFORE YOU START</strong>
          </h1>

          <div>
            {RULES.map(([title, text], i) => (
              <p key={title} style={{ marginBottom: "10px" }}>
                <strong>{i + 1}. {title}:</strong> {text}
              </p>
            ))}
          </div>

          <section style={{ backgroundColor: "#fff", borderRadius: "10px", padding: "16px", border: "1px solid #e5e7eb" }}>
            <h2 style={{ fontSize: "16px", fontWeight: 700, marginBottom: "4px" }}>AI key for this interview</h2>
            <p style={{ fontSize: "13px", color: "#4b5563", marginBottom: "12px" }}>
              The interviewer runs on Groq. Use the key we provide, or bring your own Groq API key.
            </p>

            {options.error && (
              <p style={{ fontSize: "13px", color: "#dc2626", marginBottom: "10px" }}>{options.error}</p>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              <label style={optionStyle(keyMode === "shared", !options.sharedKeyAvailable)}>
                <input
                  type="radio"
                  name="keyMode"
                  checked={keyMode === "shared"}
                  disabled={!options.sharedKeyAvailable}
                  onChange={() => setKeyMode("shared")}
                  style={{ marginTop: "4px" }}
                />
                <span>
                  <strong>Use the provided key</strong>
                  <span style={{ display: "block", fontSize: "13px", color: "#4b5563" }}>
                    {options.loading
                      ? "Checking availability..."
                      : options.sharedKeyAvailable
                      ? "Nothing to set up. Shared by everyone, so it can be slower at busy times."
                      : "Not available on this server."}
                  </span>
                </span>
              </label>

              <label style={optionStyle(keyMode === "own", false)}>
                <input
                  type="radio"
                  name="keyMode"
                  checked={keyMode === "own"}
                  onChange={() => setKeyMode("own")}
                  style={{ marginTop: "4px" }}
                />
                <span>
                  <strong>Use my own Groq API key</strong>
                  <span style={{ display: "block", fontSize: "13px", color: "#4b5563" }}>
                    Get a free key at{" "}
                    <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" style={{ color: "#4f46e5", textDecoration: "underline" }}>
                      console.groq.com/keys
                    </a>
                    .
                  </span>
                </span>
              </label>
            </div>

            {keyMode === "own" && (
              <div style={{ marginTop: "12px" }}>
                <div style={{ display: "flex", gap: "8px" }}>
                  <input
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    onChange={(e) => onKeyChange(e.target.value)}
                    placeholder="gsk_..."
                    autoComplete="off"
                    spellCheck={false}
                    style={{ flex: 1, padding: "8px 12px", borderRadius: "8px", border: "1px solid #d1d5db", fontFamily: "monospace", fontSize: "14px" }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    style={{ padding: "8px 12px", borderRadius: "8px", border: "1px solid #d1d5db", backgroundColor: "#fff", fontSize: "13px" }}
                  >
                    {showKey ? "Hide" : "Show"}
                  </button>
                  <button
                    type="button"
                    onClick={verifyKey}
                    disabled={!apiKey.trim() || check.state === "checking"}
                    style={{ padding: "8px 12px", borderRadius: "8px", border: "none", backgroundColor: "#4f46e5", color: "#fff", fontSize: "13px", fontWeight: 600, opacity: !apiKey.trim() ? 0.5 : 1 }}
                  >
                    Verify
                  </button>
                </div>
                {check.message && (
                  <p style={{ fontSize: "13px", color: checkColor, marginTop: "6px" }}>{check.message}</p>
                )}
                <label style={{ display: "flex", gap: "8px", alignItems: "center", fontSize: "13px", marginTop: "8px", color: "#374151" }}>
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                  Remember this key on this device
                </label>
                <p style={{ fontSize: "12px", color: "#6b7280", marginTop: "6px" }}>
                  Your key is only used for this interview. It&apos;s never saved on our server or in our database.
                </p>
              </div>
            )}
          </section>

          <h4 className="successMessage" style={{ textAlign: "center" }}>
            ALL THE BEST!
          </h4>

          <div style={{ display: "flex", justifyContent: "center" }}>
            <button
              type="button"
              onClick={handleStart}
              disabled={busy}
              className="inline-flex items-center rounded-md bg-indigo-500 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-600"
              style={{ fontSize: "14px", padding: "8px 16px", opacity: busy ? 0.6 : 1, cursor: busy ? "not-allowed" : "pointer" }}
            >
              {check.state === "checking" ? "Checking key..." : "Start"}
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="ml-1.5 h-5 w-5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12h15m0 0l-6.75-6.75M19.5 12l-6.75 6.75" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </>
  );
};

export default SettingsDisplay;
