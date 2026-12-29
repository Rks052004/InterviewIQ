// Single source of truth for interview rounds on the server.
// The client mirrors the ids in client/src/constants/rounds.js - keep the two
// in sync. Ids are lowercase and stable; labels are for display and speech.
//
// Per round:
//   mainQuestions  - how many planned main questions the round has
//   maxFollowups   - most cross-questions allowed on one main question
//   timeLimitSec   - time to answer a main question (follow-ups use
//                    FOLLOWUP_TIME_LIMIT_SEC)
//   fallbackQuestions - used if the AI can't produce a question plan
const ROUNDS = {
  // Technical skills and the resume's projects in one round (they overlapped
  // too much as two rounds).
  technical: {
    id: "technical",
    label: "Technical & Project",
    focus: "the technical skills listed in the resume (languages, frameworks, tools and core computer science fundamentals) AND the projects in the resume (their goals, the candidate's own role, design decisions, challenges faced and results) - mix the two, e.g. ask how a skill was used in a project",
    mainQuestions: 7,
    maxFollowups: 3,
    timeLimitSec: 120,
    fallbackQuestions: [
      "Which programming language are you most comfortable with, and why?",
      "Tell me about the project on your resume you are most proud of.",
      "What exactly was your own role in that project?",
      "What was the hardest technical problem in it, and how did you solve it?",
      "How would you find and fix a slow database query?",
      "How do you make sure your code works correctly before you ship it?",
      "If you built that project again today, what would you do differently?",
    ],
  },
  hr: {
    id: "hr",
    label: "HR",
    focus: "behaviour and motivation: teamwork, leadership, strengths and weaknesses, handling pressure and conflict, and career goals, based on the background in the resume. This is NOT a technical round: never ask how something was built, designed or implemented (code, architecture, databases, threads, APIs) - a project may only be the setting for a question about people, decisions or feelings",
    mainQuestions: 5,
    maxFollowups: 2,
    timeLimitSec: 90,
    fallbackQuestions: [
      "Tell me a little about yourself.",
      "Describe a time you disagreed with a teammate. How did you handle it?",
      "Tell me about a time you had to work under a tight deadline.",
      "What is one weakness you are working on?",
      "Where do you see yourself in the next few years?",
    ],
  },
};

const ROUND_ORDER = ["technical", "hr"];
// Rounds that no longer exist but may be in older saved interviews (the
// separate Project round was merged into "technical"). Kept so old records
// still load; a request for one is treated as its replacement.
const LEGACY_ROUNDS = { project: "technical" };
const DEFAULT_ROUND = "technical";
const FOLLOWUP_TIME_LIMIT_SEC = 60;
// Round timing. Each round has a fixed length - 15 minutes by default -
// counted from its first question, and it is ENFORCED:
//   - follow-ups and new questions are only asked while they fit
//   - when the time is up, the answer being given is cut off (the browser
//     sends it with roundTimeUp) and the interviewer closes the round:
//     "We're out of time for the ... round" -> the next round / goodbye
//   - when the planned questions finish early, EXTRA questions (new topics)
//     are added while another one still fits - at most MAX_EXTRA_QUESTIONS
// ROUND_TARGET_SEC in server/.env changes the length (e.g. short rounds for a
// demo); ROUND_HARD_MAX_SEC is accepted for older .env files but never lets a
// round run past its length by more than ROUND_GRACE_SEC.
const MAX_EXTRA_QUESTIONS = 3;
const ROUND_GRACE_SEC = 0;
const envSec = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};
const roundTargetSec = () => envSec("ROUND_TARGET_SEC", 15 * 60);
// ROUND_EXTRA_QUESTIONS=0 turns extra questions off (tests use it).
const maxExtraQuestions = () => Math.min(MAX_EXTRA_QUESTIONS * 2, envSec("ROUND_EXTRA_QUESTIONS", MAX_EXTRA_QUESTIONS));
const roundHardMaxSec = () => roundTargetSec() + Math.min(ROUND_GRACE_SEC, Math.max(0, envSec("ROUND_HARD_MAX_SEC", 0) - roundTargetSec()));
// The whole interview: one length per round (30 min by default); the
// browser's safety stop adds a little time for the last answer.
const interviewTargetSec = () => ROUND_ORDER.length * roundTargetSec();
const interviewHardMaxSec = () => ROUND_ORDER.length * roundHardMaxSec() + 120;

// Accepts any casing ("HR", "Project", "technical") and returns the canonical
// id, or null if the value isn't a known round.
function normalizeRound(value) {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(LEGACY_ROUNDS, key)) return LEGACY_ROUNDS[key];
  return Object.prototype.hasOwnProperty.call(ROUNDS, key) ? key : null;
}

module.exports = {
  ROUNDS, ROUND_ORDER, LEGACY_ROUNDS, DEFAULT_ROUND, FOLLOWUP_TIME_LIMIT_SEC, MAX_EXTRA_QUESTIONS, maxExtraQuestions,
  roundTargetSec, roundHardMaxSec, interviewTargetSec, interviewHardMaxSec, normalizeRound,
};
