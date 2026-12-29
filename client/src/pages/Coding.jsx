import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Play, Send, SkipForward, CheckCircle, XCircle, Clock, Loader2, RotateCcw, Code, ChevronLeft, ChevronRight, Flag, MinusCircle, Plus, Minus,
  Sun, Moon, Settings,
} from "lucide-react";
import Editor from "@monaco-editor/react";
import { useNavigate } from "react-router-dom";
import { SERVER_URL } from "../config";
import { usePrefs, FONT_SIZE_MIN, FONT_SIZE_MAX, DEFAULT_PREFS } from "../utils/prefs";

const LANGUAGES = [
  { id: "javascript", label: "JavaScript", monaco: "javascript" },
  { id: "java", label: "Java", monaco: "java" },
  { id: "c", label: "C", monaco: "c" },
  { id: "cpp", label: "C++", monaco: "cpp" },
];
const languageLabel = (id) => LANGUAGES.find((l) => l.id === id)?.label || id;
const DIFFICULTIES = ["easy", "medium", "hard"];
const DIFFICULTY_STYLE = {
  easy: "bg-green-100 text-green-800",
  medium: "bg-amber-100 text-amber-800",
  hard: "bg-red-100 text-red-800",
};
// Monaco options from the saved editor preferences.
const editorOptions = (prefs) => ({
  minimap: { enabled: prefs.minimap },
  fontSize: prefs.fontSize,
  scrollBeyondLastLine: false,
  automaticLayout: true,
  wordWrap: prefs.wordWrap ? "on" : "off",
  tabSize: 4,
  padding: { top: 12 },
});
const DEFAULT_SETUP = ["easy", "medium", "hard"];

const formatTime = (sec) => {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${rest}` : `${m}:${rest}`;
};

async function api(path, body) {
  const res = await fetch(`${SERVER_URL}/api/coding${path}`, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

// Per-browser draft of the test (code per question and language, chosen
// language, current question) so a refresh doesn't lose work.
const draftKey = (sessionId) => `coding:${sessionId}`;
const loadDraft = (sessionId) => {
  try {
    return JSON.parse(sessionStorage.getItem(draftKey(sessionId))) || {};
  } catch {
    return {};
  }
};
const saveDraft = (sessionId, draft) => {
  try {
    sessionStorage.setItem(draftKey(sessionId), JSON.stringify(draft));
  } catch {
    /* storage unavailable - drafts are a convenience only */
  }
};

// Shows `inline code` from the question text as <code>.
const RichText = ({ text }) =>
  String(text)
    .split(/(`[^`]+`)/)
    .map((part, i) =>
      part.startsWith("`") ? (
        <code key={i} className="px-1 py-0.5 rounded bg-slate-100 text-slate-800 text-[0.9em]">
          {part.slice(1, -1)}
        </code>
      ) : (
        <React.Fragment key={i}>{part}</React.Fragment>
      )
    );

const requestFullScreen = () => {
  const el = document.documentElement;
  const request = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
  if (request) Promise.resolve(request.call(el)).catch(() => {});
};
const exitFullScreen = () => {
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
};
const isFullScreen = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);

// In-page dialog (a browser confirm() would take the page out of full screen).
const Dialog = ({ title, children, confirmLabel, onConfirm, onCancel, danger }) => (
  <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center z-40 p-4">
    <div role="dialog" aria-modal="true" className="bg-white rounded-2xl p-6 max-w-md w-full space-y-4">
      <h2 className="text-lg font-bold">{title}</h2>
      <div className="text-slate-600 text-sm space-y-2">{children}</div>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold">
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className={`px-4 py-2 rounded-lg text-white text-sm font-semibold ${danger ? "bg-red-600 hover:bg-red-700" : "bg-slate-800 hover:bg-slate-900"}`}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  </div>
);

