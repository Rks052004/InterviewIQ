// Database test: runs real interview sessions against a throwaway in-memory
// MongoDB and checks what gets saved and read back.
//
//   cd server
//   npm install          (installs mongodb-memory-server, a dev dependency)
//   npm run test:db
//
// The first run downloads a MongoDB binary (~200 MB, cached afterwards).
// It never touches your real database or your server/.env - see SAFETY below.
// The AI (Groq) and the voice (Azure) are replaced by stand-ins, so no API
// keys are needed and nothing is billed.
const path = require("path");
const os = require("os");
const fs = require("fs");
const assert = require("assert");
const { MongoMemoryServer } = require("mongodb-memory-server");

const SERVER_DIR = path.join(__dirname, "..");
const passed = [];
const check = (name, fn) => Promise.resolve(fn()).then(() => passed.push(name));

(async () => {
  const mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri("interviewiq-test");

  // SAFETY: every server module calls dotenv.config({ override: true }),
  // which reads .env from the current folder and would replace this URI with
  // your real one. Run from an empty temp folder so no .env is found, and
  // stop at once if the URI isn't the local test database.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-dbtest-"));
  process.chdir(workDir);
  Object.assign(process.env, {
    MONGODB_URI: uri,
    GROQ_API_KEY: "gsk_" + "T".repeat(40), // never used: the AI is stubbed
    AZURE_SPEECH_KEY: "test",
    AZURE_SPEECH_REGION: "test",
    SPEED_OPTIMIZATIONS: "false", // no voice pre-generation (it would call Azure)
  });

  const mongoose = require("mongoose");
  const eng = require(path.join(SERVER_DIR, "chatEngine"));
  const { InterviewTurn, Interview, Chat, Report } = require(path.join(SERVER_DIR, "models"));
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(process.env.MONGODB_URI)) {
    throw new Error(`Refusing to run: MONGODB_URI is not the local test database (${process.env.MONGODB_URI}).`);
  }
  await mongoose.connection.asPromise();
  await InterviewTurn.init(); // build indexes (the unique one is tested below)

  // ---- stand-ins for the AI and the voice (the database is real) ----------
  eng._deps.readResumeText = async () => "Resume: React, Node.js, MongoDB. Project: InterviewIQ." + ' Built web apps with React, Node and MongoDB.'.repeat(8);
  eng._deps.speak = async (parts) => ({
    speechData: { audioFilePath: "test.wav", visemes: [{ visemeId: 1, audioOffset: 1000 }] },
    ttsMs: 1, segments: parts.length, cachedSegments: 0,
  });
  const evaluations = []; // queued answers from the "answer judge"
  let reviewCalls = 0; // per-question review calls (round reviews and report)
  eng._deps.completeJson = async (messages, apiKey, opts = {}) => {
    // Every call reports 100 prompt + 50 completion tokens, like Groq's `usage`.
    eng.addUsage(opts.usage, opts.model || "openai/gpt-oss-20b", { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 });
    const system = messages[0].content;
    if (system.includes("write job interview questions")) {
      return {
        technical: ["What is a React hook?", "How does Node.js handle many requests?", "When would you index a MongoDB field?", "What is a closure in JavaScript?", "How do you test an API?"],
        project: ["What problem does InterviewIQ solve?", "What was your role in InterviewIQ?", "What was the hardest bug?", "What would you change?"],
        hr: ["Tell me about yourself.", "Describe a team conflict.", "Where do you see yourself in five years?"],
      };
    }
    if (system.includes("feedback report")) {
      reviewCalls++;
      const ids = [...messages[1].content.matchAll(/"questionId": "([^"]+)"/g)].map((m) => m[1]);
      return { questions: ids.map((id) => ({ questionId: id, verdict: "partial", score: 6, whatWasWrong: ["Missed an example"], expectedAnswer: ["Point A", "Point B"], tip: "Add an example." })) };
    }
    if (messages[1].content.includes("feedback summary")) {
      return { overview: "Test overview.", strengths: ["Clear"], improvements: ["Examples"] };
    }
    const next = evaluations.shift();
    if (!next) throw new Error("Test bug: no evaluation queued for this answer.");
    return next;
  };
  const judged = (quality, followUp = "") => ({ quality, gap: quality === "complete" ? "" : "missing detail", acknowledgement: "Thanks for explaining that.", followUp, redirect: "", rephrased: "" });

  // ---- an older interview, then a new one for the same candidate ---------
  const old = new eng.InterviewSession({ uuid: "cand-1", name: "Asha", filename: "asha.pdf" });
  await old.enterRound("technical");
  evaluations.push(judged("complete"));
  await old.answer({ text: "An answer from the old interview" });
  await old.finish();
  await new Promise((r) => setTimeout(r, 20)); // the new interview starts later

  const s = new eng.InterviewSession({ uuid: "cand-1", name: "Asha", filename: "asha.pdf" });
  await s.enterRound("technical");
  await s.answer({ text: "Sorry, can you repeat the question?" }); // not an answer
  evaluations.push(judged("partial", "Which hook did you use most?"));
  await s.answer({ text: "Hooks let components keep state", clientDurationSec: 6 });
  evaluations.push(judged("partial", "This follow-up must not be asked"));
  await s.answer({ text: "useEffect mostly", timedOut: true }); // the follow-up timed out -> next main question
  // technical-q2 is now waiting; ending the interview saves it as skipped
  s.recordClientTimings({ questionId: "technical-q1", perceivedMs: 1234, inputMode: "voice" });
  s.recordProctorEvent({ type: "tab_hidden", durationSec: 12 }); // proctoring (phase E)
  s.recordProctorEvent({ type: "phone_detected" });
  await s.finish(); // ends the technical round -> reviewed in the background
  await s.settleReviews();
  await old.settleReviews();
  await new Promise((r) => setTimeout(r, 100)); // timings and the interview record are saved in the background

  const saved = await InterviewTurn.find({ interviewId: s.interviewId }).sort({ sequence: 1 }).lean();

  await check("each question is saved as its own record, in order", () => {
    assert.deepStrictEqual(saved.map((t) => t.questionId), ["technical-q1", "technical-q1-f1", "technical-q2"]);
    assert.deepStrictEqual(saved.map((t) => t.sequence), [1, 2, 3]);
  });

  await check("answers, status and follow-up links are stored", () => {
    const [q1, f1, q2] = saved;
    assert.strictEqual(q1.answerText, "Hooks let components keep state");
    assert.strictEqual(q1.status, "answered");
    assert.strictEqual(q1.questionType, "main");
    assert.strictEqual(q1.evaluation.quality, "partial");
    assert.strictEqual(q1.nextAction, "followup");
    assert.strictEqual(q1.timeLimitSec, 120);
    assert.strictEqual(f1.questionType, "followup");
    assert.strictEqual(f1.parentQuestionId, "technical-q1");
    assert.strictEqual(f1.status, "timed_out");
    assert.strictEqual(f1.timedOut, true);
    assert.strictEqual(f1.answerText, "useEffect mostly");
    assert.strictEqual(q2.status, "skipped");
    assert.strictEqual(q2.answerText, "");
  });

  await check("a repeat request is counted on the question, not saved as an answer", () => {
    assert.strictEqual(saved[0].clarifications, 1);
    assert.strictEqual(saved[1].clarifications, 0);
    assert.ok(!saved.some((t) => /repeat the question/i.test(t.answerText)));
  });

  await check("server and browser timings are saved on the turn", () => {
    assert.ok(saved[0].timings && saved[0].timings.serverMs >= 0);
    assert.strictEqual(saved[0].clientTimings.perceivedMs, 1234);
    assert.strictEqual(saved[0].clientTimings.inputMode, "voice");
  });

  await check("the transcript uses only the latest interview", async () => {
    const t = await eng.getTranscript("cand-1");
    assert.deepStrictEqual(t.map((x) => [x.questionId, x.answer, x.status]), [
      ["technical-q1", "Hooks let components keep state", "answered"],
      ["technical-q1-f1", "useEffect mostly", "timed_out"],
      ["technical-q2", "", "skipped"],
    ]);
  });

  await check("records saved before the clarifications field existed still load", async () => {
    await InterviewTurn.collection.insertOne({
      uuid: "old-cand", interviewId: "old-int", sequence: 1, questionId: "technical-q1", questionText: "Old question?",
      answerText: "old answer", round: "technical", questionType: "main", askedAt: new Date(), status: "answered",
    });
    const doc = await InterviewTurn.findOne({ interviewId: "old-int" });
    assert.strictEqual(doc.clarifications, 0);
  });

  await check("the same question can't be saved twice in one interview", async () => {
    const copy = { ...saved[0] };
    delete copy._id;
    await assert.rejects(InterviewTurn.create(copy), /duplicate key/);
  });

  await check("old-style chat records are still paired with their questions", async () => {
    await Chat.create([
      { name: "L", uuid: "legacy", user_msg: "hi", ai: "Tell me about X?", duration: 1 },
      { name: "L", uuid: "legacy", user_msg: "X is...", ai: "And Y?", duration: 2 },
    ]);
    const t = await eng.getTranscript("legacy");
    assert.deepStrictEqual(t.map((x) => [x.question, x.answer]), [[null, "hi"], ["Tell me about X?", "X is..."]]);
  });

  await check("AI token use is saved with the turns it belongs to", () => {
    // q1: question plan + answer check; f1: answer check; q2: skipped, no AI call
    const tokens = saved.map((t) => eng.totalTokens(t.tokenUsage));
    assert.deepStrictEqual(tokens, [300, 150, 0]);
    assert.strictEqual(saved[0].tokenUsage["openai/gpt-oss-20b"].calls, 2);
  });

  await check("the interview record keeps the profile, each round and its review", async () => {
    const rec = await Interview.findOne({ interviewId: s.interviewId }).lean();
    assert.ok(rec, "record saved");
    assert.strictEqual(rec.uuid, "cand-1"); assert.strictEqual(rec.keySource, "shared"); assert.ok(rec.startedAt);
    assert.ok(!JSON.stringify(rec).includes("gsk_"), "the API key is never stored");
    const tech = rec.rounds.technical;
    assert.ok(tech.startedAt && tech.endedAt, "round start and end saved");
    assert.ok(Array.isArray(tech.handoff.areasToProbe), "handoff note saved");
    assert.strictEqual(tech.review.questions.length, 3); // q1, its follow-up, q2 (skipped)
    assert.strictEqual(tech.review.questions[2].verdict, "not_answered");
    // the older attempt keeps its own record
    const oldRec = await Interview.findOne({ interviewId: old.interviewId }).lean();
    assert.strictEqual(oldRec.rounds.technical.review.questions.length, 2);
    assert.strictEqual(await Interview.countDocuments({ uuid: "cand-1" }), 2);
  });

  await check("the report is saved, read back, and replaced (one per candidate)", async () => {
    const reviewsBefore = reviewCalls;
    const first = await eng.generateReport("Asha", "cand-1", "gsk_" + "T".repeat(40));
    assert.strictEqual(reviewCalls, reviewsBefore, "saved round review reused, not redone");
    assert.ok(first.rounds.technical.summary, "round summary in the report");
    assert.strictEqual(first.questions.length, 3);
    assert.strictEqual(first.questions[2].verdict, "not_answered"); // the skipped question
    const stored = await eng.getReport("cand-1");
    assert.strictEqual(stored.report.overallScore, first.overallScore);
    await eng.generateReport("Asha", "cand-1", "gsk_" + "T".repeat(40));
    assert.strictEqual(await Report.countDocuments({ uuid: "cand-1" }), 1);
    const rec = await Interview.findOne({ interviewId: s.interviewId }).lean();
    assert.strictEqual(rec.report.overallScore, first.overallScore); assert.ok(rec.endedAt); // kept per attempt too
    // proctoring: events on the record, summary in the report
    assert.deepStrictEqual(rec.proctoring.map((e) => e.type), ["tab_hidden", "phone_detected"]);
    assert.strictEqual(first.proctoring.counts.tab_hidden, 1); assert.strictEqual(first.proctoring.tabHiddenSec, 12);
    assert.strictEqual(first.proctoring.counts.phone_detected, 1);
  });

  await check("the latency page shows tokens for the interview and its report", async () => {
    const summary = await eng.getLatencySummary({ uuid: "cand-1" });
    const latest = summary.find((i) => i.interviewId === s.interviewId);
    assert.ok(latest, "latest interview listed");
    assert.strictEqual(eng.totalTokens(latest.tokens.interview), 450);
    // report: round review (1 batch + round summary) + overview = 3 calls on the report model
    assert.strictEqual(latest.tokens.report["openai/gpt-oss-120b"].calls, 3);
    assert.strictEqual(latest.tokens.total, 450 + 450);
  });

  for (const name of passed) console.log(`PASS ${name}`);
  console.log(`\nALL ${passed.length} DATABASE TESTS PASSED`);
  await mongoose.disconnect();
  await mongo.stop();
  process.exit(0);
})().catch((err) => {
  for (const name of passed) console.log(`PASS ${name}`);
  console.error("\nFAIL", err);
  process.exit(1);
});
