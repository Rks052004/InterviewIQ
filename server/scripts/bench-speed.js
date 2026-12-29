// Simulated before/after benchmark of the server side of an interview turn.
// Run from server/:  node scripts/bench-speed.js
//
// Groq, Azure and MongoDB are replaced by stand-ins with FIXED delays, so the
// numbers show what the pipeline changes save - they are not real service
// speeds. For real numbers, run an interview in each mode and open
// GET /api/latency?format=text (see CLAUDE.md, "Measuring speed").
Object.assign(process.env, {
  GROQ_API_KEY: process.env.GROQ_API_KEY || "gsk_" + "S".repeat(40),
  AZURE_SPEECH_KEY: process.env.AZURE_SPEECH_KEY || "x",
  AZURE_SPEECH_REGION: process.env.AZURE_SPEECH_REGION || "x",
  MONGODB_URI: process.env.MONGODB_URI || "mongodb://127.0.0.1:1/bench",
});
require("mongoose").connect = async () => {}; // no database needed

const SCALE = 10; // run 10x faster than real time; results are reported in real-time seconds
const DELAY_MS = { plan: 1500, answerCheck: 900, answerCheckSmall: 800, speechBase: 250, speechPerWord: 40, candidateAnswer: 3000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms / SCALE));

const speech = require("../speech");
const engine = require("../chatEngine");
const speechDelay = (text) => DELAY_MS.speechBase + DELAY_MS.speechPerWord * text.split(/\s+/).length;
speech._deps.synthesizePcm = async (text) => { await sleep(speechDelay(text)); return { pcm: Buffer.alloc(3200), visemes: [], durationMs: 100 }; };
speech._deps.synthesizeFile = async (text) => { await sleep(speechDelay(text)); return { audioFilePath: "bench", visemes: [] }; };
engine._deps.speak = (parts) => speech.speak(parts);
engine._deps.readResumeText = async () => "resume";
engine._deps.saveTurn = async () => {};

let turn = 0;
engine._deps.completeJson = async (messages, apiKey, options) => {
  if (/write job interview questions/.test(messages[0].content)) {
    await sleep(DELAY_MS.plan);
    const make = (round, n) => Array.from({ length: n }, (_, i) => `Could you tell me about ${round} topic number ${i + 1} from your resume and how you used it in practice?`);
    return { technical: make("technical", 5), project: make("project", 4), hr: make("hr", 3) };
  }
  await sleep(options?.maxTokens ? DELAY_MS.answerCheckSmall : DELAY_MS.answerCheck);
  turn += 1;
  const probe = turn % 3 === 0; // every third answer gets a follow-up
  return {
    quality: probe ? "partial" : "complete",
    gap: "",
    acknowledgement: "Okay, thanks.",
    followUp: probe ? `What exactly was your own part in that, and what would you change about point ${turn}?` : "",
    redirect: "",
  };
};

const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sec = (ms) => `${(ms / 1000).toFixed(2)}s`;

async function run(mode) {
  process.env.SPEED_OPTIMIZATIONS = mode === "fast" ? "true" : "false";
  speech._memory.clear();
  turn = 0;
  const session = new engine.InterviewSession({ uuid: `bench-${mode}`, name: "Asha", filename: "bench.pdf" });
  let started = Date.now();
  let reply = await session.enterRound("technical");
  const firstQuestionMs = (Date.now() - started) * SCALE;
  const all = [];
  const nextMain = [];
  const followUps = [];
  while (!reply.interviewComplete) {
    await sleep(DELAY_MS.candidateAnswer);
    started = Date.now();
    reply = await session.answer({ text: "my answer" });
    const ms = (Date.now() - started) * SCALE;
    all.push(ms);
    (reply.question?.type === "followup" ? followUps : nextMain).push(ms);
  }
  return { mode, firstQuestionMs, turns: all.length, median: median(all), nextMain: median(nextMain), followUp: median(followUps) };
}

(async () => {
  const quiet = console.log;
  console.log = () => {}; // hide per-turn TIMING lines
  const rows = [await run("baseline"), await run("fast")];
  console.log = quiet;
  console.log("SIMULATED server time until the interviewer's reply is ready (stand-in delays, not real services)");
  console.log(`  planning ${sec(DELAY_MS.plan)}, answer check ${sec(DELAY_MS.answerCheck)} (${sec(DELAY_MS.answerCheckSmall)} with the smaller prompt), speech ${sec(DELAY_MS.speechBase)} + ${sec(DELAY_MS.speechPerWord)}/word, ${sec(DELAY_MS.candidateAnswer)} per answer\n`);
  console.log("mode      first question  per turn (median)  next main question  follow-up");
  for (const r of rows) {
    console.log(`${r.mode.padEnd(10)}${sec(r.firstQuestionMs).padEnd(16)}${sec(r.median).padEnd(19)}${sec(r.nextMain).padEnd(20)}${sec(r.followUp)}`);
  }
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