const ResultsPanel = ({ result }) => {
  if (!result) {
    return <p className="text-sm text-slate-400">Run your code to check it against the examples, then Submit to run the hidden tests too.</p>;
  }
  if (result.error) return <p className="text-sm text-red-600">{result.error}</p>;
  return (
    <div className="space-y-3 text-sm">
      {result.kind === "submit" && (
        <div className={`font-semibold ${result.passed === result.total ? "text-green-700" : "text-slate-800"}`}>
          Passed {result.passed} of {result.total} tests ({result.score}%) · hidden tests {result.hidden.passed}/{result.hidden.total}
          {result.best && result.best.passed > result.passed && (
            <span className="font-normal text-slate-500"> · your best submission ({result.best.passed}/{result.best.total}) is kept</span>
          )}
        </div>
      )}
      {result.compileError && (
        <div>
          <p className="font-semibold text-red-700 mb-1">Compilation error</p>
          <pre className="whitespace-pre-wrap bg-red-50 text-red-800 p-3 rounded-lg text-xs max-h-48 overflow-auto">{result.compileError}</pre>
        </div>
      )}
      {result.runtimeError && (
        <div>
          <p className="font-semibold text-orange-700 mb-1">Runtime error</p>
          <pre className="whitespace-pre-wrap bg-orange-50 text-orange-900 p-3 rounded-lg text-xs max-h-32 overflow-auto">{result.runtimeError}</pre>
        </div>
      )}
      {!result.compileError &&
        result.examples.map((ex, i) => (
          <div key={i} className={`rounded-lg border p-3 ${ex.passed ? "border-green-200 bg-green-50" : "border-red-200 bg-red-50"}`}>
            <div className="flex items-center gap-2 font-semibold mb-1">
              {ex.passed ? <CheckCircle className="w-4 h-4 text-green-600" /> : <XCircle className="w-4 h-4 text-red-600" />}
              Example {i + 1}
            </div>
            <div className="font-mono text-xs space-y-0.5 text-slate-700">
              <div>Input: {ex.input}</div>
              <div>Expected: {ex.expected}</div>
              <div>Your output: {ex.actual === null ? "(nothing)" : ex.actual === "" ? "(empty line)" : ex.actual}</div>
            </div>
          </div>
        ))}
    </div>
  );
};

