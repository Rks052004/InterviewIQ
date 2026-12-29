const mongoose = require("mongoose");
const dotenv = require("dotenv");
const { ROUND_ORDER, LEGACY_ROUNDS } = require("./rounds");

dotenv.config({ override: true });

const uri = process.env.MONGODB_URI;
if (!uri) {
  throw new Error("MONGODB_URI is not set in server/.env");
}

mongoose
  .connect(uri)
  .then(() => console.log("Connected to MongoDB"))
  .catch((err) => console.error("MongoDB connection error:", err));

// Legacy transcript format (before per-question turns). Each doc holds the
// candidate's answer plus the AI's *next* question, so answers are not paired
// with the question they answered. No longer written - kept so reports can
// still be generated for interviews recorded in this format.
const chatSchema = new mongoose.Schema({
  name: { type: String, required: true },
  user_msg: { type: String, required: true },
  ai: { type: String, required: true },
  score: { type: Number },
  section: { type: String },
  duration: { type: Number, required: true },
  uuid: { type: String, required: true },
});
const Chat = mongoose.model("Chat", chatSchema);

// One document per question the interviewer asked, together with the
// candidate's answer to that exact question.
const interviewTurnSchema = new mongoose.Schema(
  {
    uuid: { type: String, required: true, index: true }, // candidate id
    name: { type: String },
    interviewId: { type: String, required: true, index: true }, // one interview attempt
    sequence: { type: Number, required: true }, // order the question was asked in
    questionId: { type: String, required: true }, // e.g. "technical-q2", "technical-q2-f1"
    questionText: { type: String, required: true },
    topic: { type: String, default: null }, // main question's topic from the plan (follow-ups inherit it)
    extraQuestion: { type: Boolean, default: false }, // added because the round's planned questions finished early (phase D)
    answerText: { type: String, default: "" },
    round: { type: String, required: true, enum: [...ROUND_ORDER, ...Object.keys(LEGACY_ROUNDS)] }, // legacy ids: older interviews
    questionType: { type: String, required: true, enum: ["main", "followup"] },
    parentQuestionId: { type: String, default: null }, // main question a follow-up belongs to
    askedAt: { type: Date, required: true },
    answeredAt: { type: Date, default: null },
    timeTakenSec: { type: Number, default: null },
    timeLimitSec: { type: Number, default: null }, // time allowed to answer
    timedOut: { type: Boolean, default: false },
    // Live judgement of the answer, used to decide the next question:
    // quality = complete | partial | vague | wrong | dont_know | off_topic | clarify | no_answer
    evaluation: {
      quality: { type: String, default: null },
      gap: { type: String, default: "" },
    },
    followupReason: { type: String, default: null }, // "probe" | "redirect" (follow-ups only)
    clarifications: { type: Number, default: 0 }, // times the candidate asked to repeat / explain it
    nextAction: { type: String, default: null }, // what the interviewer did next: followup | redirect | next_main
    // Latency of the interviewer's reply to this answer (Feature 3):
    // timings = server side { speedMode, serverMs, evalMs, ttsMs, ttsSegments, ttsCachedSegments }
    // clientTimings = browser side { perceivedMs, transcribeMs, transcribeRoundTripMs, messageRoundTripMs, replyToAudioMs, inputMode }
    timings: { type: mongoose.Schema.Types.Mixed, default: null },
    clientTimings: { type: mongoose.Schema.Types.Mixed, default: null },
    // AI tokens used since the previous saved turn, per model:
    // { "<model>": { calls, prompt, completion, total } } (question plan + answer checks)
    tokenUsage: { type: mongoose.Schema.Types.Mixed, default: null },
    // answered = candidate replied; timed_out = time ran out (answerText holds
    // whatever was captured); skipped = never answered (round switch / interview end)
    status: { type: String, required: true, enum: ["answered", "timed_out", "skipped"] },
  },
  { timestamps: true }
);
interviewTurnSchema.index({ interviewId: 1, sequence: 1 }, { unique: true });
const InterviewTurn = mongoose.model("InterviewTurn", interviewTurnSchema);

// One document per interview attempt (phase C): the resume profile, each
// round's start/end, its review (written in the background as soon as the
// round ends) and the note handed to the next round, and the final report.
// Unlike Report (latest report per candidate), earlier attempts are kept.
const interviewSchema = new mongoose.Schema(
  {
    interviewId: { type: String, required: true, unique: true },
    uuid: { type: String, required: true, index: true },
    name: { type: String },
    filename: { type: String },
    keySource: { type: String }, // "own" | "shared" - never the key itself
    startedAt: { type: Date },
    endedAt: { type: Date, default: null },
    profile: { type: mongoose.Schema.Types.Mixed, default: null },
    // { [round]: { startedAt, endedAt, handoff, review, reviewError } }
    rounds: { type: mongoose.Schema.Types.Mixed, default: {} },
    // Proctoring events (phase E): [{ type, at, interviewSec, round, durationSec? }]
    proctoring: { type: [mongoose.Schema.Types.Mixed], default: [] },
    report: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true, minimize: false }
);
const Interview = mongoose.model("Interview", interviewSchema);

const reportSchema = new mongoose.Schema({
  name: { type: String, required: true },
  uuid: { type: String, required: true },
  report: { type: Object, required: true },
  createdAt: { type: Date, default: Date.now },
});
const Report = mongoose.model("Report", reportSchema);

// One coding assessment attempt: the problems the candidate asked for (their
// own count and difficulties) and the best submission for each. Hidden tests
// and model solutions live only in coding/questions.js and solutions.js.
const codingProblemSchema = new mongoose.Schema(
  {
    questionId: { type: String, required: true },
    title: String,
    difficulty: String,
    timeLimitSec: Number,
    status: { type: String, enum: ["pending", "submitted", "skipped"], default: "pending" },
    language: { type: String, default: null },
    code: { type: String, default: "" },
    passed: { type: Number, default: 0 }, // tests passed by the best submission
    total: { type: Number, default: 0 },
    score: { type: Number, default: 0 }, // 0-100 = passed / total
    submissions: { type: Number, default: 0 },
    // Per-test outcome of the best submission, in test order (examples then
    // hidden): [{ passed, actual }] - shown in the report after the test.
    testResults: { type: [mongoose.Schema.Types.Mixed], default: [] },
    timeTakenSec: { type: Number, default: null },
    submittedAt: { type: Date, default: null },
  },
  { _id: false }
);

const codingSessionSchema = new mongoose.Schema({
  uuid: { type: String, required: true, index: true },
  sessionId: { type: String, required: true, unique: true },
  problems: [codingProblemSchema],
  startedAt: { type: Date, default: Date.now },
  deadlineAt: { type: Date, required: true }, // submissions after this are refused
  completedAt: { type: Date, default: null },
  codingScore: { type: Number, default: null }, // 0-100, average of the problem scores
});
const CodingSession = mongoose.model("CodingSession", codingSessionSchema);

module.exports = { Chat, InterviewTurn, Interview, Report, CodingSession };
