// Coding test results: the short summary while the test is running, and the
// full report once it has ended (every test's input, the candidate's output,
// and the model solution + explanation for problems not fully passed).
const { CodingSession } = require("../models");
const { QUESTIONS } = require("./questions");
const SOLUTIONS = require("./solutions");
const { LANGUAGES, displayInput, displayOutput, solutionCode } = require("./harness");

const questionById = new Map(QUESTIONS.map((q) => [q.id, q]));
const problemScore = (p) => (p.status === "submitted" ? p.score : 0);

// Average of the problem scores; problems not submitted count as 0.
const codingScoreOf = (problems) =>
  problems.length ? Math.round(problems.reduce((sum, p) => sum + problemScore(p), 0) / problems.length) : null;

function problemReport(p, reveal) {
  const q = questionById.get(p.questionId);
  const report = {
    questionId: p.questionId,
    title: p.title,
    difficulty: p.difficulty,
    status: p.status,
    language: p.language,
    passed: p.passed,
    total: p.total,
    score: problemScore(p),
    allPassed: p.status === "submitted" && p.total > 0 && p.passed === p.total,
    submissions: p.submissions,
    timeTakenSec: p.timeTakenSec,
    timeLimitSec: p.timeLimitSec,
    code: p.code,
  };
  if (!reveal || !q) return report;

  // Hidden tests are only revealed once the test is over.
  const tests = [...q.examples.map((t) => ({ ...t, kind: "example" })), ...q.hidden.map((t) => ({ ...t, kind: "hidden" }))];
  report.tests =
    p.status === "submitted"
      ? tests.map((t, i) => ({
          kind: t.kind,
          input: displayInput(q, t.input),
          expected: displayOutput(q, t.output),
          actual: p.testResults?.[i]?.actual ?? null,
          passed: Boolean(p.testResults?.[i]?.passed),
        }))
      : [];
  if (!report.allPassed) {
    const s = SOLUTIONS[q.id];
    report.solution = {
      explanation: s.explanation,
      complexity: s.complexity,
      language: p.language || "javascript",
      code: Object.fromEntries(LANGUAGES.map((l) => [l, solutionCode(q, l, s[l])])),
    };
  }
  return report;
}

function summarizeSession(session) {
  if (!session) return null;
  const completed = Boolean(session.completedAt);
  return {
    sessionId: session.sessionId,
    completed,
    startedAt: session.startedAt,
    completedAt: session.completedAt,
    codingScore: session.codingScore ?? codingScoreOf(session.problems),
    problems: session.problems.map((p) => problemReport(p, completed)),
  };
}

// The candidate's latest coding test, for the interview report. null if none.
async function getCodingSummary(uuid) {
  const session = await CodingSession.findOne({ uuid }).sort({ startedAt: -1 });
  return summarizeSession(session);
}

module.exports = { codingScoreOf, summarizeSession, getCodingSummary };
