import React, { useEffect, useState } from "react";
import axios from "axios";
import { useLocation } from "react-router-dom";
import TopBar from "./TopBar";
import completedImage from "../assets/completed.jpg";
import { SERVER_URL } from "../config";
import { groqKeyHeaders } from "../utils/groqKey";
import { ROUNDS, roundLabel } from "../constants/rounds";

const VERDICT_STYLE = {
  correct: { label: "Correct", color: "#15803d", bg: "#dcfce7" },
  partial: { label: "Partially correct", color: "#b45309", bg: "#fef3c7" },
  incorrect: { label: "Incorrect", color: "#b91c1c", bg: "#fee2e2" },
  not_answered: { label: "Not answered", color: "#475569", bg: "#e2e8f0" },
};

const needsImprovement = (q) => q.verdict !== "correct";

const ScoreBar = ({ label, value }) => (
  <div style={{ marginBottom: "14px" }}>
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "14px", fontWeight: 600, color: "#334155", marginBottom: "6px" }}>
      <span>{label}</span>
      <span>{value === null || value === undefined ? "—" : `${value}/100`}</span>
    </div>
    <div style={{ width: "100%", height: "10px", borderRadius: "999px", background: "#e2e8f0", overflow: "hidden" }}>
      <div style={{ width: `${value || 0}%`, height: "100%", background: "#2563eb", borderRadius: "999px" }} />
    </div>
  </div>
);

const Badge = ({ children, color, bg }) => (
  <span style={{ fontSize: "12px", fontWeight: 700, color, background: bg, padding: "2px 10px", borderRadius: "999px", whiteSpace: "nowrap" }}>
    {children}
  </span>
);

const BulletList = ({ title, items, color }) =>
  items?.length ? (
    <div style={{ marginTop: "12px" }}>
      <p style={{ fontSize: "13px", fontWeight: 700, color, marginBottom: "4px" }}>{title}</p>
      <ul style={{ margin: 0, paddingLeft: "20px", fontSize: "14px", color: "#334155", lineHeight: 1.6, listStyle: "disc" }}>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  ) : null;

