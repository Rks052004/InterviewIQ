// REST API for the coding test (mounted at /api/coding).
//
//   GET  /options                      -> questions available per difficulty, time per difficulty
//   GET  /open/:uuid                   -> the candidate's unfinished test, if any
//   POST /session { uuid, difficulties: ["easy", "hard", ...] }
//                                      -> start a test with those questions (in that order);
//                                         an unfinished earlier test is ended first
//   POST /run    { sessionId, questionId, language, code }   -> example tests only
//   POST /submit { ..., timeTakenSec } -> all tests incl. hidden; the best submission is kept
//   POST /skip   { sessionId, questionId } -> mark skipped (it can still be submitted later)
//   POST /finish { sessionId }         -> end the test (any time) and get the full report
//   GET  /result/:uuid                 -> latest test: summary, or the full report once ended
const express = require("express");
const crypto = require("crypto");
const { CodingSession } = require("../models");
const { QUESTIONS, TIME_LIMIT_SEC } = require("./questions");
const { LANGUAGES, starterCode, displayInput, displayOutput } = require("./harness");
const { runTests, RunnerError } = require("./runner");
const { codingScoreOf, summarizeSession } = require("./summary");

const DIFFICULTIES = ["easy", "medium", "hard"];
const MAX_QUESTIONS = 10;
const DEADLINE_GRACE_SEC = 120;
const MAX_CODE_LENGTH = 50000;
const questionById = new Map(QUESTIONS.map((q) => [q.id, q]));
const poolSizes = () => Object.fromEntries(DIFFICULTIES.map((d) => [d, QUESTIONS.filter((q) => q.difficulty === d).length]));

// Database access in one place so tests can swap in an in-memory store.
const store = {
  findOpen: (uuid) => CodingSession.findOne({ uuid, completedAt: null }).sort({ startedAt: -1 }),
  findBySessionId: (sessionId) => CodingSession.findOne({ sessionId }),
  findLatest: (uuid) => CodingSession.findOne({ uuid }).sort({ startedAt: -1 }),
  create: (doc) => CodingSession.create(doc),
  save: (session) => session.save(),
};

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// One distinct random question for each requested difficulty, in order.
function pickQuestions(difficulties) {
  const pools = Object.fromEntries(DIFFICULTIES.map((d) => [d, shuffled(QUESTIONS.filter((q) => q.difficulty === d))]));
  return difficulties.map((d) => pools[d].pop());
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validateDifficulties(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_QUESTIONS) {
    throw new HttpError(400, `Choose between 1 and ${MAX_QUESTIONS} questions.`);
  }
  const difficulties = value.map((d) => String(d).toLowerCase());
  if (difficulties.some((d) => !DIFFICULTIES.includes(d))) throw new HttpError(400, "Each question must be easy, medium or hard.");
  const sizes = poolSizes();
  for (const d of DIFFICULTIES) {
    const wanted = difficulties.filter((x) => x === d).length;
    if (wanted > sizes[d]) throw new HttpError(400, `There are only ${sizes[d]} ${d} questions.`);
  }
  return difficulties;
}

// What the browser may see during the test: never hidden tests or solutions.
function publicProblem(problem) {
  const q = questionById.get(problem.questionId);
  return {
    id: q.id,
    title: q.title,
    difficulty: q.difficulty,
    topic: q.topic,
    description: q.description,
    constraints: q.constraints,
    examples: q.examples.map((e) => ({ input: displayInput(q, e.input), output: displayOutput(q, e.output) })),
    hiddenTestCount: q.hidden.length,
    starterCode: starterCode(q),
    timeLimitSec: problem.timeLimitSec,
    status: problem.status,
    language: problem.language,
    passed: problem.passed,
    total: problem.total,
    score: problem.score,
  };
}

const publicSession = (s) => ({
  sessionId: s.sessionId,
  startedAt: s.startedAt,
  deadlineAt: s.deadlineAt,
  completed: Boolean(s.completedAt),
  problems: s.problems.map(publicProblem),
});

const handle = (fn) => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
    if (err instanceof RunnerError) return res.status(502).json({ ok: false, error: err.message });
    console.error("Coding API error:", err);
    res.status(500).json({ ok: false, error: "Something went wrong. Please try again." });
  }
};

// Loads the session + problem for run/submit/skip and checks the input.
async function loadProblem(body, { needCode = true } = {}) {
  const { sessionId, questionId, language, code } = body || {};
  const session = sessionId ? await store.findBySessionId(sessionId) : null;
  if (!session) throw new HttpError(404, "Coding session not found.");
  const problem = session.problems.find((p) => p.questionId === questionId);
  if (!problem) throw new HttpError(404, "That question is not part of this coding session.");
  if (needCode) {
    if (!LANGUAGES.includes(language)) throw new HttpError(400, "Unsupported language.");
    if (typeof code !== "string" || !code.trim()) throw new HttpError(400, "Write some code first.");
    if (code.length > MAX_CODE_LENGTH) throw new HttpError(400, "The code is too long.");
  }
  return { session, problem, question: questionById.get(questionId) };
}