// Editor settings popover: font size, minimap, word wrap.
const EditorSettings = ({ prefs, setPrefs, onClose, light }) => {
  const ref = useRef(null);
  useEffect(() => {
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  const panel = light ? "bg-white text-slate-800 border-slate-200" : "bg-slate-800 text-slate-100 border-slate-700";
  const control = light ? "border-slate-300 hover:bg-slate-100" : "border-slate-600 hover:bg-slate-700";
  return (
    <div ref={ref} role="dialog" aria-label="Editor settings" className={`absolute right-0 top-full mt-2 w-64 rounded-xl border shadow-xl p-4 z-30 space-y-4 ${panel}`}>
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">Font size</span>
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Smaller font" onClick={() => setPrefs((p) => ({ fontSize: p.fontSize - 1 }))} disabled={prefs.fontSize <= FONT_SIZE_MIN} className={`h-7 w-7 inline-flex items-center justify-center rounded-md border disabled:opacity-40 ${control}`}>
            <Minus className="w-3.5 h-3.5" />
          </button>
          <span className="w-8 text-center text-sm font-semibold tabular-nums leading-none">{prefs.fontSize}</span>
          <button type="button" aria-label="Larger font" onClick={() => setPrefs((p) => ({ fontSize: p.fontSize + 1 }))} disabled={prefs.fontSize >= FONT_SIZE_MAX} className={`h-7 w-7 inline-flex items-center justify-center rounded-md border disabled:opacity-40 ${control}`}>
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      <label className="flex items-center justify-between text-sm font-semibold cursor-pointer">
        Minimap
        <input type="checkbox" checked={prefs.minimap} onChange={(e) => setPrefs({ minimap: e.target.checked })} className="h-4 w-4" />
      </label>
      <label className="flex items-center justify-between text-sm font-semibold cursor-pointer">
        Word wrap
        <input type="checkbox" checked={prefs.wordWrap} onChange={(e) => setPrefs({ wordWrap: e.target.checked })} className="h-4 w-4" />
      </label>
      <button type="button" onClick={() => setPrefs({ ...DEFAULT_PREFS })} className={`w-full text-xs font-semibold py-1.5 rounded-md border ${control}`}>
        Reset to defaults
      </button>
    </div>
  );
};

// ---------------------------------------------------------------- setup

const SetupScreen = ({ options, openSession, difficulties, setDifficulties, onStart, onResume, busy, error }) => {
  const available = options?.available || { easy: 0, medium: 0, hard: 0 };
  const max = options?.maxQuestions || 10;
  const counts = Object.fromEntries(DIFFICULTIES.map((d) => [d, difficulties.filter((x) => x === d).length]));
  const tooMany = DIFFICULTIES.filter((d) => counts[d] > available[d]);
  const totalSec = options ? difficulties.reduce((sum, d) => sum + options.timeLimitSec[d], 0) : 0;
  const setCount = (n) => {
    const next = difficulties.slice(0, n);
    while (next.length < n) next.push(next[next.length - 1] || "easy");
    setDifficulties(next);
  };

  return (
    <div className="flex items-center justify-center min-h-screen bg-gradient-to-br from-slate-100 to-white text-black p-6">
      <div className="bg-white p-8 rounded-2xl shadow-xl max-w-xl w-full border border-slate-200 space-y-6">
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="bg-blue-500 p-4 rounded-full shadow-lg shadow-blue-200">
            <Code className="text-white w-9 h-9" />
          </div>
          <h1 className="text-3xl font-bold">Coding Round</h1>
          <p className="text-slate-600 text-sm">
            Choose how many questions you want and how hard each one should be. Write in JavaScript, Java, C or C++ - you only complete
            the function. Move between questions freely, skip any, and end the round whenever you like.
          </p>
        </div>

        {openSession && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 space-y-2">
            <p className="font-semibold text-slate-800">You have an unfinished coding round ({openSession.problems.length} questions).</p>
            <button
              type="button"
              onClick={onResume}
              disabled={busy}
              className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white py-2 rounded-lg font-semibold"
            >
              Continue where I left off
            </button>
            <p className="text-xs text-slate-500">Or set up a new round below - starting it ends the unfinished one.</p>
          </div>
        )}

        {!options ? (
          <div className="flex justify-center py-6">{error ? <p className="text-sm text-red-600">{error}</p> : <Loader2 className="w-6 h-6 animate-spin text-blue-600" />}</div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800">Number of questions</span>
              <div className="flex items-center gap-2">
                <button type="button" aria-label="Fewer questions" onClick={() => setCount(Math.max(1, difficulties.length - 1))} disabled={difficulties.length <= 1} className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40">
                  <Minus className="w-4 h-4" />
                </button>
                <span className="w-8 h-9 inline-flex items-center justify-center text-lg font-bold leading-none tabular-nums" aria-live="polite">{difficulties.length}</span>
                <button type="button" aria-label="More questions" onClick={() => setCount(Math.min(max, difficulties.length + 1))} disabled={difficulties.length >= max} className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40">
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {difficulties.map((d, i) => (
                <div key={i} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
                  <span className="text-sm font-semibold text-slate-700">Question {i + 1}</span>
                  <div className="flex gap-1" role="group" aria-label={`Difficulty of question ${i + 1}`}>
                    {DIFFICULTIES.map((level) => (
                      <button
                        key={level}
                        type="button"
                        aria-pressed={d === level}
                        onClick={() => setDifficulties(difficulties.map((x, j) => (j === i ? level : x)))}
                        className={`px-3 py-1 rounded-full text-xs font-semibold capitalize border ${d === level ? `${DIFFICULTY_STYLE[level]} border-transparent` : "border-slate-200 text-slate-500 hover:bg-slate-50"}`}
                      >
                        {level}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="text-sm text-slate-600 flex justify-between">
              <span>{counts.easy} easy · {counts.medium} medium · {counts.hard} hard</span>
              <span>Total time: <strong>{formatTime(totalSec)}</strong></span>
            </div>
            {tooMany.length > 0 && (
              <p className="text-sm text-red-600">
                {tooMany.map((d) => `There are only ${available[d]} ${d} questions.`).join(" ")}
              </p>
            )}
            {error && <p className="text-sm text-red-600">{error}</p>}
            <button
              type="button"
              onClick={onStart}
              disabled={busy || tooMany.length > 0}
              className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white py-3 rounded-lg text-lg font-semibold flex items-center justify-center gap-2"
            >
              {busy && <Loader2 className="w-5 h-5 animate-spin" />}
              Start the coding round
            </button>
            <p className="text-xs text-slate-500 text-center">The round runs in full screen.</p>
          </>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- report

const StatusBadge = ({ problem }) => {
  if (problem.status !== "submitted") return <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">Skipped</span>;
  if (problem.allPassed) return <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-green-100 text-green-800">Passed</span>;
  return (
    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-800">
      Failed · {problem.passed}/{problem.total} tests
    </span>
  );
};

const SolutionBlock = ({ solution }) => {
  const [lang, setLang] = useState(solution.language);
  return (
    <div className="rounded-xl border border-green-200 bg-green-50/50 p-4 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <p className="font-semibold text-green-800">Correct solution</p>
        <div className="flex gap-1" role="group" aria-label="Solution language">
          {LANGUAGES.map((l) => (
            <button
              key={l.id}
              type="button"
              aria-pressed={lang === l.id}
              onClick={() => setLang(l.id)}
              className={`px-2 py-0.5 rounded text-xs font-semibold ${lang === l.id ? "bg-green-700 text-white" : "bg-white border border-green-200 text-green-800"}`}
            >
              {l.label}
            </button>
          ))}
        </div>
      </div>
      <pre className="bg-slate-900 text-slate-100 p-3 rounded-lg text-xs overflow-x-auto whitespace-pre">{solution.code[lang]}</pre>
      <div>
        <p className="font-semibold text-slate-800 text-sm">Explanation</p>
        <p className="text-sm text-slate-700 leading-relaxed">{solution.explanation}</p>
      </div>
      <p className="text-sm text-slate-600"><strong>Complexity:</strong> {solution.complexity}</p>
    </div>
  );
};

const ReportScreen = ({ report, onContinue }) => {
  const [open, setOpen] = useState(() => new Set(report.problems.filter((p) => !p.allPassed).map((p) => p.questionId)));
  const toggle = (id) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const passed = report.problems.filter((p) => p.allPassed).length;
  const skipped = report.problems.filter((p) => p.status !== "submitted").length;
  const failed = report.problems.length - passed - skipped;

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 text-black p-6">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="bg-white rounded-2xl shadow border border-slate-200 p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">Coding round report</h1>
            <p className="text-slate-500 text-sm">{passed} passed · {failed} failed · {skipped} skipped</p>
          </div>
          <div className="text-right">
            <div className="text-3xl font-extrabold text-slate-900">{report.codingScore}/100</div>
            <div className="text-xs text-slate-500">coding score</div>
          </div>
        </div>

        {report.problems.map((p, i) => (
          <div key={p.questionId} className="bg-white rounded-2xl shadow-sm border border-slate-200">
            <button type="button" onClick={() => toggle(p.questionId)} aria-expanded={open.has(p.questionId)} className="w-full text-left p-4 flex items-center justify-between gap-3 text-base bg-transparent border-0 rounded-2xl">
              <div className="flex items-center gap-2 flex-wrap leading-none">
                <span className="font-bold text-slate-800 text-lg leading-7">Q{i + 1}. {p.title}</span>
                <span className={`text-xs font-semibold px-2 py-0.5 rounded-full capitalize ${DIFFICULTY_STYLE[p.difficulty]}`}>{p.difficulty}</span>
                <StatusBadge problem={p} />
                {p.status === "submitted" && <span className="text-xs text-slate-500">{languageLabel(p.language)}</span>}
              </div>
              <span className="text-xs text-slate-500">{open.has(p.questionId) ? "Hide" : "Details"}</span>
            </button>
            {open.has(p.questionId) && (
              <div className="px-4 pb-4 space-y-4">
                {p.tests?.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-slate-500 border-b">
                          <th className="py-1 pr-2">Test</th>
                          <th className="py-1 pr-2">Input</th>
                          <th className="py-1 pr-2">Expected</th>
                          <th className="py-1 pr-2">Your output</th>
                          <th className="py-1">Result</th>
                        </tr>
                      </thead>
                      <tbody className="font-mono">
                        {p.tests.map((t, k) => (
                          <tr key={k} className="border-b border-slate-100 align-top">
                            <td className="py-1 pr-2 font-sans text-slate-500">{t.kind === "example" ? `Example ${k + 1}` : "Hidden"}</td>
                            <td className="py-1 pr-2">{t.input}</td>
                            <td className="py-1 pr-2">{t.expected}</td>
                            <td className="py-1 pr-2">{t.actual === null ? "(nothing)" : t.actual === "" ? "(empty)" : t.actual}</td>
                            <td className="py-1">{t.passed ? <CheckCircle className="w-4 h-4 text-green-600" aria-label="passed" /> : <XCircle className="w-4 h-4 text-red-600" aria-label="failed" />}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {p.status === "submitted" && p.code && (
                  <details>
                    <summary className="text-sm text-blue-700 cursor-pointer">Your submitted code</summary>
                    <pre className="mt-2 bg-slate-900 text-slate-100 p-3 rounded-lg text-xs overflow-x-auto whitespace-pre">{p.code}</pre>
                  </details>
                )}
                {p.solution && <SolutionBlock solution={p.solution} />}
                {p.allPassed && <p className="text-sm text-green-700">All tests passed - well done.</p>}
              </div>
            )}
          </div>
        ))}

        <button type="button" onClick={onContinue} className="w-full bg-blue-600 hover:bg-blue-700 text-white py-3 rounded-lg text-lg font-semibold">
          Continue to the interview
        </button>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- page

const SecureCodingAssessment = () => {
  const navigate = useNavigate();
  const uuid = localStorage.getItem("uuid");
  const [phase, setPhase] = useState("setup"); // setup | test | finishing | report
  const [error, setError] = useState(null);
  const [options, setOptions] = useState(null);
  const [openSession, setOpenSession] = useState(null);
  const [setupDifficulties, setSetupDifficulties] = useState(DEFAULT_SETUP);
  const [starting, setStarting] = useState(false);
  const [session, setSession] = useState(null);
  const [statuses, setStatuses] = useState({}); // questionId -> pending | submitted | skipped
  const [best, setBest] = useState({}); // questionId -> { passed, total }
  const [draft, setDraft] = useState({ codes: {}, languages: {}, index: 0 });
  const [results, setResults] = useState({}); // questionId -> last run/submit result
  const [busy, setBusy] = useState(null); // "run" | "submit" | "skip" | null
  const [now, setNow] = useState(Date.now());
  const [leftFullScreen, setLeftFullScreen] = useState(false);
  const [confirm, setConfirm] = useState(null); // "skip" | "end" | null
  const [report, setReport] = useState(null);
  const timeUpHandled = useRef(false);
  const [prefs, setPrefs] = usePrefs();
  const [showSettings, setShowSettings] = useState(false);
  const closeSettings = useCallback(() => setShowSettings(false), []);
  const light = prefs.theme === "light";

  // Options and any unfinished round.
  useEffect(() => {
    let cancelled = false;
    Promise.all([api("/options"), uuid ? api(`/open/${encodeURIComponent(uuid)}`) : Promise.resolve({ session: null })])
      .then(([opts, open]) => {
        if (cancelled) return;
        setOptions(opts);
        setOpenSession(open.session);
      })
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [uuid]);

  const problems = session?.problems || [];
  const index = Math.min(draft.index || 0, Math.max(0, problems.length - 1));
  const problem = problems[index] || null;
  const language = (problem && draft.languages[problem.id]) || "javascript";
  const codeOf = useCallback(
    (p, lang) => draft.codes[`${p.id}:${lang}`] ?? p.starterCode[lang],
    [draft.codes]
  );
  const code = problem ? codeOf(problem, language) : "";

  const updateDraft = useCallback(
    (change) => {
      setDraft((prev) => {
        const next = { ...prev, ...change(prev) };
        if (session) saveDraft(session.sessionId, next);
        return next;
      });
    },
    [session]
  );

  const enterTest = (data) => {
    const saved = loadDraft(data.sessionId);
    setDraft({ codes: saved.codes || {}, languages: saved.languages || {}, index: saved.index || 0 });
    setStatuses(Object.fromEntries(data.problems.map((p) => [p.id, p.status])));
    setBest(Object.fromEntries(data.problems.filter((p) => p.status === "submitted").map((p) => [p.id, { passed: p.passed, total: p.total }])));
    setResults({});
    timeUpHandled.current = false;
    setSession(data);
    setPhase("test");
  };

  const startNew = async () => {
    requestFullScreen();
    setStarting(true);
    setError(null);
    try {
      enterTest(await api("/session", { uuid, difficulties: setupDifficulties }));
    } catch (e) {
      setError(e.message);
    } finally {
      setStarting(false);
    }
  };

  const resume = () => {
    requestFullScreen();
    enterTest(openSession);
  };

  // Overall countdown: the sum of every question's time.
  const totalSec = problems.reduce((sum, p) => sum + p.timeLimitSec, 0);
  const endsAt = session ? new Date(session.startedAt).getTime() + totalSec * 1000 : 0;
  const remainingSec = session ? Math.ceil((endsAt - now) / 1000) : 0;

  useEffect(() => {
    if (phase !== "test") return undefined;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [phase]);

  // Leaving full screen covers the test until they return.
  useEffect(() => {
    const onChange = () => setLeftFullScreen(phase === "test" && !isFullScreen());
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, [phase]);

  const goTo = (i) => updateDraft(() => ({ index: (i + problems.length) % problems.length }));
  const setLanguage = (lang) => updateDraft((prev) => ({ languages: { ...prev.languages, [problem.id]: lang } }));
  const setCode = (value) => updateDraft((prev) => ({ codes: { ...prev.codes, [`${problem.id}:${language}`]: value ?? "" } }));
  const resetCode = () => setCode(problem.starterCode[language]);
  const elapsedSec = session ? Math.round((now - new Date(session.startedAt).getTime()) / 1000) : 0;

  const run = async () => {
    setBusy("run");
    try {
      const data = await api("/run", { sessionId: session.sessionId, questionId: problem.id, language, code });
      setResults((prev) => ({ ...prev, [problem.id]: { kind: "run", ...data } }));
    } catch (e) {
      setResults((prev) => ({ ...prev, [problem.id]: { error: e.message } }));
    } finally {
      setBusy(null);
    }
  };

  const submitProblem = async (p, lang, source) => {
    const data = await api("/submit", { sessionId: session.sessionId, questionId: p.id, language: lang, code: source, timeTakenSec: elapsedSec });
    setStatuses((prev) => ({ ...prev, [p.id]: "submitted" }));
    setBest((prev) => ({ ...prev, [p.id]: data.best }));
    return data;
  };

  const submit = async () => {
    setBusy("submit");
    try {
      const data = await submitProblem(problem, language, code);
      setResults((prev) => ({ ...prev, [problem.id]: { kind: "submit", ...data } }));
    } catch (e) {
      setResults((prev) => ({ ...prev, [problem.id]: { error: e.message } }));
    } finally {
      setBusy(null);
    }
  };

  const skip = async () => {
    setConfirm(null);
    setBusy("skip");
    try {
      if (statuses[problem.id] === "pending") {
        await api("/skip", { sessionId: session.sessionId, questionId: problem.id });
        setStatuses((prev) => ({ ...prev, [problem.id]: "skipped" }));
      }
    } catch (e) {
      console.error("Skip failed:", e);
    } finally {
      setBusy(null);
    }
    if (problems.length > 1) goTo(index + 1);
  };

  const finish = async () => {
    setConfirm(null);
    setPhase("finishing");
    try {
      const data = await api("/finish", { sessionId: session.sessionId });
      setReport(data.summary);
      setPhase("report");
    } catch (e) {
      setError(e.message);
      setPhase("test");
    }
    exitFullScreen();
  };

  // Questions whose current code differs from the starter but was never submitted.
  const unsubmittedChanges = problems.filter((p) => {
    const lang = draft.languages[p.id] || "javascript";
    return statuses[p.id] !== "submitted" && codeOf(p, lang).trim() !== p.starterCode[lang].trim();
  });

  // Time's up: submit every changed but unsubmitted answer, then end the round.
  useEffect(() => {
    if (phase !== "test" || remainingSec > 0 || timeUpHandled.current) return;
    timeUpHandled.current = true;
    (async () => {
      for (const p of unsubmittedChanges) {
        const lang = draft.languages[p.id] || "javascript";
        try {
          await submitProblem(p, lang, codeOf(p, lang));
        } catch (e) {
          console.error(`Auto-submit of ${p.id} failed:`, e);
        }
      }
      await finish();
    })();
  });

  // ---- screens -------------------------------------------------------------
  if (phase === "setup") {
    return (
      <SetupScreen
        options={options}
        openSession={openSession}
        difficulties={setupDifficulties}
        setDifficulties={setSetupDifficulties}
        onStart={startNew}
        onResume={resume}
        busy={starting}
        error={error}
      />
    );
  }

  if (phase === "finishing" || (phase === "report" && !report)) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-slate-50 text-slate-600 gap-3">
        <Loader2 className="w-6 h-6 animate-spin text-blue-600" /> Preparing your report...
      </div>
    );
  }

  if (phase === "report") {
    return <ReportScreen report={report} onContinue={() => navigate("/InterviewInstruction")} />;
  }

  const result = results[problem.id];
  const problemBest = best[problem.id];
  const timerClass = remainingSec <= 60 ? "text-red-600" : remainingSec <= 300 ? "text-amber-600" : "text-slate-700";
  const tabClass = (p, i) => {
    const status = statuses[p.id];
    const b = best[p.id];
    const base = "flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm font-semibold border";
    const state =
      status === "submitted"
        ? b && b.passed === b.total ? "border-green-300 bg-green-50 text-green-800" : "border-amber-300 bg-amber-50 text-amber-800"
        : status === "skipped" ? "border-slate-300 bg-slate-100 text-slate-500" : "border-slate-200 bg-white text-slate-700";
    return `${base} ${state} ${i === index ? "ring-2 ring-blue-500" : ""}`;
  };

  return (
    <div className="h-screen flex flex-col bg-slate-50 text-black">
      <header className="flex items-center justify-between gap-3 px-4 py-2 bg-white border-b border-slate-200">
        <nav className="flex items-center gap-1 overflow-x-auto" aria-label="Questions">
          {problems.map((p, i) => (
            <button key={p.id} type="button" onClick={() => goTo(i)} className={tabClass(p, i)} aria-current={i === index ? "step" : undefined} title={p.title}>
              {statuses[p.id] === "submitted" ? <CheckCircle className="w-3.5 h-3.5" /> : statuses[p.id] === "skipped" ? <MinusCircle className="w-3.5 h-3.5" /> : null}
              Q{i + 1}
              <span className={`ml-1 text-[10px] px-1.5 rounded-full capitalize ${DIFFICULTY_STYLE[p.difficulty]}`}>{p.difficulty[0]}</span>
            </button>
          ))}
        </nav>
        <div className={`flex items-center gap-2 font-mono text-lg font-bold ${timerClass}`} aria-live="polite" title="Time left for the whole round">
          <Clock className="w-5 h-5" />
          {formatTime(remainingSec)}
        </div>
        <button type="button" onClick={() => setConfirm("end")} className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold text-sm flex items-center gap-1 shrink-0">
          <Flag className="w-4 h-4" /> End round
        </button>
      </header>

      <div className="flex flex-1 min-h-0">
        <section className="w-2/5 flex flex-col bg-white border-r border-slate-200">
          <div className="flex-1 overflow-y-auto p-6">
            <div className="flex items-center gap-2 mb-2">
              <span className="text-sm font-semibold text-slate-500">Question {index + 1} of {problems.length}</span>
              <span className={`text-xs font-semibold px-2 py-0.5 rounded-full capitalize ${DIFFICULTY_STYLE[problem.difficulty]}`}>{problem.difficulty}</span>
              <span className="text-xs text-slate-500">{problem.topic}</span>
            </div>
            <h1 className="text-2xl font-bold text-slate-900 mb-4 text-left">{problem.title}</h1>
            <p className="text-slate-700 leading-relaxed mb-6">
              <RichText text={problem.description} />
            </p>
            {problem.examples.map((ex, i) => (
              <div key={i} className="mb-4">
                <p className="font-semibold text-slate-800 mb-1">Example {i + 1}</p>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 font-mono text-sm text-slate-700">
                  <div>Input: {ex.input}</div>
                  <div>Output: {ex.output}</div>
                </div>
              </div>
            ))}
            <p className="font-semibold text-slate-800 mt-6 mb-1">Constraints</p>
            <ul className="list-disc pl-5 text-sm text-slate-600 font-mono space-y-0.5">
              {problem.constraints.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <p className="text-xs text-slate-500 mt-6">
              Complete the function only - reading the input and printing the result is already done for you. Submit also runs {problem.hiddenTestCount} hidden tests.
            </p>
          </div>
          <div className="flex items-center justify-between gap-2 p-3 border-t border-slate-200">
            <button type="button" onClick={() => goTo(index - 1)} disabled={problems.length < 2} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-semibold flex items-center gap-1 disabled:opacity-40">
              <ChevronLeft className="w-4 h-4" /> Previous
            </button>
            <button
              type="button"
              onClick={() => setConfirm("skip")}
              disabled={Boolean(busy) || statuses[problem.id] !== "pending"}
              className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-semibold flex items-center gap-1 disabled:opacity-40"
            >
              <SkipForward className="w-4 h-4" /> Skip
            </button>
            <button type="button" onClick={() => goTo(index + 1)} disabled={problems.length < 2} className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-semibold flex items-center gap-1 disabled:opacity-40">
              Next <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </section>

        <section className="flex-1 flex flex-col min-w-0">
          <div className={`flex items-center justify-between gap-2 px-4 py-2 border-b ${light ? "bg-slate-100 text-slate-800 border-slate-200" : "bg-slate-900 text-slate-100 border-slate-800"}`}>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              aria-label="Language"
              className={`rounded-md px-2 py-1 text-sm border ${light ? "bg-white border-slate-300" : "bg-slate-800 border-slate-700"}`}
            >
              {LANGUAGES.map((l) => (
                <option key={l.id} value={l.id}>{l.label}</option>
              ))}
            </select>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={resetCode}
                title="Put the starter code back"
                className={`h-8 px-2 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold ${light ? "hover:bg-slate-200" : "hover:bg-slate-800"}`}
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset code
              </button>
              <button
                type="button"
                onClick={() => setPrefs({ theme: light ? "dark" : "light" })}
                aria-label={light ? "Switch to dark theme" : "Switch to light theme"}
                title={light ? "Dark theme" : "Light theme"}
                className={`h-8 px-2 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold ${light ? "hover:bg-slate-200" : "hover:bg-slate-800"}`}
              >
                {light ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                {light ? "Dark" : "Light"}
              </button>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowSettings((v) => !v)}
                  aria-label="Editor settings"
                  aria-expanded={showSettings}
                  title="Editor settings"
                  className={`h-8 w-8 inline-flex items-center justify-center rounded-md ${showSettings ? (light ? "bg-slate-200" : "bg-slate-800") : ""} ${light ? "hover:bg-slate-200" : "hover:bg-slate-800"}`}
                >
                  <Settings className="w-4 h-4" />
                </button>
                {showSettings && <EditorSettings prefs={prefs} setPrefs={setPrefs} onClose={closeSettings} light={light} />}
              </div>
            </div>
          </div>
          <div className="flex-1 min-h-0">
            <Editor
              height="100%"
              path={`${problem.id}.${language}`}
              language={LANGUAGES.find((l) => l.id === language).monaco}
              value={code}
              onChange={setCode}
              theme={light ? "light" : "vs-dark"}
              options={editorOptions(prefs)}
            />
          </div>
          <div className="h-2/5 flex flex-col border-t border-slate-200 bg-white">
            <div className="flex items-center gap-2 px-4 py-2 border-b border-slate-100">
              <button type="button" onClick={run} disabled={Boolean(busy)} className="px-4 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-100 font-semibold text-sm flex items-center gap-1 disabled:opacity-50">
                {busy === "run" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />} Run
              </button>
              <button type="button" onClick={submit} disabled={Boolean(busy)} className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm flex items-center gap-1 disabled:opacity-50">
                {busy === "submit" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Submit
              </button>
              {problemBest && <span className="text-sm text-slate-500 ml-2">Best so far: {problemBest.passed}/{problemBest.total} tests</span>}
              {statuses[problem.id] === "skipped" && <span className="text-sm text-slate-500 ml-2">Skipped - you can still submit it.</span>}
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {error && <p className="text-sm text-red-600 mb-2">{error}</p>}
              <ResultsPanel result={result} />
            </div>
          </div>
        </section>
      </div>

      {confirm === "skip" && (
        <Dialog title="Skip this question?" confirmLabel="Skip question" onConfirm={skip} onCancel={() => setConfirm(null)}>
          <p>It will be marked as skipped. You can still come back to it and submit before the round ends.</p>
        </Dialog>
      )}
      {confirm === "end" && (
        <Dialog title="End the coding round?" confirmLabel="End round" danger onConfirm={finish} onCancel={() => setConfirm(null)}>
          <p>You&apos;ll see your report with the correct solutions. You can&apos;t change your answers afterwards.</p>
          {unsubmittedChanges.length > 0 && (
            <p className="text-amber-700">
              You have code you haven&apos;t submitted for {unsubmittedChanges.map((p) => `Q${problems.indexOf(p) + 1}`).join(", ")}. It won&apos;t count unless you submit it first.
            </p>
          )}
          {problems.some((p) => statuses[p.id] !== "submitted") && <p>Questions you haven&apos;t submitted will count as skipped.</p>}
        </Dialog>
      )}
      {leftFullScreen && (
        <div className="fixed inset-0 bg-slate-900/80 flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl p-8 max-w-sm text-center space-y-4">
            <h2 className="text-xl font-bold">You left full screen</h2>
            <p className="text-slate-600 text-sm">The timer is still running. Return to full screen to continue the round.</p>
            <button type="button" onClick={requestFullScreen} className="w-full bg-blue-600 hover:bg-blue-700 text-white py-2 rounded-lg font-semibold">
              Return to full screen
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default SecureCodingAssessment;