const QuestionCard = ({ q, isFollowup, open, onToggle }) => {
  const v = VERDICT_STYLE[q.verdict] || VERDICT_STYLE.partial;
  return (
    <div
      className="report-question"
      style={{
        border: "1px solid #e2e8f0",
        borderLeft: `4px solid ${v.color}`,
        borderRadius: "12px",
        background: "#fff",
        marginTop: "10px",
        marginLeft: isFollowup ? "28px" : 0,
      }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        style={{ width: "100%", textAlign: "left", background: "none", border: "none", padding: "14px 16px", cursor: "pointer", display: "flex", gap: "12px", alignItems: "flex-start" }}
      >
        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center", marginBottom: "6px" }}>
            <Badge color={v.color} bg={v.bg}>{v.label}</Badge>
            {isFollowup && <Badge color="#4338ca" bg="#e0e7ff">Follow-up</Badge>}
            {q.timedOut && <Badge color="#9a3412" bg="#ffedd5">Time ran out</Badge>}
            {q.timeTakenSec !== null && q.timeLimitSec && (
              <span style={{ fontSize: "12px", color: "#64748b" }}>
                {Math.round(q.timeTakenSec)}s / {q.timeLimitSec}s
              </span>
            )}
          </div>
          <p style={{ fontSize: "15px", fontWeight: 600, color: "#0f172a", lineHeight: 1.45 }}>{q.question || "(question not recorded)"}</p>
        </div>
        <div style={{ textAlign: "right", minWidth: "54px" }}>
          <div style={{ fontSize: "18px", fontWeight: 800, color: v.color }}>{q.score}/10</div>
          <div style={{ fontSize: "12px", color: "#64748b" }}>{open ? "Hide" : "Details"}</div>
        </div>
      </button>

      {open && (
        <div style={{ padding: "0 16px 16px", borderTop: "1px solid #f1f5f9" }}>
          <div style={{ marginTop: "12px" }}>
            <p style={{ fontSize: "13px", fontWeight: 700, color: "#475569", marginBottom: "4px" }}>Your answer</p>
            <p style={{ fontSize: "14px", color: "#334155", lineHeight: 1.6, fontStyle: q.answer ? "normal" : "italic" }}>
              {q.answer || "No answer given."}
            </p>
          </div>
          <BulletList title="What was wrong or missing" items={q.whatWasWrong} color="#b91c1c" />
          <BulletList title="What a strong answer covers" items={q.expectedAnswer} color="#15803d" />
          {q.tip && (
            <p style={{ marginTop: "12px", fontSize: "14px", color: "#1e3a8a", background: "#eff6ff", padding: "8px 12px", borderRadius: "8px" }}>
              <strong>Tip:</strong> {q.tip}
            </p>
          )}
        </div>
      )}
    </div>
  );
};

const LANGUAGE_LABEL = { javascript: "JavaScript", java: "Java", c: "C", cpp: "C++" };
const DIFFICULTY_BADGE = {
  easy: { color: "#15803d", bg: "#dcfce7" },
  medium: { color: "#b45309", bg: "#fef3c7" },
  hard: { color: "#b91c1c", bg: "#fee2e2" },
};

// Proctoring during the interview (phase E): what was flagged, and when.
const PROCTOR_LABELS = {
  phone_detected: "Phone seen",
  tab_hidden: "Left the interview tab",
  window_blur: "Interview window lost focus",
  camera_unavailable: "Camera not available",
  detector_unavailable: "Phone detection couldn't run",
  unprofessional_answer: "Rude or unprofessional answer",
};
const clockText = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

const ProctoringSection = ({ proctoring }) => {
  const { counts = {}, events = [], tabHiddenSec = 0 } = proctoring;
  const chips = Object.entries(PROCTOR_LABELS).filter(([type]) => counts[type] > 0);
  return (
    <div data-testid="proctoring-section" style={{ marginTop: "28px", paddingTop: "20px", borderTop: "1px solid #e2e8f0" }}>
      <h2 style={{ fontSize: "18px", fontWeight: 700, color: "#0f172a", marginBottom: "10px" }}>Proctoring</h2>
      {!events.length ? (
        <p style={{ fontSize: "14px", color: "#15803d" }}>Nothing was flagged during the interview.</p>
      ) : (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "12px" }}>
            {chips.map(([type, label]) => (
              <Badge key={type} color="#92400e" bg="#fef3c7">{label} ×{counts[type]}</Badge>
            ))}
            {tabHiddenSec > 0 && <Badge color="#475569" bg="#e2e8f0">{tabHiddenSec} s away from the tab in total</Badge>}
          </div>
          <ul style={{ listStyle: "none", padding: 0, margin: 0, fontSize: "14px", color: "#334155" }}>
            {events.map((e, i) => (
              <li key={i} style={{ padding: "4px 0", borderBottom: "1px solid #f1f5f9" }}>
                <span style={{ fontVariantNumeric: "tabular-nums", color: "#64748b", marginRight: "10px" }}>{clockText(e.interviewSec)}</span>
                {PROCTOR_LABELS[e.type] || e.type}
                {e.durationSec !== undefined && ` (${e.durationSec} s)`}
                {e.round && <span style={{ color: "#94a3b8" }}> · {roundLabel(e.round)} round</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
};

// Results of the coding test taken before the interview.
const CodingSection = ({ coding }) => (
  <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: "16px", padding: "24px 28px", marginTop: "20px", boxShadow: "0 8px 24px rgba(15,23,42,0.06)" }}>
    <h2 style={{ fontSize: "18px", fontWeight: 700, color: "#0f172a", marginBottom: "16px" }}>Coding Test</h2>
    <ScoreBar label="Coding Score" value={coding.codingScore} />
    {coding.problems.map((p) => (
      <div key={p.questionId} className="report-question" style={{ borderTop: "1px solid #f1f5f9", padding: "12px 0" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontSize: "15px", fontWeight: 600, color: "#0f172a" }}>{p.title}</span>
            <Badge {...(DIFFICULTY_BADGE[p.difficulty] || DIFFICULTY_BADGE.easy)}>{p.difficulty}</Badge>
            {p.status === "submitted" && <span style={{ fontSize: "12px", color: "#64748b" }}>{LANGUAGE_LABEL[p.language] || p.language}</span>}
          </div>
          <div style={{ fontSize: "14px", fontWeight: 700, color: p.status !== "submitted" ? "#64748b" : p.passed === p.total ? "#15803d" : "#334155", whiteSpace: "nowrap" }}>
            {p.status === "submitted" ? `${p.passed}/${p.total} tests` : "Skipped"}
          </div>
        </div>
        {p.status === "submitted" && p.code && (
          <details style={{ marginTop: "8px" }}>
            <summary style={{ fontSize: "13px", color: "#2563eb", cursor: "pointer" }}>View submitted code</summary>
            <pre style={{ marginTop: "8px", background: "#0f172a", color: "#e2e8f0", padding: "12px", borderRadius: "8px", fontSize: "12px", overflowX: "auto", whiteSpace: "pre" }}>{p.code}</pre>
          </details>
        )}
        {p.solution && (
          <details style={{ marginTop: "8px" }}>
            <summary style={{ fontSize: "13px", color: "#15803d", cursor: "pointer" }}>Correct solution and explanation</summary>
            <pre style={{ marginTop: "8px", background: "#0f172a", color: "#e2e8f0", padding: "12px", borderRadius: "8px", fontSize: "12px", overflowX: "auto", whiteSpace: "pre" }}>
              {p.solution.code[p.solution.language] || p.solution.code.javascript}
            </pre>
            <p style={{ marginTop: "8px", fontSize: "14px", lineHeight: 1.6, color: "#334155" }}>{p.solution.explanation}</p>
            <p style={{ fontSize: "13px", color: "#64748b" }}>Complexity: {p.solution.complexity}</p>
          </details>
        )}
      </div>
    ))}
  </div>
);

// Main questions with their follow-ups, grouped by round.
function groupQuestions(questions) {
  const groups = [];
  const byMain = new Map();
  for (const q of questions) {
    const parent = q.type === "followup" ? byMain.get(q.parentQuestionId) : null;
    if (parent) parent.followups.push(q);
    else {
      const group = { main: q, followups: [] };
      groups.push(group);
      byMain.set(q.questionId, group);
    }
  }
  // "project" only appears in interviews from before it was merged into the technical round.
  const rounds = [...ROUNDS.map((r) => r.id), "project", null];
  return rounds
    .map((round) => ({ round, groups: groups.filter((g) => (g.main.round || null) === round) }))
    .filter((r) => r.groups.length);
}

const InterviewEnd = () => {
  const [updateStatus, setUpdateStatus] = useState({ loading: true, error: null });
  const [report, setReport] = useState(null);
  const [reportState, setReportState] = useState({ loading: true, error: null });
  const [onlyToImprove, setOnlyToImprove] = useState(true);
  const [openIds, setOpenIds] = useState(null); // null = default (open the ones to improve)
  const applicationUuid = localStorage.getItem("uuid");
  const location = useLocation();

  useEffect(() => {
    const updateInterviewStatus = async () => {
      if (!applicationUuid) {
        setUpdateStatus({ loading: false, error: "Application ID not found. Cannot update interview status." });
        return;
      }
      try {
        const response = await axios.put(`${SERVER_URL}/api/applications/${applicationUuid}/status`, {
          interviewStatus: "completed",
        });
        setUpdateStatus({ loading: false, error: null, data: response.data });
      } catch (error) {
        console.error("Failed to update interview status:", error);
        setUpdateStatus({ loading: false, error: error.response?.data?.message || "Failed to update interview status" });
      }
    };
    updateInterviewStatus();
  }, [applicationUuid]);

  useEffect(() => {
    // Right after ending the interview the report (or why it failed) is
    // already in the router state.
    if (location.state?.report) {
      setReport(location.state.report);
      setReportState({ loading: false, error: null });
      return;
    }

    const fetchReport = async () => {
      if (!applicationUuid) {
        setReportState({ loading: false, error: null });
        return;
      }
      try {
        const res = await axios.get(`${SERVER_URL}/api/report/${applicationUuid}`);
        if (res.data?.success) setReport(res.data.report);
        setReportState({ loading: false, error: null });
      } catch (error) {
        setReportState({ loading: false, error: location.state?.reportError || null });
      }
    };
    fetchReport();
  }, [applicationUuid, location.state]);

  const retryReport = async () => {
    setReportState({ loading: true, error: null });
    try {
      const res = await axios.post(
        `${SERVER_URL}/api/generate-report`,
        { uuid: applicationUuid, name: localStorage.getItem("name") },
        { headers: groqKeyHeaders() }
      );
      setReport(res.data.report);
      setOpenIds(null);
      setReportState({ loading: false, error: null });
    } catch (error) {
      setReportState({ loading: false, error: error.response?.data?.message || "We couldn't generate your report right now. Please try again." });
    }
  };

  const questions = Array.isArray(report?.questions) ? report.questions : null; // null = older report format
  const isOpen = (q) => (openIds ? openIds.has(q.questionId) : needsImprovement(q));
  const toggle = (q) => {
    const next = new Set(openIds || (questions || []).filter(needsImprovement).map((x) => x.questionId));
    if (next.has(q.questionId)) next.delete(q.questionId);
    else next.add(q.questionId);
    setOpenIds(next);
  };
  const printReport = () => {
    setOpenIds(new Set((questions || []).map((q) => q.questionId)));
    setOnlyToImprove(false);
    setTimeout(() => window.print(), 300);
  };

  const rounds = questions ? groupQuestions(questions) : [];
  const visibleRounds = rounds
    .map((r) => ({
      ...r,
      groups: onlyToImprove ? r.groups.filter((g) => [g.main, ...g.followups].some(needsImprovement)) : r.groups,
    }))
    .filter((r) => r.groups.length);
  const counts = report?.counts;

  return (
    <div style={{ display: "flex", minHeight: "100vh", background: "linear-gradient(180deg, #ffffff 0%, #eff6ff 100%)" }}>
      <style>{`@media print { .no-print { display: none !important; } body { background: #fff; } .report-question { break-inside: avoid; } }`}</style>
      <div className="no-print">
        <TopBar />
      </div>

      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", padding: "48px 20px", marginLeft: "80px" }}>
        <img
          className="no-print"
          src={completedImage}
          alt="Interview Completed"
          style={{ width: "40%", maxWidth: "260px", borderRadius: "16px", boxShadow: "0 12px 32px rgba(15,23,42,0.12)" }}
        />
        <h1 style={{ fontSize: "26px", fontWeight: "800", marginTop: "20px", color: "#0f172a" }}>Interview Complete!</h1>

        {updateStatus.error && (
          <div className="no-print" style={{ color: "#dc2626", marginTop: "16px", padding: "10px 16px", backgroundColor: "#fef2f2", borderRadius: "8px", fontSize: "14px" }}>
            {updateStatus.error}
          </div>
        )}

        <div style={{ width: "100%", maxWidth: "760px", marginTop: "28px" }}>
          {reportState.loading && <p style={{ textAlign: "center", color: "#64748b" }}>Generating your feedback report... this can take up to a minute.</p>}

          {!reportState.loading && !report && (
            <div style={{ textAlign: "center", background: "#fff", border: "1px solid #e2e8f0", borderRadius: "16px", padding: "24px" }}>
              <p style={{ color: "#334155", fontSize: "15px", marginBottom: "14px" }}>
                {reportState.error || "No feedback report is available for this session yet."}
              </p>
              {applicationUuid && (
                <button
                  type="button"
                  onClick={retryReport}
                  style={{ padding: "10px 18px", borderRadius: "8px", border: "none", background: "#2563eb", color: "#fff", fontWeight: 700, cursor: "pointer" }}
                >
                  {reportState.error ? "Try again" : "Generate report"}
                </button>
              )}
            </div>
          )}

          {!reportState.loading && report && (
            <>
              <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: "16px", padding: "28px", boxShadow: "0 8px 24px rgba(15,23,42,0.06)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px" }}>
                  <h2 style={{ fontSize: "18px", fontWeight: "700", color: "#0f172a" }}>Your Feedback Report</h2>
                  <button
                    type="button"
                    className="no-print"
                    onClick={printReport}
                    style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid #cbd5e1", background: "#fff", color: "#334155", fontWeight: 600, cursor: "pointer", fontSize: "13px" }}
                  >
                    Print / Save as PDF
                  </button>
                </div>

                <ScoreBar label="Overall Score" value={report.overallScore} />
                <ScoreBar label={`${roundLabel("technical")} Round`} value={report.technicalSkills} />
                {report.projectSkills !== null && report.projectSkills !== undefined && <ScoreBar label="Project Round" value={report.projectSkills} />}
                {questions && <ScoreBar label="HR Round" value={report.hrSkills} />}

                {counts && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "6px" }}>
                    <Badge {...VERDICT_STYLE.correct}>{counts.correct} correct</Badge>
                    <Badge {...VERDICT_STYLE.partial}>{counts.partial} partly correct</Badge>
                    <Badge {...VERDICT_STYLE.incorrect}>{counts.incorrect} incorrect</Badge>
                    <Badge {...VERDICT_STYLE.not_answered}>{counts.notAnswered} not answered</Badge>
                    {counts.timedOut > 0 && <Badge color="#9a3412" bg="#ffedd5">{counts.timedOut} ran out of time</Badge>}
                  </div>
                )}

                {report.overview && <p style={{ marginTop: "16px", fontSize: "14px", lineHeight: 1.6, color: "#334155" }}>{report.overview}</p>}
                <BulletList title="Strengths" items={report.strengths} color="#15803d" />
                <BulletList title="To improve" items={report.improvements} color="#b45309" />
              </div>

              {report.proctoring && <ProctoringSection proctoring={report.proctoring} />}
              {report.coding && <CodingSection coding={report.coding} />}

              {questions && (
                <div style={{ marginTop: "28px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
                    <h2 style={{ fontSize: "18px", fontWeight: 700, color: "#0f172a" }}>Question by question</h2>
                    <div className="no-print" role="group" aria-label="Filter questions" style={{ display: "flex", border: "1px solid #cbd5e1", borderRadius: "8px", overflow: "hidden" }}>
                      {[
                        [true, "Questions to improve"],
                        [false, "All questions"],
                      ].map(([value, label]) => (
                        <button
                          key={label}
                          type="button"
                          aria-pressed={onlyToImprove === value}
                          onClick={() => setOnlyToImprove(value)}
                          style={{
                            padding: "7px 12px",
                            fontSize: "13px",
                            fontWeight: 600,
                            border: "none",
                            cursor: "pointer",
                            background: onlyToImprove === value ? "#2563eb" : "#fff",
                            color: onlyToImprove === value ? "#fff" : "#334155",
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {visibleRounds.length === 0 && (
                    <p style={{ marginTop: "16px", color: "#15803d", fontSize: "14px" }}>
                      {questions.length ? "Every question was answered correctly - nothing to improve here!" : "No questions were asked in this interview."}
                    </p>
                  )}

                  {visibleRounds.map(({ round, groups }) => {
                    const scoreKey = { technical: "technicalSkills", project: "projectSkills", hr: "hrSkills" }[round];
                    return (
                      <section key={round || "other"} style={{ marginTop: "22px" }}>
                        <h3 style={{ fontSize: "15px", fontWeight: 700, color: "#1e3a8a", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                          {round ? `${roundLabel(round)} round` : "Interview"}
                          {scoreKey && report[scoreKey] !== null && report[scoreKey] !== undefined && (
                            <span style={{ color: "#64748b", fontWeight: 600, textTransform: "none", letterSpacing: 0 }}> · {report[scoreKey]}/100</span>
                          )}
                        </h3>
                        {round && report.rounds?.[round]?.summary && (
                          <p data-testid={`round-summary-${round}`} style={{ margin: "6px 0 10px", fontSize: "14px", color: "#334155", lineHeight: 1.5 }}>
                            {report.rounds[round].summary}
                          </p>
                        )}
                        {groups.map(({ main, followups }) => (
                          <div key={main.questionId}>
                            <QuestionCard q={main} open={isOpen(main)} onToggle={() => toggle(main)} />
                            {followups.map((f) => (
                              <QuestionCard key={f.questionId} q={f} isFollowup open={isOpen(f)} onToggle={() => toggle(f)} />
                            ))}
                          </div>
                        ))}
                      </section>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default InterviewEnd;