function assertOpen(session) {
  if (session.completedAt) throw new HttpError(409, "This coding test is already finished.");
  if (Date.now() > new Date(session.deadlineAt).getTime()) throw new HttpError(409, "Time for the coding test is over.");
}

// Ends a test: anything never submitted counts as skipped.
async function finishSession(session) {
  if (session.completedAt) return;
  for (const p of session.problems) if (p.status === "pending") p.status = "skipped";
  session.completedAt = new Date();
  session.codingScore = codingScoreOf(session.problems);
  await store.save(session);
}

// Example results can show inputs; hidden ones only pass/fail until the end.
const exampleResults = (question, results) =>
  results.slice(0, question.examples.length).map((r, i) => ({
    input: displayInput(question, question.examples[i].input),
    expected: displayOutput(question, question.examples[i].output),
    actual: r.actual,
    passed: r.passed,
  }));

const router = express.Router();

router.get("/options", handle(async () => ({
  ok: true,
  available: poolSizes(),
  timeLimitSec: TIME_LIMIT_SEC,
  maxQuestions: MAX_QUESTIONS,
  languages: LANGUAGES,
})));

router.get("/open/:uuid", handle(async (req) => {
  const session = await store.findOpen(req.params.uuid);
  const expired = session && Date.now() > new Date(session.deadlineAt).getTime();
  if (expired) await finishSession(session);
  return { ok: true, session: session && !expired ? publicSession(session) : null };
}));

router.post("/session", handle(async (req) => {
  const uuid = req.body?.uuid;
  if (!uuid) throw new HttpError(400, "uuid is required.");
  const difficulties = validateDifficulties(req.body?.difficulties);

  const previous = await store.findOpen(uuid);
  if (previous) await finishSession(previous);

  const questions = pickQuestions(difficulties);
  const totalSec = questions.reduce((sum, q) => sum + TIME_LIMIT_SEC[q.difficulty], 0);
  const now = Date.now();
  const session = await store.create({
    uuid,
    sessionId: crypto.randomUUID(),
    startedAt: new Date(now),
    deadlineAt: new Date(now + (totalSec + DEADLINE_GRACE_SEC) * 1000),
    problems: questions.map((q) => ({ questionId: q.id, title: q.title, difficulty: q.difficulty, timeLimitSec: TIME_LIMIT_SEC[q.difficulty] })),
  });
  return { ok: true, ...publicSession(session) };
}));

router.post("/run", handle(async (req) => {
  const { session, question } = await loadProblem(req.body);
  assertOpen(session);
  const run = await runTests({ question, language: req.body.language, code: req.body.code, tests: question.examples });
  return { ok: true, compileError: run.compileError, runtimeError: run.runtimeError, examples: exampleResults(question, run.results) };
}));

router.post("/submit", handle(async (req) => {
  const { session, problem, question } = await loadProblem(req.body);
  assertOpen(session);

  const tests = [...question.examples, ...question.hidden];
  const run = await runTests({ question, language: req.body.language, code: req.body.code, tests });
  const passed = run.results.filter((r) => r.passed).length;
  const total = tests.length;
  const score = Math.round((passed / total) * 100);

  // Keep the best submission (a later one wins a tie). A skipped question can
  // still be submitted - the candidate may come back to it.
  if (problem.status !== "submitted" || passed >= problem.passed) {
    Object.assign(problem, {
      status: "submitted",
      language: req.body.language,
      code: req.body.code,
      passed,
      total,
      score,
      testResults: run.results.map((r) => ({ passed: r.passed, actual: r.actual })),
      timeTakenSec: Number.isFinite(Number(req.body.timeTakenSec)) ? Math.round(Number(req.body.timeTakenSec)) : null,
      submittedAt: new Date(),
    });
  }
  problem.submissions += 1;
  if (typeof session.markModified === "function") session.markModified("problems");
  await store.save(session);

  const hidden = run.results.slice(question.examples.length);
  return {
    ok: true,
    compileError: run.compileError,
    runtimeError: run.runtimeError,
    examples: exampleResults(question, run.results),
    hidden: { passed: hidden.filter((r) => r.passed).length, total: hidden.length },
    passed,
    total,
    score,
    best: { passed: problem.passed, total: problem.total, score: problem.score },
  };
}));

router.post("/skip", handle(async (req) => {
  const { session, problem } = await loadProblem(req.body, { needCode: false });
  assertOpen(session);
  if (problem.status === "pending") {
    problem.status = "skipped";
    await store.save(session);
  }
  return { ok: true, status: problem.status };
}));

router.post("/finish", handle(async (req) => {
  const session = req.body?.sessionId ? await store.findBySessionId(req.body.sessionId) : null;
  if (!session) throw new HttpError(404, "Coding session not found.");
  await finishSession(session);
  return { ok: true, summary: summarizeSession(session) };
}));

router.get("/result/:uuid", handle(async (req) => {
  const session = await store.findLatest(req.params.uuid);
  if (!session) throw new HttpError(404, "No coding test found.");
  return { ok: true, summary: summarizeSession(session) };
}));

module.exports = router;
module.exports._store = store;
module.exports.pickQuestions = pickQuestions;
