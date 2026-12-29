const dotenv = require("dotenv");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { toFile } = require("groq-sdk");
const { PDFExtract } = require("pdf.js-extract");
const { ocrPdf } = require("./resumeOcr");
const { Chat, InterviewTurn, Interview, Report } = require("./models");
const {
    ROUNDS, ROUND_ORDER, DEFAULT_ROUND, FOLLOWUP_TIME_LIMIT_SEC, maxExtraQuestions,
    roundTargetSec, roundHardMaxSec, interviewTargetSec, interviewHardMaxSec, normalizeRound,
} = require("./rounds");
const { resolveKey, getGroqClient, forgetClient } = require("./groqKeys");
const { getCodingSummary } = require("./coding/summary");
const speech = require("./speech");
const { stripMarkdown, sanitizeForSpeech, isFast, speedMode, warm } = speech;

dotenv.config({ override: true });

const CHAT_MODEL = "openai/gpt-oss-20b";
const REPORT_MODEL = "openai/gpt-oss-120b";
const TRANSCRIBE_MODEL = "whisper-large-v3-turbo";
const INTERVIEWER_NAME = "Jeyachandran";

// Extra seconds on top of (question audio + time limit) before the server
// itself treats an answer as late: covers the silence detector, upload,
// transcription and network. The client's own timer is the main enforcer.
const ANSWER_GRACE_SEC = 15;

// ---- What the interviewer says --------------------------------------------
// Fixed lines are cached as audio (fast mode), so they cost no synthesis time.

// Used when the model's own acknowledgement is missing, judgemental or was
// just used - rotated so the candidate doesn't hear the same line each time.
const ACK_PHRASES = ["Okay, thanks.", "Got it.", "Alright.", "I see.", "Thank you.", "Okay."];
// After an empty or timed-out answer, or "I don't know".
const MOVE_ON_PHRASES = ["No problem, let's move on.", "That's okay, let's keep going.", "Alright, let's try the next one."];
const REPEAT_PHRASES = ["Sure, let me repeat that.", "Of course, here it is again."];
const REPHRASE_PHRASES = ["Sure, let me put it another way.", "Of course, let me say it differently."];
// Reactions when the model didn't write its own: a joke or nonsense answer,
// and a rude or unprofessional one. Then the question is asked once more.
const NONSENSE_PHRASES = ["Hmm, I don't think that's a serious answer.", "I'm not sure that really answers it."];
const CONDUCT_PHRASES = ["Let's keep this professional, please.", "Let's keep things respectful, please."];
const REASK_LEADS = ["Let me ask again.", "Let's try that once more.", "So, once more."];
// Round openers: when the interview starts, and when it moves to the round.
const ROUND_START_LINES = {
    technical: "Let's start with your technical skills and the projects on your resume.",
    hr: "Let's start with a few questions about you.",
};
const ROUND_MOVE_LINES = {
    technical: "Now let's move on to the technical and project round.",
    hr: "Now let's move on to the next round, the HR round.",
};
// Closing a round before the next one starts: its questions are done, or its
// time ran out. (The last round ends with the goodbye instead.)
const ROUND_DONE_LINES = {
    technical: "Okay, we're done with the technical and project round.",
    hr: "Okay, we're done with the HR round.",
};
const ROUND_TIMEOUT_LINES = {
    technical: "We're out of time for the technical and project round, so let's stop there.",
    hr: "We're out of time for the HR round, so let's stop there.",
};
const CANNED_PHRASES = new Set([
    ...ACK_PHRASES, ...MOVE_ON_PHRASES, ...REPEAT_PHRASES, ...REPHRASE_PHRASES, ...NONSENSE_PHRASES, ...CONDUCT_PHRASES,
    ...Object.values(ROUND_START_LINES), ...Object.values(ROUND_MOVE_LINES), ...Object.values(ROUND_DONE_LINES), ...Object.values(ROUND_TIMEOUT_LINES),
]);
let cannedWarmed = false;

// A candidate may ask for the question again (or for it to be explained)
// this many times per question; it doesn't use up the question.
const MAX_CLARIFICATIONS = 2;
// Rough time per question on top of its answer limit (interviewer speaking,
// transcription, reply), used to keep all main questions within the interview.
const QUESTION_OVERHEAD_SEC = 15;
// The browser's round clock may run a little ahead of ours: its "time is up"
// is accepted within this many seconds of the round's length.
const ROUND_TIME_UP_TOLERANCE_SEC = 20;
// A new main question is only started with at least this much of the round left.
const MIN_TIME_FOR_NEW_QUESTION_SEC = 60;

// "Could you repeat that?" and similar. Short utterances only, so an answer
// that merely contains these words is still judged as an answer.
const REPEAT_PATTERN = new RegExp([
    "\\b(can|could|would|will) you (please )?(repeat|say (that|it) again)",
    "\\brepeat (that|the question|please|again)\\b",
    "^\\s*(sorry,? |please )?repeat\\b",
    "\\bsay (that|it|the question) again\\b",
    "\\bcome again\\b", "\\bpardon\\b", "\\b(once more|one more time)\\b",
    "\\bdidn'?t (catch|hear|get) (that|it|you|the question)\\b",
    "\\b(couldn'?t|can'?t) (hear|catch)\\b",
].join("|"), "i");
function isRepeatRequest(text) {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    return words.length > 0 && words.length <= 14 && REPEAT_PATTERN.test(text);
}

// Acknowledgements must never tell the candidate how they did.
const JUDGEMENT_WORDS = /\b(correct|incorrect|right|wrong|great|excellent|perfect|good|nice|well done|exactly|brilliant|impressive|awesome|amazing|fantastic|spot on|not quite|mistake|accurate|wonderful)\b/i;
function isNeutralAck(text) {
    const words = String(text || "").split(/\s+/).filter(Boolean);
    return words.length > 0 && words.length <= 14 && !JUDGEMENT_WORDS.test(text) && !text.includes("?");
}

// First phrase from `list` not said in the last few turns.
function rotate(list, recent) {
    return list.find((p) => !recent.includes(p.toLowerCase())) || list[0];
}

const PUBLIC_DIR = path.join(__dirname, "public");
const UPLOADS_DIR = path.join(PUBLIC_DIR, "uploads");
const pdfExtract = new PDFExtract();


// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

// A short spoken line ("I see") followed by a question needs its full stop,
// or it reads (and is spoken) as one run-on sentence.
const endSentence = (text) => {
    const t = String(text || "").trim();
    return !t || /[.!?…:;]["'”’)\]]*$/.test(t) ? t : `${t}.`;
};
// "15 minutes" / "1 minute" (at least 1).
const minutesText = (sec) => {
    const min = Math.max(1, Math.round(sec / 60));
    return `${min} minute${min === 1 ? "" : "s"}`;
};
const joinSpoken = (...parts) => {
    const clean = parts.map((p) => stripMarkdown(p)).filter(Boolean);
    return clean.map((p, i) => (i < clean.length - 1 ? endSentence(p) : p)).join(" ");
};

// Time from question to answer. The client measures from when the avatar
// finished speaking, which is the fairer number, but it's only trusted when
// it's plausible against the server's own clock.
function computeTimeTaken(askedAt, answeredAt, clientDurationSec) {
    const serverSec = Math.max(0, (answeredAt - askedAt) / 1000);
    const clientSec = Number(clientDurationSec);
    const value = Number.isFinite(clientSec) && clientSec > 0 && clientSec <= serverSec + 5 ? clientSec : serverSec;
    return Math.round(value * 10) / 10;
}

// How long the question audio lasts: from the last viseme if we have TTS
// data, otherwise estimated at ~2.5 words per second.
function estimateSpeechSec(text, speechData) {
    const offsets = (speechData?.visemes || []).map((v) => Number(v.audioOffset) || 0);
    if (offsets.length) return Math.max(...offsets) / 1000 + 0.5;
    return String(text || "").split(/\s+/).filter(Boolean).length / 2.5;
}

// Parses a JSON object out of a model reply, tolerating stray text around it.
function parseJsonObject(text) {
    try {
        return JSON.parse(text);
    } catch {
        const match = String(text || "").match(/\{[\s\S]*\}/);
        if (!match) return null;
        try {
            return JSON.parse(match[0]);
        } catch {
            return null;
        }
    }
}


// ---------------------------------------------------------------------------
// Question plan and answer evaluation
// ---------------------------------------------------------------------------

// ---- Resume profile ---------------------------------------------------------
// One call at the start reads the resume into a small structured profile
// (skills, projects, experience, education, claims worth checking) and writes
// the first round's questions. Later rounds are planned when they start (see
// planRound), from the profile plus the topics already covered - never from
// the raw transcript. Anything the model gets wrong falls back to plain resume
// text and the backup questions, so the interview can't get stuck.

const PROFILE_LIMITS = { skills: 20, projects: 6, experience: 5, education: 3, claims: 8 };
const PROFILE_JSON_SHAPE = '{"skills": [{"name": "React", "evidence": "where it appears, e.g. InterviewIQ project"}], ' +
    '"projects": [{"name": "...", "summary": "what it does, one sentence", "tech": ["..."], "role": "what the candidate did"}], ' +
    '"experience": [{"title": "...", "org": "...", "summary": "one sentence"}], "education": ["degree, institute, year"], ' +
    '"claims": [{"claim": "a specific thing they say they built, used or achieved", "source": "project or job it comes from"}]}';

const clip = (value, max) => stripMarkdown(typeof value === "string" ? value : "").slice(0, max);
const clipList = (value, max) => (Array.isArray(value) ? value : []).slice(0, max);

// Keeps only well-formed, size-capped fields; null if nothing useful is left.
function cleanProfile(raw) {
    if (!raw || typeof raw !== "object") return null;
    const profile = {
        skills: clipList(raw.skills, PROFILE_LIMITS.skills)
            .map((s) => (typeof s === "string" ? { name: clip(s, 40), evidence: "" } : { name: clip(s?.name, 40), evidence: clip(s?.evidence, 120) }))
            .filter((s) => s.name),
        projects: clipList(raw.projects, PROFILE_LIMITS.projects)
            .map((p) => ({ name: clip(p?.name, 60), summary: clip(p?.summary, 200), tech: clipList(p?.tech, 8).map((t) => clip(t, 30)).filter(Boolean), role: clip(p?.role, 120) }))
            .filter((p) => p.name),
        experience: clipList(raw.experience, PROFILE_LIMITS.experience)
            .map((e) => ({ title: clip(e?.title, 60), org: clip(e?.org, 60), summary: clip(e?.summary, 200) }))
            .filter((e) => e.title || e.org),
        education: clipList(raw.education, PROFILE_LIMITS.education).map((e) => clip(typeof e === "string" ? e : [e?.degree, e?.institute, e?.year].filter(Boolean).join(", "), 120)).filter(Boolean),
        claims: clipList(raw.claims, PROFILE_LIMITS.claims)
            .map((c) => (typeof c === "string" ? { claim: clip(c, 160), source: "" } : { claim: clip(c?.claim, 160), source: clip(c?.source, 60) }))
            .filter((c) => c.claim),
    };
    return profile.skills.length || profile.projects.length || profile.experience.length ? profile : null;
}

// Questions from the model ([{ question, topic }] or plain strings), topped
// up from the round's backup list, without repeating anything already asked.
// Returns [{ text, topic }].
function toPlannedQuestions(round, fromModel, askedTexts = []) {
    const seen = new Set(askedTexts.map((t) => t.toLowerCase()));
    const out = [];
    const backups = ROUNDS[round].fallbackQuestions.map((q) => ({ question: q, topic: null }));
    for (const item of [...(Array.isArray(fromModel) ? fromModel : []), ...backups]) {
        const question = clip(typeof item === "string" ? item : item?.question || item?.text, 300);
        const topic = typeof item === "string" ? null : clip(item?.topic, 40) || null;
        const key = question.toLowerCase();
        if (question.length < 10 || seen.has(key)) continue;
        seen.add(key);
        out.push({ text: question, topic });
        if (out.length === ROUNDS[round].mainQuestions) break;
    }
    return out;
}

const QUESTION_RULES = [
    "Each question is one short spoken sentence of at most 25 words and asks exactly one thing. Plain text only - no markdown, numbering or symbols.",
    'Give each question a "topic" of 1-4 words (e.g. "React hooks", "InterviewIQ architecture", "teamwork"). Every question in the round covers a different topic.',
    "Only mention things that are actually in the resume or profile.",
];

// A resume counts as readable when its PDF has real text. Scanned resumes and
// many designed ones (e.g. Canva exports) have their text as pictures, which
// reads as (almost) nothing - the AI must then not be shown an empty resume,
// or it invents projects the candidate never did.
const MIN_RESUME_WORDS = 40;
function resumeWordCount(text) {
    return (String(text || "").match(/[A-Za-z]{2,}/g) || []).length;
}
function resumeIsReadable(text) {
    return resumeWordCount(text) >= MIN_RESUME_WORDS;
}
const NO_RESUME_NOTE = "The candidate's resume could not be read, so nothing is known about their background. Do not assume or mention any project, company, product, domain or technology they haven't named themselves in this interview. Ask general questions for this round; about projects, ask them to describe their own work first.";

// What the AI is told about the candidate: the profile, else the resume text,
// else that there is no resume.
function resumeBlock(profile, resumeText, max = 4000) {
    if (profile) return `Candidate profile:\n${JSON.stringify(profile)}`;
    if (resumeIsReadable(resumeText)) return `Resume:\n${String(resumeText).slice(0, max)}`;
    return NO_RESUME_NOTE;
}

// The profile and the first round's questions, in one call (one call instead
// of two keeps the start of the interview under the tokens-per-minute limit).
async function buildProfileAndPlan({ name, resumeText, round, apiKey, usage = null }) {
    if (!resumeIsReadable(resumeText)) {
        // Nothing to build a profile from: general questions for the round.
        return { profile: null, questions: await planRound({ round, name, profile: null, resumeText: "", apiKey, usage }) };
    }
    const n = ROUNDS[round].mainQuestions;
    let raw = null;
    try {
        raw = await deps.completeJson([
            { role: "system", content: "You read resumes and write job interview questions. You only respond with a JSON object." },
            {
                role: "user",
                content: [
                    `Read ${name}'s resume below and return JSON with two keys:`,
                    `"profile": ${PROFILE_JSON_SHAPE}`,
                    `"questions": ${n} main questions for the ${ROUNDS[round].label} round of a spoken job interview, as [{"question": "...", "topic": "..."}], asking about ${ROUNDS[round].focus}.`,
                    "Profile rules: facts only from the resume, short phrases, no guessing. Claims are concrete statements worth checking in an interview (for example \"used Kafka for order events\" or \"cut page load time by 40%\").",
                    ...QUESTION_RULES,
                    `Resume:\n${resumeText.slice(0, 6000)}`,
                ].join("\n"),
            },
        ], apiKey, { usage, maxTokens: 3000 });
    } catch (err) {
        // A bad or rate-limited key has to reach the candidate.
        if ([401, 403, 429].includes(err.status)) throw err;
        console.error("Resume profile failed, using resume text and backup questions:", err.message);
    }
    return {
        profile: cleanProfile(raw?.profile),
        questions: toPlannedQuestions(round, raw?.questions || raw?.[round]),
    };
}

// Main questions for a later round, written when that round is about to
// start. `covered` = [{ text, topic }] asked so far in the interview.
// `notes` = handoff text from earlier rounds (optional signals).
async function planRound({ round, name, profile, resumeText, covered = [], notes = "", apiKey, usage = null }) {
    const n = ROUNDS[round].mainQuestions;
    const askedTexts = covered.map((q) => q.text);
    let raw = null;
    try {
        raw = await deps.completeJson([
            { role: "system", content: "You write job interview questions. You only respond with a JSON object." },
            {
                role: "user",
                content: [
                    `Write ${n} main questions for the ${ROUNDS[round].label} round of a spoken job interview with ${name}, asking about ${ROUNDS[round].focus}.`,
                    'Return JSON exactly like: {"questions": [{"question": "...", "topic": "..."}]}.',
                    ...QUESTION_RULES,
                    covered.length
                        ? `Already asked in this interview - don't repeat these questions or topics:\n${covered.map((q) => `- ${q.topic ? `[${q.topic}] ` : ""}${q.text}`).join("\n")}`
                        : "",
                    resumeBlock(profile, resumeText),
                    notes,
                ].filter(Boolean).join("\n"),
            },
        ], apiKey, { usage, maxTokens: 1500 });
    } catch (err) {
        // Mid-interview: never stop the interview over planning - use backups.
        console.error(`Planning the ${round} round failed, using backup questions:`, err.message);
    }
    return toPlannedQuestions(round, raw?.questions || raw?.[round], askedTexts);
}

// One EXTRA main question for a round whose planned questions finished early
// (phase D): a topic not covered yet. Falls back to an unused backup question;
// null if there's nothing left to ask. Never throws.
async function planExtraQuestion({ round, name, profile, resumeText, covered = [], notes = "", apiKey, usage = null }) {
    const asked = new Set(covered.map((q) => String(q.text).toLowerCase()));
    let raw = null;
    try {
        raw = await deps.completeJson([
            { role: "system", content: "You write one more question for a job interview that is already under way. You only respond with a JSON object." },
            {
                role: "user",
                content: [
                    `The ${ROUNDS[round].label} round of ${name}'s spoken interview has time for one more main question, asking about ${ROUNDS[round].focus}.`,
                    'Return JSON exactly like: {"question": "...", "topic": "..."}.',
                    ...QUESTION_RULES,
                    "It must be on a topic that hasn't been covered yet.",
                    covered.length ? `Already asked or planned - don't repeat these questions or topics:\n${covered.map((q) => `- ${q.topic ? `[${q.topic}] ` : ""}${q.text}`).join("\n")}` : "",
                    resumeBlock(profile, resumeText),
                    notes,
                ].filter(Boolean).join("\n"),
            },
        ], apiKey, { usage, maxTokens: 800 });
    } catch (err) {
        console.error(`Extra ${round} question failed, trying a backup question:`, err.message);
    }
    const candidates = [raw, ...ROUNDS[round].fallbackQuestions.map((q) => ({ question: q, topic: null }))];
    for (const item of candidates) {
        const question = clip(typeof item === "string" ? item : item?.question || item?.text, 300);
        if (question.length < 10 || asked.has(question.toLowerCase())) continue;
        return { text: question, topic: typeof item === "string" ? null : clip(item?.topic, 40) || null, extra: true };
    }
    return null;
}

// The part of the profile the answer judge needs for this round (a few
// hundred tokens instead of the raw resume). Falls back to resume text.
function contextForRound(round, profile, resumeText) {
    if (!profile) {
        if (!resumeIsReadable(resumeText)) return NO_RESUME_NOTE;
        return `Resume (for context):\n${String(resumeText || "").slice(0, isFast() ? 1500 : 3000)}`;
    }
    const lines = [];
    const projects = profile.projects.map((p) => `- ${p.name}: ${p.summary}${p.tech.length ? ` (tech: ${p.tech.join(", ")})` : ""}${p.role ? ` - their role: ${p.role}` : ""}`);
    if (round === "technical") {
        lines.push(`Skills: ${profile.skills.map((s) => (s.evidence ? `${s.name} (${s.evidence})` : s.name)).join("; ") || "none listed"}`);
        if (projects.length) lines.push("Projects:", ...projects);
    } else if (round === "project") {
        lines.push("Projects:", ...(projects.length ? projects : ["- none listed"]));
        lines.push(`Skills: ${profile.skills.map((s) => s.name).join(", ") || "none listed"}`);
    } else {
        if (profile.experience.length) lines.push("Experience:", ...profile.experience.map((e) => `- ${[e.title, e.org].filter(Boolean).join(" at ")}: ${e.summary}`));
        if (profile.education.length) lines.push(`Education: ${profile.education.join("; ")}`);
        if (profile.projects.length) lines.push(`Projects: ${profile.projects.map((p) => p.name).join(", ")}`);
    }
    if (profile.claims.length) lines.push("Claims from the resume worth checking:", ...profile.claims.map((c) => `- ${c.claim}${c.source ? ` (${c.source})` : ""}`));
    return `Candidate profile (from the resume):\n${lines.join("\n")}`;
}

const QUALITIES = ["complete", "partial", "vague", "wrong", "dont_know", "off_topic", "clarify", "nonsense", "inappropriate"];

const endsWithQuestion = (text) => /\?["'”’)]*$/.test(text);

// Judges one answer and drafts what the interviewer could say next, like a
// real interviewer who listens: a cross-question on something the candidate
// actually said (or on a contradiction), a reaction to a joke / nonsense /
// rude answer, and - for when the session moves on - a bridge to the next
// planned question, reworded so it flows from the conversation. The
// session's rules (decideNext) - not the model - decide what is used.
//   thread       - this question's exchanges so far [{ question, answer }]
//   earlier      - earlier exchanges in this interview [{ question, answer }]
//   nextQuestion - the next planned main question { text, topic } (or null)
//   recentAcks   - the interviewer's last few lines (not to reuse)
//   context      - the candidate profile slice for this round (contextForRound)
async function evaluateAnswer({ round, context, thread, earlier = [], question, answer, timedOut, nextQuestion = null, apiKey, recentAcks = [], usage = null }) {
    const r = ROUNDS[round];
    const system = [
        `You are a sharp but friendly human interviewer running a spoken job interview (${r.label} round). You listen closely to what the candidate says and react to it the way a real interviewer would - this must feel like a conversation, not a questionnaire.`,
        "Judge the candidate's latest answer and draft what you might say next. Return ONLY a JSON object with these keys:",
        '- "quality": one of "complete" (correct and reasonably full), "partial" (right track but missing important points), "vague" (too general, no specifics), "wrong" (mostly incorrect), "dont_know" (they say they don\'t know or can\'t answer), "off_topic" (a real answer, but to a different question), "clarify" (instead of answering, they ask what the question means, ask you to explain or rephrase it, or say they didn\'t understand it), "nonsense" (a joke, gibberish, random words, or clearly not a serious attempt), "inappropriate" (rude, abusive, offensive or unprofessional).',
        '- "gap": one short sentence on what was missing or wrong; empty string if the answer was complete or quality is "clarify".',
        '- "contradiction": if the answer clearly contradicts the resume/profile or something the candidate said earlier in this interview, one short sentence saying what conflicts with what (e.g. "Says he never used SQL, but the resume lists MySQL for the voting system."). Otherwise an empty string. Don\'t invent conflicts.',
        '- "acknowledgement": a short, warm, neutral spoken reaction (at most 12 words) that shows you listened by naming something specific they said, e.g. "So you handled the deployment yourself." or "Interesting, you went with Redis there." ' +
            'It must NOT say or hint whether the answer was right, good or complete: no praise (great, excellent, perfect, good, nice), no correction and never the answer. No question marks. ' +
            (recentAcks.length ? `Don't reuse or closely copy these recent lines: ${recentAcks.map((a) => JSON.stringify(a)).join(", ")}. ` : "") +
            'For "dont_know" use something kind like "That\'s okay." Empty string for "clarify", "nonsense" and "inappropriate".',
        '- "followUp": one short spoken cross-question (at most 25 words) built on a SPECIFIC detail from what the candidate just said - a tool, decision, number or claim they mentioned - for example "You said you cached the results - how did you decide when to invalidate them?". ' +
            'If there is a contradiction, politely challenge it instead (e.g. "Earlier you said you used MySQL, but now you say you never used SQL - can you clear that up?"). If the answer was weak, probe the gap; if it was strong, go one level deeper. ' +
            'Ask exactly one thing, end with a question mark, and never repeat an earlier question. Empty string if there is nothing sensible to ask.',
        '- "dig": true if their answer opened an interesting thread a real interviewer would want to pull on (even if the answer was complete), otherwise false.',
        '- "redirect": only when quality is "off_topic": one short sentence politely asking them to come back to the question, restating it briefly. Otherwise an empty string.',
        '- "rephrased": only when quality is "clarify": the same question said again in simpler, clearer words (at most 30 words), without giving away the answer. Otherwise an empty string.',
        '- "reaction": only when quality is "nonsense" or "inappropriate": one short natural sentence reacting like a real interviewer (at most 20 words), calm and professional - e.g. "Ha, I don\'t think that\'s quite a serious answer." or "Let\'s keep this professional, please." No question mark. Otherwise an empty string.',
        nextQuestion
            ? '- "bridge": a short spoken transition (at most 20 words, no question mark) to use if the interview moves on to the next question, linking something the candidate said to the next topic, e.g. "Since you brought up your college project, let\'s stay on teamwork for a moment." Empty string if there is no natural link. No praise. ' +
              '"nextQuestion": the next planned question (given below) reworded so it follows naturally from the conversation - same topic and same intent, may refer to what they said, one question, at most 30 words, ending with a question mark. Empty string to keep it as written.'
            : "",
        "Use plain spoken English: no markdown, lists or symbols.",
        round === "hr" ? "This is the HR round: keep any follow-up gentle and about their own experiences, decisions and how they worked with people - never about how something was built or implemented technically." : "",
    ].filter(Boolean).join("\n");

    const history = (list) => list.map((t) => `Interviewer: ${t.question}\nCandidate: ${t.answer || "(no answer)"}`).join("\n");
    const user = [
        context || "(no resume details)",
        earlier.length ? `Earlier in this interview:\n${history(earlier)}` : "",
        `Earlier on this question:\n${thread.length ? history(thread) : "(none)"}`,
        `Latest question: ${question}`,
        `Candidate's answer: ${answer}`,
        timedOut ? "(The answer was cut off because the time ran out.)" : "",
        nextQuestion ? `Next planned question (topic: ${nextQuestion.topic || "general"}): ${nextQuestion.text}` : "",
    ].filter(Boolean).join("\n\n");

    const raw = await deps.completeJson([
        { role: "system", content: system },
        { role: "user", content: user },
    ], apiKey, { usage, ...(isFast() ? { maxTokens: 1400 } : {}) });

    const quality = QUALITIES.includes(raw?.quality) ? raw.quality : "partial";
    const clean = (value, maxWords) => {
        const words = stripMarkdown(value).split(" ").filter(Boolean);
        return words.length > maxWords ? "" : words.join(" "); // over-long drafts are dropped, not cut
    };
    const ack = clean(raw?.acknowledgement, 14);
    // Must actually be a question ("Let's focus on X." left the candidate guessing).
    const followUp = clean(raw?.followUp, 35);
    const bridge = nextQuestion ? clean(raw?.bridge, 22) : "";
    const nextText = nextQuestion ? clean(raw?.nextQuestion, 40) : "";
    const reaction = ["nonsense", "inappropriate"].includes(quality) ? clean(raw?.reaction, 24) : "";
    return {
        quality,
        gap: quality === "clarify" ? "" : stripMarkdown(raw?.gap).slice(0, 300),
        contradiction: stripMarkdown(raw?.contradiction).slice(0, 300),
        // A judgemental one is dropped; the session then uses a neutral fixed line.
        acknowledgement: isNeutralAck(ack) ? ack : "",
        followUp: endsWithQuestion(followUp) ? followUp : "",
        dig: raw?.dig === true,
        redirect: quality === "off_topic" ? clean(raw?.redirect, 40) : "",
        rephrased: quality === "clarify" ? clean(raw?.rephrased, 40) : "",
        reaction: reaction && !reaction.includes("?") ? reaction : "",
        bridge: bridge && !bridge.includes("?") && !JUDGEMENT_WORDS.test(bridge) ? bridge : "",
        nextQuestion: endsWithQuestion(nextText) ? nextText : "",
    };
}


// ---------------------------------------------------------------------------
// External services (grouped in `deps` so tests can replace them)
// ---------------------------------------------------------------------------

// The resume's text: the PDF's own text, or - for a resume that is a picture
// (scan / image export) - text read from its images with OCR.
async function readResumeText(filename) {
    if (!filename) throw new Error("Resume filename is required but was not provided.");
    // basename() stops a client-supplied "../" from reading outside uploads/.
    const resumePath = path.join(UPLOADS_DIR, path.basename(filename));
    if (!fs.existsSync(resumePath)) throw new Error(`Your resume (${path.basename(filename)}) is no longer on the server - old uploads are deleted after a few days. Please upload your resume again.`);

    const data = await new Promise((resolve, reject) =>
        pdfExtract.extractBuffer(fs.readFileSync(resumePath), {}, (err, out) => (err ? reject(err) : resolve(out)))
    );
    // Every page, not just the first one.
    const text = data.pages
        .map((page) => page.content.map((item) => item.str).join(" "))
        .join("\n")
        .replace(/[ \t]+/g, " ")
        .trim();
    if (resumeWordCount(text) >= MIN_RESUME_WORDS) return text;

    const ocrText = await ocrPdf(resumePath);
    return resumeWordCount(ocrText) > resumeWordCount(text) ? ocrText : text;
}

// ---- Token usage ------------------------------------------------------------
// A usage record is { [model]: { calls, prompt, completion, total } }. Groq's
// free tier limits tokens per minute and per day for each model, so these
// numbers show how many interviews a key can handle.

function addUsage(target, model, usage) {
    if (!target || !usage) return;
    const entry = (target[model] = target[model] || { calls: 0, prompt: 0, completion: 0, total: 0 });
    entry.calls += 1;
    entry.prompt += Number(usage.prompt_tokens) || 0;
    entry.completion += Number(usage.completion_tokens) || 0;
    entry.total += Number(usage.total_tokens) || (Number(usage.prompt_tokens) || 0) + (Number(usage.completion_tokens) || 0);
}

function mergeUsage(target, source) {
    for (const [model, u] of Object.entries(source || {})) {
        const entry = (target[model] = target[model] || { calls: 0, prompt: 0, completion: 0, total: 0 });
        for (const k of ["calls", "prompt", "completion", "total"]) entry[k] += Number(u?.[k]) || 0;
    }
    return target;
}

const totalTokens = (usage) => Object.values(usage || {}).reduce((sum, u) => sum + (Number(u.total) || 0), 0);

// How long Groq asks us to wait after a 429, in ms (clamped to 2-65 s).
function rateLimitWaitMs(err) {
    const headers = err?.headers || {};
    const ms = Number(headers["retry-after-ms"]);
    const sec = Number(headers["retry-after"]);
    const wait = Number.isFinite(ms) && ms > 0 ? ms : Number.isFinite(sec) && sec > 0 ? sec * 1000 : 20000;
    return Math.min(65000, Math.max(2000, wait));
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One JSON-mode chat call. gpt-oss models get a reasoning effort (low by
// default, to keep turns fast); if Groq rejects those options (400) it
// retries once without them.
//   usage          - a usage record to add this call's tokens to
//   rateLimitWaits - how many times to wait out a 429 (rate limit) and try
//                    again. Only for work the candidate is waiting on anyway
//                    (the report); live turns fail fast instead.
async function completeJson(messages, apiKey, { model = CHAT_MODEL, maxTokens, reasoningEffort = "low", temperature = 0.4, usage = null, rateLimitWaits = 0 } = {}) {
    const client = getGroqClient(apiKey);
    const base = { model, messages, temperature, ...(maxTokens ? { max_tokens: maxTokens } : {}) };
    const extras = { response_format: { type: "json_object" } };
    if (model.startsWith("openai/gpt-oss")) extras.reasoning_effort = reasoningEffort;

    const create = async (body) => {
        for (let waitsLeft = rateLimitWaits; ; waitsLeft--) {
            try {
                return await client.chat.completions.create(body);
            } catch (err) {
                if (err.status !== 429 || waitsLeft <= 0) throw err;
                const waitMs = rateLimitWaitMs(err);
                console.warn(`Groq rate limit on ${model}; waiting ${Math.round(waitMs / 1000)}s before retrying (${waitsLeft} left).`);
                await sleep(waitMs);
            }
        }
    };

    let completion;
    try {
        completion = await create({ ...base, ...extras });
    } catch (err) {
        if (err.status !== 400) throw err;
        completion = await create(base);
    }
    addUsage(usage, model, completion?.usage);
    const content = completion?.choices?.[0]?.message?.content;
    const parsed = parseJsonObject(content);
    if (!parsed) throw new Error("The language model did not return valid JSON.");
    return parsed;
}

// Speech-to-text for one recorded answer (runs on the server so the Groq key
// never has to be in the browser).
async function transcribeAudio(buffer, fileName, mimeType, apiKey) {
    const file = await toFile(buffer, fileName || "answer.webm", { type: mimeType || "audio/webm" });
    const result = await getGroqClient(apiKey).audio.transcriptions.create({
        file,
        model: TRANSCRIBE_MODEL,
        language: "en",
    });
    return (result?.text || "").trim();
}

const deps = {
    readResumeText,
    completeJson,
    transcribeAudio,
    speak: (parts) => speech.speak(parts),
    speakStream: (parts, emit) => speech.speakStream(parts, emit),
    saveMp3: (mp3) => speech.saveMp3(mp3),
    saveTurn: (doc) => InterviewTurn.create(doc),
    // The per-interview record (phase C). `fields` is a $set (dotted paths ok).
    saveInterview: (interviewId, fields) => Interview.updateOne({ interviewId }, { $set: fields }, { upsert: true }),
    loadInterview: (interviewId) => Interview.findOne({ interviewId }).lean(),
    now: () => Date.now(), // the clock for round timing (tests replace it)
    saveClientTimings: (filter, clientTimings) => InterviewTurn.updateOne(filter, { $set: { clientTimings } }),
};


// ---------------------------------------------------------------------------
// Interview session - one per candidate (keyed by uuid in server.js)
// ---------------------------------------------------------------------------
//
// Flow of one turn:
//   answer arrives -> evaluateAnswer() judges it -> decideNext() applies the
//   rules below -> the interviewer asks a follow-up, re-asks (redirect), or
//   moves to the next planned main question / next round / end.
//
// Cross-questioning rules (decideNext) - a conversation, not a questionnaire:
//   - no answer, "I don't know", or time ran out  -> next main question
//   - joke / nonsense / rude answer -> react ("Let's keep this professional")
//     and ask the question once more, then move on; rude ones are flagged
//   - follow-up budget for this main question used -> next main question
//     (budget = ROUNDS[round].maxFollowups; a redirect also uses it)
//   - off topic   -> ask them once to come back to the question, then move on
//   - contradiction with the resume or an earlier answer -> cross-question it
//   - complete    -> one deeper follow-up; more only if the answer opened an
//     interesting thread ("dig")
//   - partial / vague / wrong -> follow up on the gap
//   - a follow-up is only asked if the model drafted one, built on something
//     the candidate actually said
//   - follow-ups may use the time of later planned questions (they're
//     skipped); time is kept for one more main question
// Moving on: the answer check also writes a bridge ("Since you mentioned X,
// let's talk about Y") and rewords the next planned question so it follows
// from the conversation.

class InterviewSession {
    constructor({ uuid, name, filename, groqApiKey = null }) {
        this.setApiKey(groqApiKey); // throws if there's no usable key
        this.uuid = uuid;
        this.name = name || "the candidate";
        this.filename = filename;
        this.interviewId = crypto.randomUUID();

        this.resumeText = null;
        this.profile = null;       // structured resume profile (cleanProfile), or null
        // Main questions per round, [{ text, topic }]; a round is planned when
        // it's about to start (null until then). null = interview not started.
        this.plan = null;
        this.planning = {};        // round -> promise of its planned questions
        this.planIndex = Object.fromEntries(ROUND_ORDER.map((r) => [r, 0]));
        this.timeUp = {};          // { [round]: true } once the browser said the round's time is up
        this.asked = [];           // main questions asked so far: [{ round, text, topic }]
        this.round = null;
        this.currentMain = null;   // { id, text, topic, followups, redirected }
        this.thread = [];          // Q&A so far on the current main question
        this.pending = null;       // question asked, still waiting for its answer
        this.lastReply = null;     // repeated if the client re-inits
        this.sequence = 0;
        this.startedAt = null;     // when the first question was asked
        this.recentLines = [];     // last few acknowledgements (lowercase), to avoid repeats
        this.unsavedUsage = {};    // AI tokens used since the last saved turn (saved with the next one)
        this.turns = [];           // saved turn documents, in order (for the round reviews)
        this.notes = [];           // live judgement per answer: [{ round, questionId, topic, question, quality, gap }]
        this.roundState = {};      // round -> { startedAt, endedAt }
        this.reviews = {};         // round -> promise of its review (null if it failed)
        this.extraCount = {};      // round -> extra questions added (phase D)
        this.proctoring = [];      // proctoring events (phase E): [{ type, at, interviewSec, round, durationSec? }]
        // Streaming speech: set by server.js from the connected browser.
        this.clientStreaming = false; // the browser can play streamed MP3 (MediaSource)
        this.speechSink = null;       // (event) => sends a speech chunk to the browser
        this.extraPlanning = {};   // round -> promise of the next extra question
        this.completed = false;    // interviewer has said goodbye
        this.finished = false;     // session closed (report requested)

        // Every operation runs through this queue, so an answer and a round
        // switch arriving close together can't interleave.
        this.queue = Promise.resolve();
        this.touch();

        if (isFast() && !cannedWarmed) {
            cannedWarmed = true;
            for (const phrase of CANNED_PHRASES) {
                warm(phrase, { persist: true });
                if (speech.streamingTtsEnabled()) warm(phrase, { persist: true, format: "mp3" });
            }
        }
    }

    // The candidate's own Groq key, or the shared key when they didn't give one.
    // Kept only in memory for the life of the session.
    setApiKey(groqApiKey) {
        const key = resolveKey(groqApiKey);
        if (this.apiKey && this.apiKey !== key) forgetClient(this.apiKey);
        this.apiKey = key;
        this.keySource = groqApiKey ? "own" : "shared";
    }

    touch() {
        this.lastActivity = Date.now();
    }

    run(task) {
        const result = this.queue.then(task);
        this.queue = result.catch(() => {});
        return result;
    }

    // Starts the interview, or moves it to another round (timer or manual
    // switch). Replies with that round's next main question.
    enterRound(roundInput) {
        const round = normalizeRound(roundInput) || DEFAULT_ROUND;
        return this.run(async () => {
            this.touch();
            if (this.finished) throw new Error("This interview has already ended.");
            // Nothing new to say: repeat the last reply (React StrictMode double
            // effects, page refresh, reconnect).
            if (this.completed) return this.lastReply;
            if (this.round === round && this.pending) return this.lastReply;
            // A finished round can't be reopened: stay in the current one.
            if (this.round && ROUND_ORDER.indexOf(round) < ROUND_ORDER.indexOf(this.round)) return this.lastReply;

            const isFirst = this.round === null;
            const greeting = this.greetingLine();
            if (isFirst) {
                // Fast mode: synthesize the greeting while the resume is read
                // and the question plan is written.
                this.warmSpeech(greeting);
                this.warmSpeech(ROUND_START_LINES[round], { persist: true });
            }

            if (this.pending) await this.recordUnanswered("skipped");
            if (this.resumeText === null) {
                this.resumeText = await deps.readResumeText(this.filename);
                const words = resumeWordCount(this.resumeText);
                if (words < MIN_RESUME_WORDS) {
                    console.warn(`RESUME [${this.uuid}] ${this.filename}: only ${words} words of text - probably a scanned or image PDF. Asking general questions instead of resume-based ones.`);
                } else {
                    console.log(`RESUME [${this.uuid}] ${this.filename}: ${words} words`);
                }
            }
            if (!this.plan) {
                // One call: the resume profile + this round's questions.
                const { profile, questions } = await buildProfileAndPlan({
                    name: this.name, resumeText: this.resumeText, round, apiKey: this.apiKey, usage: this.unsavedUsage,
                });
                this.profile = profile;
                this.plan = Object.fromEntries(ROUND_ORDER.map((r) => [r, null]));
                this.plan[round] = questions;
                this.saveRecord({ uuid: this.uuid, name: this.name, filename: this.filename, keySource: this.keySource, profile, startedAt: new Date() });
            }
            // Manual switch: the round being left is over (reviewed in the background).
            const leaving = this.round && this.round !== round ? this.round : null;
            const lead = isFirst ? [{ text: greeting }] : leaving ? [{ text: this.roundDoneLine(leaving), persist: true }] : [];
            if (leaving) this.endRound(leaving);

            this.round = round;
            this.currentMain = null;
            this.thread = [];
            return this.advance(lead, { announce: true, isFirst });
        });
    }

    // Records the candidate's answer against the question it answers, then
    // replies with whatever the rules say comes next.
    answer({ text, clientDurationSec, timedOut = false, questionId = null, roundTimeUp = false }) {
        const receivedAt = Date.now();
        return this.run(async () => {
            this.touch();
            if (this.finished || this.completed) throw new Error("This interview has already ended.");
            const question = this.pending;
            if (!question) throw new Error("There is no question waiting for an answer.");
            if (questionId && questionId !== question.questionId) {
                console.warn(`[${this.uuid}] Client answered ${questionId} but ${question.questionId} is pending; pairing with ${question.questionId}.`);
            }

            const answeredAt = new Date();
            const answerText = typeof text === "string" ? text.trim() : "";
            // The server enforces the deadline too, so the timer can't be skipped.
            const serverLate = (answeredAt - question.askedAt) / 1000 > question.speechSec + question.timeLimitSec + ANSWER_GRACE_SEC;
            const isTimedOut = Boolean(timedOut) || serverLate;
            // The browser cut this answer off because the round's time is up
            // (checked against our own clock, give or take a few seconds).
            if (roundTimeUp && this.roundElapsedSec(question.round) >= roundTargetSec() - ROUND_TIME_UP_TOLERANCE_SEC) this.timeUp[question.round] = true;
            const outOfTime = this.isRoundOutOfTime(question.round);
            const canClarify = !isTimedOut && !outOfTime && question.clarifications < MAX_CLARIFICATIONS;

            // "Can you repeat that?" - say the question again; it isn't an answer.
            if (canClarify && isRepeatRequest(answerText)) {
                return this.reask(question, rotate(REPEAT_PHRASES, this.recentLines), question.questionText);
            }

            // Judge the answer. If this fails the question stays open and the
            // candidate can simply answer again.
            const evalStarted = Date.now();
            const nextPlanned = this.nextPlannedInRound();
            const evaluation = answerText
                ? await evaluateAnswer({
                    round: question.round,
                    context: [contextForRound(question.round, this.profile, this.resumeText), this.handoffFor(question.round)].filter(Boolean).join("\n\n"),
                    thread: this.thread,
                    earlier: this.earlierExchanges(),
                    question: question.questionText,
                    answer: answerText,
                    timedOut: isTimedOut,
                    nextQuestion: nextPlanned,
                    apiKey: this.apiKey,
                    recentAcks: this.recentLines,
                    usage: this.unsavedUsage,
                })
                : { quality: "no_answer", gap: "", acknowledgement: "", followUp: "", redirect: "", rephrased: "", contradiction: "", reaction: "", bridge: "", nextQuestion: "", dig: false };
            const evalMs = answerText ? Date.now() - evalStarted : 0;

            // "What do you mean?" - explain the question in other words.
            if (evaluation.quality === "clarify" && canClarify) {
                return this.reask(
                    question,
                    rotate(evaluation.rephrased ? REPHRASE_PHRASES : REPEAT_PHRASES, this.recentLines),
                    evaluation.rephrased || question.questionText
                );
            }

            this.thread.push({ question: question.questionText, answer: answerText });
            if (answerText) {
                this.notes.push({
                    round: question.round, questionId: question.questionId, topic: question.topic || null, question: question.questionText,
                    answer: answerText.slice(0, 500), quality: evaluation.quality, gap: evaluation.gap,
                    contradiction: evaluation.contradiction || "",
                });
            }
            // A rude / abusive answer is flagged in the report (proctoring section).
            if (evaluation.quality === "inappropriate") {
                this.recordProctorEvent({ type: "unprofessional_answer", questionId: question.questionId }, { internal: true });
            }
            const nextAction = this.decideNext(evaluation, { answered: Boolean(answerText), timedOut: isTimedOut });

            let reply;
            const odd = ["nonsense", "inappropriate"].includes(evaluation.quality);
            if (nextAction === "followup") {
                const reason = evaluation.contradiction ? "contradiction" : "probe";
                reply = await this.askFollowup(evaluation.followUp, this.acknowledge(evaluation.acknowledgement, ACK_PHRASES), reason);
            } else if (nextAction === "redirect") {
                this.currentMain.redirected = true;
                if (odd) {
                    // React to the joke / rude reply, then ask the question again.
                    const reaction = this.acknowledge(evaluation.reaction, evaluation.quality === "inappropriate" ? CONDUCT_PHRASES : NONSENSE_PHRASES);
                    reply = await this.askFollowup(this.currentMain.text, `${reaction} ${rotate(REASK_LEADS, this.recentLines)}`, "reaction");
                } else {
                    reply = await this.askFollowup(evaluation.redirect, "", "redirect");
                }
            } else {
                const movingOn = !answerText || ["dont_know", "clarify"].includes(evaluation.quality);
                let prefix;
                if (odd) prefix = this.acknowledge(evaluation.reaction, evaluation.quality === "inappropriate" ? CONDUCT_PHRASES : NONSENSE_PHRASES);
                else if (!movingOn && evaluation.bridge && nextPlanned) prefix = this.acknowledge(evaluation.bridge, ACK_PHRASES);
                else prefix = this.acknowledge(movingOn ? "" : evaluation.acknowledgement, movingOn ? MOVE_ON_PHRASES : ACK_PHRASES);
                // The next planned question, reworded to follow from what was said.
                const carry = nextPlanned && evaluation.nextQuestion && !odd ? { forText: nextPlanned.text, text: evaluation.nextQuestion } : null;
                reply = await this.advance([{ text: prefix, persist: CANNED_PHRASES.has(prefix) }], { carry });
            }

            // How long this turn took on the server, by stage.
            const timings = {
                speedMode: speedMode(),
                serverMs: Date.now() - receivedAt,
                evalMs,
                ttsMs: this.lastTts.ttsMs,
                ttsSegments: this.lastTts.segments,
                ttsCachedSegments: this.lastTts.cachedSegments,
            };
            console.log(`TIMING [${this.uuid}] ${question.questionId}: server ${timings.serverMs}ms (answer check ${evalMs}ms, speech ${timings.ttsMs === null ? "streamed" : `${timings.ttsMs}ms`}, ${timings.ttsCachedSegments}/${timings.ttsSegments} speech parts cached, ${timings.speedMode})`);

            await this.persist(question, {
                answerText,
                answeredAt,
                timeTakenSec: computeTimeTaken(question.askedAt, answeredAt, clientDurationSec),
                timedOut: isTimedOut,
                status: isTimedOut ? "timed_out" : "answered",
                evaluation: { quality: evaluation.quality, gap: evaluation.gap },
                nextAction,
                timings,
            });
            return { ...reply, timings };
        });
    }

    // The next planned main question of the current round, if the round has
    // one lined up (for the answer check to bridge to), else null.
    nextPlannedInRound() {
        const round = this.round;
        const list = round && this.plan?.[round];
        if (!Array.isArray(list) || this.planIndex[round] >= list.length) return null;
        if (this.roundElapsedSec(round) >= roundTargetSec()) return null; // the round is wrapping up
        const next = list[this.planIndex[round]];
        return next ? { text: next.text, topic: next.topic || null } : null;
    }

    // The last few exchanges before the current question (any round), so the
    // interviewer can connect to - or catch contradictions with - earlier answers.
    earlierExchanges(limit = 6) {
        const mainId = this.currentMain?.id;
        return this.notes
            .filter((n) => !mainId || (n.questionId !== mainId && !String(n.questionId).startsWith(`${mainId}-`)))
            .slice(-limit)
            .map((n) => ({ question: n.question, answer: String(n.answer || "").slice(0, 250) }));
    }

    // The cross-questioning rules (see the comment above the class).
    decideNext(evaluation, { answered, timedOut }) {
        const main = this.currentMain;
        const { maxFollowups } = ROUNDS[this.round];
        if (!answered || timedOut || !main) return "next_main";
        if (this.isRoundOutOfTime(this.round)) return "next_main"; // the round is over: close it
        if (["dont_know", "clarify"].includes(evaluation.quality)) return "next_main";
        // A joke / nonsense / rude answer: react and ask once more, then move on.
        if (["nonsense", "inappropriate"].includes(evaluation.quality)) {
            return !main.redirected && main.followups < maxFollowups && this.hasTimeForFollowup() ? "redirect" : "next_main";
        }
        if (main.followups >= maxFollowups) return "next_main";
        // Short on time: keep time for the round's next main question.
        if (!this.hasTimeForFollowup()) return "next_main";
        if (evaluation.quality === "off_topic") {
            return !main.redirected && evaluation.redirect ? "redirect" : "next_main";
        }
        if (!evaluation.followUp) return "next_main";
        // Something doesn't add up: always worth a cross-question.
        if (evaluation.contradiction) return "followup";
        // A complete answer: one deeper question, more only on an interesting thread.
        if (evaluation.quality === "complete") return main.followups === 0 || evaluation.dig ? "followup" : "next_main";
        return "followup";
    }

    // Whether one more follow-up still leaves time for this round's planned
    // main questions before the round's hard limit.
    hasTimeForFollowup() {
        const round = this.round;
        if (round && this.isRoundOutOfTime(round)) return false;
        if (!round || !this.roundState[round]?.startedAt || !this.plan) return true;
        // A real conversation goes deep: follow-ups may use the time of later
        // planned questions (those are then skipped), but time is kept for one
        // more main question if any are left.
        const plannedLeft = this.plannedCount(round) - this.planIndex[round];
        const neededSec = FOLLOWUP_TIME_LIMIT_SEC + QUESTION_OVERHEAD_SEC + Math.min(1, plannedLeft) * (ROUNDS[round].timeLimitSec + QUESTION_OVERHEAD_SEC);
        return this.roundElapsedSec(round) + neededSec <= roundHardMaxSec();
    }

    // Seconds since the round's first question (0 if it isn't running).
    roundElapsedSec(round) {
        const state = this.roundState[round];
        if (!state?.startedAt || state.endedAt) return 0;
        return Math.max(0, (deps.now() - new Date(state.startedAt).getTime()) / 1000);
    }

    // Round and interview times, sent with every reply so the screen's
    // clocks match the server's (the client adds the time since it arrived).
    clock() {
        return {
            round: this.round,
            roundElapsedSec: Math.round(this.roundElapsedSec(this.round)),
            roundTargetSec: roundTargetSec(),
            roundHardMaxSec: roundHardMaxSec(),
            interviewElapsedSec: this.startedAt ? Math.round((deps.now() - this.startedAt) / 1000) : 0,
            interviewTargetSec: interviewTargetSec(),
            interviewHardMaxSec: interviewHardMaxSec(),
        };
    }

    // Is there another main question for `round` right now? Plans the round if
    // needed, or adds an extra question when its planned ones finished early.
    async hasNextQuestion(round) {
        const state = this.roundState[round];
        const running = Boolean(state?.startedAt && !state.endedAt);
        const elapsed = this.roundElapsedSec(round);
        if (running && (elapsed >= roundHardMaxSec() || this.timeUp[round])) return false;
        // Don't start a new question the candidate has no time left to answer.
        if (running && elapsed + MIN_TIME_FOR_NEW_QUESTION_SEC > roundHardMaxSec()) return false;
        if (this.planIndex[round] < this.plannedCount(round)) {
            await this.ensurePlan(round);
            if (this.planIndex[round] < this.plan[round].length) return true;
        }
        if (!running || !this.extraFits(round, elapsed)) return false;
        const extra = await this.takeExtra(round);
        if (!extra) return false;
        this.extraCount[round] = (this.extraCount[round] || 0) + 1;
        this.plan[round].push(extra);
        return true;
    }

    // Another main question still fits before the round's target (`ahead` =
    // questions that will be asked before it).
    extraFits(round, elapsed, ahead = 0) {
        const perQuestion = ROUNDS[round].timeLimitSec + QUESTION_OVERHEAD_SEC;
        return (this.extraCount[round] || 0) < maxExtraQuestions() && elapsed + (ahead + 1) * perQuestion <= roundTargetSec();
    }

    // Writes an extra question for `round` in the background (once at a time).
    startExtra(round) {
        if (this.extraPlanning[round]) return this.extraPlanning[round];
        const covered = [...this.asked, ...ROUND_ORDER.filter((r) => this.plan[r]).flatMap((r) => this.plan[r].slice(this.planIndex[r]))];
        const usage = {};
        this.extraPlanning[round] = planExtraQuestion({
            round, name: this.name, profile: this.profile, resumeText: this.resumeText, covered, notes: this.handoffFor(round), apiKey: this.apiKey, usage,
        })
            .catch(() => null)
            .then((question) => {
                mergeUsage(this.unsavedUsage, usage);
                if (question && isFast()) this.warmSpeech(question.text);
                return question;
            });
        return this.extraPlanning[round];
    }

    async takeExtra(round) {
        const question = await (this.extraPlanning[round] || this.startExtra(round));
        this.extraPlanning[round] = null;
        return question;
    }

    // The acknowledgement to say: the model's own if it's usable and not just
    // said, otherwise the next unused line from `fallbacks`.
    acknowledge(candidate, fallbacks) {
        const recent = this.recentLines;
        const text = endSentence(candidate && !recent.includes(candidate.toLowerCase()) ? candidate : rotate(fallbacks, recent));
        this.recentLines = [...recent, text.toLowerCase()].slice(-3);
        return text;
    }

    // Says the pending question again (repeated or in other words) without
    // using it up: same question id, and the answer timer starts over.
    async reask(question, lead, text) {
        this.recentLines = [...this.recentLines, lead.toLowerCase()].slice(-3);
        const reply = await this.speak([{ text: lead, persist: true }, { text }], {
            question: {
                id: question.questionId, type: question.questionType, round: question.round,
                parentQuestionId: question.parentQuestionId, reason: question.followupReason,
                timeLimitSec: question.timeLimitSec, repeated: true,
            },
            interviewComplete: false,
        });
        this.pending = {
            ...question,
            speechStreamId: reply.speechData?.stream || null,
            clarifications: question.clarifications + 1,
            askedAt: new Date(),
            speechSec: estimateSpeechSec(reply.response, reply.speechData),
        };
        return { ...reply, timings: { speedMode: speedMode(), clarification: true, ttsMs: this.lastTts.ttsMs } };
    }

    // Ends the session; a question still waiting is saved as skipped.
    finish() {
        return this.run(async () => {
            if (this.finished) return;
            if (this.pending) await this.recordUnanswered("skipped");
            this.endRound(this.round);
            this.finished = true;
            forgetClient(this.apiKey);
        });
    }

    // Next planned main question: in this round if any are left, otherwise
    // the first later round that has some, otherwise the goodbye.
    // `prefixParts` ([{ text, persist? }]) is spoken first, e.g. the greeting
    // or the acknowledgement.
    async advance(prefixParts, { announce = false, isFirst = false, carry = null } = {}) {
        const parts = [...prefixParts];
        // The first round (from this one on) that still has a question to ask;
        // a round is planned here if its background planning hasn't finished.
        // (planning it if needed, or adding an extra question when there's time)
        let target = this.round;
        let moved = false;
        while (target) {
            if (await this.hasNextQuestion(target)) break;
            target = this.nextRoundWithQuestions(target);
            moved = true;
        }
        // Closing because the time is (practically) up: say so.
        const elapsed = this.roundElapsedSec(this.round);
        const outOfTime = this.isRoundOutOfTime(this.round) || (elapsed > 0 && elapsed + MIN_TIME_FOR_NEW_QUESTION_SEC > roundHardMaxSec());
        if (moved && !announce && target) parts.push({ text: this.roundDoneLine(this.round, { outOfTime }), persist: true });

        if (!target) {
            parts.push({ text: this.goodbyeLine({ outOfTime }) });
            this.endRound(this.round);
            this.completed = true;
            this.pending = null;
            return this.speak(parts, { question: null, interviewComplete: true });
        }

        if (target !== this.round || announce) {
            const line = isFirst && target === this.round ? ROUND_START_LINES[target] : ROUND_MOVE_LINES[target];
            parts.push({ text: line, persist: true });
            if (target !== this.round) this.endRound(this.round);
            this.round = target;
        }
        this.markRoundStarted(target);

        const index = this.planIndex[target]++;
        const questionId = `${target}-q${index + 1}`;
        let planned = this.plan[target][index];
        // Reworded by the answer check to follow from the conversation (same
        // round, same planned question only).
        if (carry && !moved && planned.text === carry.forText) planned = { ...planned, text: carry.text };
        this.currentMain = { id: questionId, text: planned.text, topic: planned.topic, followups: 0, redirected: false };
        this.asked.push({ round: target, text: planned.text, topic: planned.topic });
        this.thread = [];
        // That was the last question lined up for this round: while the
        // candidate answers, write an extra one if another will still fit
        // before the target, and the next round's questions.
        if (this.planIndex[target] >= this.plan[target].length) {
            if (this.extraFits(target, this.roundElapsedSec(target), 1)) this.startExtra(target);
            const next = this.nextRoundWithQuestions(target);
            if (next) this.startPlanning(next);
        }
        return this.ask({
            questionId,
            questionText: this.currentMain.text,
            topic: planned.topic,
            extra: Boolean(planned.extra),
            prefixParts: parts,
            questionType: "main",
            parentQuestionId: null,
            followupReason: null,
            timeLimitSec: ROUNDS[target].timeLimitSec,
        });
    }

    async askFollowup(text, acknowledgement, reason) {
        const main = this.currentMain;
        main.followups += 1;
        return this.ask({
            questionId: `${main.id}-f${main.followups}`,
            questionText: stripMarkdown(text),
            prefixParts: acknowledgement ? [{ text: acknowledgement, persist: CANNED_PHRASES.has(acknowledgement) }] : [],
            questionType: "followup",
            parentQuestionId: main.id,
            followupReason: reason,
            timeLimitSec: FOLLOWUP_TIME_LIMIT_SEC,
            topic: main.topic,
        });
    }

    // Speaks a question and makes it the one waiting for an answer.
    async ask({ questionId, questionText, topic = null, extra = false, prefixParts, questionType, parentQuestionId, followupReason, timeLimitSec }) {
        const question = {
            questionId,
            questionText,
            topic,
            extra,
            round: this.round,
            questionType,
            parentQuestionId,
            followupReason,
            timeLimitSec,
            sequence: ++this.sequence,
        };
        const reply = await this.speak([...prefixParts, { text: questionText }], {
            question: { id: questionId, type: questionType, round: this.round, parentQuestionId, reason: followupReason, timeLimitSec },
            interviewComplete: false,
        });
        this.pending = {
            ...question,
            speechStreamId: reply.speechData?.stream || null,
            clarifications: 0, // times the candidate asked for it again / explained
            askedAt: new Date(),
            speechSec: estimateSpeechSec(reply.response, reply.speechData),
        };
        if (!this.startedAt) this.startedAt = deps.now();
        this.prefetchNext();
        return reply;
    }

    // ---- per-interview record, round reviews and handoff (phase C) ----------

    // Saves fields on this interview's record. Never blocks or breaks the
    // interview: failures are only logged.
    saveRecord(fields) {
        Promise.resolve()
            .then(() => deps.saveInterview(this.interviewId, fields))
            .catch((err) => console.error(`[${this.uuid}] Could not save the interview record:`, err.message));
    }

    markRoundStarted(round) {
        const state = (this.roundState[round] = this.roundState[round] || {});
        if (state.endedAt) {
            // Back to a round that already ended (manual switch): its review
            // is out of date and is redone when it ends again; its clock restarts.
            state.endedAt = null;
            state.startedAt = null;
            this.reviews[round] = null;
            this.saveRecord({ [`rounds.${round}.endedAt`]: null, [`rounds.${round}.review`]: null });
        }
        if (!state.startedAt) {
            state.startedAt = new Date(deps.now());
            this.saveRecord({ [`rounds.${round}.startedAt`]: state.startedAt });
        }
    }

    // A round is over: save the note for later rounds and review it in the
    // background. Queued, so the answer that ended the round is saved first.
    endRound(round) {
        const state = round && this.roundState[round];
        if (!state?.startedAt || state.endedAt) return;
        state.endedAt = new Date();
        this.saveRecord({ [`rounds.${round}.endedAt`]: state.endedAt, [`rounds.${round}.handoff`]: buildHandoff(this.notes, this.profile) });
        this.run(async () => this.startReview(round)).catch(() => {});
    }

    startReview(round) {
        const items = this.turns.filter((t) => t.round === round).map(turnToItem);
        if (!items.length) return;
        this.reviews[round] = reviewRound({
            round, name: this.name, items, context: contextForRound(round, this.profile, this.resumeText), apiKey: this.apiKey, usage: {},
        })
            .then((review) => {
                this.saveRecord({ [`rounds.${round}.review`]: review, [`rounds.${round}.reviewError`]: null });
                return review;
            })
            .catch((err) => {
                console.error(`[${this.uuid}] Review of the ${round} round failed (it will be redone for the report):`, err.message);
                this.saveRecord({ [`rounds.${round}.reviewError`]: err.message });
                return null;
            });
    }

    // A proctoring event from the browser (phone seen, tab switched, ...).
    // The server stamps the time; saved on the interview record.
    recordProctorEvent(data, { internal = false } = {}) {
        const type = data?.type;
        if (!PROCTOR_EVENT_TYPES.includes(type) || this.proctoring.length >= MAX_PROCTOR_EVENTS) return false;
        if (SERVER_PROCTOR_TYPES.includes(type) && !internal) return false;
        this.touch();
        const event = {
            type,
            at: new Date(deps.now()),
            interviewSec: this.startedAt ? Math.max(0, Math.round((deps.now() - this.startedAt) / 1000)) : 0,
            round: this.round,
        };
        const duration = Number(data.durationSec);
        if (["tab_hidden", "window_blur"].includes(type) && Number.isFinite(duration)) event.durationSec = Math.min(3600, Math.max(0, Math.round(duration)));
        if (internal && typeof data.questionId === "string") event.questionId = data.questionId.slice(0, 60);
        this.proctoring.push(event);
        this.saveRecord({ proctoring: this.proctoring });
        return true;
    }

    // Waits for every round review started so far; { [round]: review | null }.
    async settleReviews() {
        await this.queue;
        const rounds = Object.keys(this.reviews);
        const done = await Promise.all(rounds.map((r) => this.reviews[r]));
        return Object.fromEntries(rounds.map((r, i) => [r, done[i] || null]));
    }

    // The handoff note for `round`, from every other round's answers so far.
    handoffFor(round) {
        return handoffText(buildHandoff(this.notes.filter((n) => n.round !== round), this.profile));
    }

    // Main questions in a round: its plan's length, or the usual count if it
    // hasn't been planned yet.
    plannedCount(round) {
        return this.plan?.[round] ? this.plan[round].length : ROUNDS[round].mainQuestions;
    }

    nextRoundWithQuestions(round) {
        const later = ROUND_ORDER.slice(ROUND_ORDER.indexOf(round) + 1);
        return later.find((r) => this.planIndex[r] < this.plannedCount(r)) || null;
    }

    // Starts writing a round's questions in the background (once). Never
    // rejects: planRound falls back to backup questions.
    startPlanning(round) {
        if (!this.plan || this.plan[round] || this.planning[round]) return this.planning[round];
        const covered = [
            ...this.asked,
            // questions still to come in other rounds, so topics don't repeat
            ...ROUND_ORDER.filter((r) => r !== round && this.plan[r]).flatMap((r) => this.plan[r].slice(this.planIndex[r])),
        ];
        // Its own token record, added to the session's when it finishes (a turn
        // may be saved - and unsavedUsage reset - while it's still running).
        const usage = {};
        this.planning[round] = planRound({
            round, name: this.name, profile: this.profile, resumeText: this.resumeText, covered, notes: this.handoffFor(round), apiKey: this.apiKey, usage,
        })
            .catch(() => toPlannedQuestions(round, [], covered.map((q) => q.text)))
            .then((questions) => {
                mergeUsage(this.unsavedUsage, usage);
                if (isFast() && questions[0]) this.warmSpeech(questions[0].text); // its audio, before it's needed
                return questions;
            });
        return this.planning[round];
    }

    async ensurePlan(round) {
        if (this.plan[round]) return;
        this.plan[round] = await this.startPlanning(round);
    }

    roundDoneLine(round, { outOfTime = false } = {}) {
        return (outOfTime ? ROUND_TIMEOUT_LINES[round] : ROUND_DONE_LINES[round]) || "";
    }

    // The round's time is over: the browser said so, or our own clock says so.
    isRoundOutOfTime(round) {
        if (!round) return false;
        const state = this.roundState[round];
        if (!state?.startedAt || state.endedAt) return Boolean(this.timeUp[round]);
        return Boolean(this.timeUp[round]) || this.roundElapsedSec(round) >= roundHardMaxSec();
    }

    greetingLine() {
        return `Hi ${this.name}, I'm ${INTERVIEWER_NAME}, and I'll be your interviewer today. ` +
            `We'll spend about ${minutesText(roundTargetSec())} on your technical skills and projects, and then about the same on HR questions. Take your time with each answer, ` +
            "and if a question isn't clear, just ask me to repeat or explain it.";
    }

    goodbyeLine({ outOfTime = false } = {}) {
        if (outOfTime) return `That's all the time we have, ${this.name}. Thank you for your time, and all the best.`;
        return `That's all the questions I have, ${this.name}. Thank you for your time, and all the best.`;
    }

    // Fast mode: while the candidate answers, synthesize what the interviewer
    // will most likely say next - the next planned main question (plus the
    // round transition or goodbye when this round is running out).
    prefetchNext() {
        if (!isFast() || !this.plan?.[this.round]) return;
        const round = this.round;
        if (this.planIndex[round] < this.plan[round].length) {
            this.warmSpeech(this.plan[round][this.planIndex[round]].text);
            return;
        }
        const next = this.nextRoundWithQuestions(round);
        if (next) {
            this.warmSpeech(this.roundDoneLine(round), { persist: true });
            this.warmSpeech(ROUND_MOVE_LINES[next], { persist: true });
            // the next round's first question is warmed once it's planned (startPlanning)
            if (this.plan[next]?.[this.planIndex[next]]) this.warmSpeech(this.plan[next][this.planIndex[next]].text);
        } else {
            this.warmSpeech(this.goodbyeLine());
        }
    }

    // Text-to-speech for what the interviewer says (`parts` = [{ text,
    // persist? }]); text-only if TTS fails.
    // Streaming speech (STREAMING_TTS): stream this reply's audio to the browser?
    streamingSpeech() {
        return this.clientStreaming && speech.streamingTtsEnabled() && typeof this.speechSink === "function";
    }

    // Prefetch audio in the format this browser will get.
    warmSpeech(text, options = {}) {
        warm(text, { ...options, format: this.streamingSpeech() ? "mp3" : "pcm" });
    }

    async speak(parts, extra) {
        const text = joinSpoken(...parts.map((p) => p.text));
        if (this.streamingSpeech()) return this.speakStreaming(parts, text, extra);
        let speechData = null;
        this.lastTts = { ttsMs: 0, segments: 0, cachedSegments: 0 };
        try {
            const out = await deps.speak(parts);
            speechData = out.speechData;
            this.lastTts = { ttsMs: out.ttsMs, segments: out.segments, cachedSegments: out.cachedSegments };
        } catch (err) {
            console.error(`[${this.uuid}] Text-to-speech failed, sending text only:`, err.message);
        }
        this.lastReply = { response: text, speechData, round: this.round, clock: this.clock(), ...extra };
        return this.lastReply;
    }

    // Replies at once with { speechData: { stream: id, format: "mp3" } }; the
    // audio follows as "speech" socket events ({ id, seq, audio, visemes,
    // final }) while Azure synthesizes it. When it's done, the reply kept for a
    // replay gets the finished clip as a file, and the answer deadline uses the
    // real length.
    speakStreaming(parts, text, extra) {
        const id = crypto.randomUUID();
        const sink = this.speechSink;
        const reply = { response: text, speechData: { stream: id, format: "mp3" }, round: this.round, clock: this.clock(), ...extra };
        this.lastReply = reply;
        this.lastTts = { ttsMs: null, segments: parts.length, cachedSegments: null, streamed: true };
        deps.speakStream(parts, (event) => sink({ id, ...event }))
            .then(async (out) => {
                console.log(`TTS STREAM [${this.uuid}] first audio after ${out.ttsMs}ms, ${out.cachedSegments}/${out.segments} parts cached, ${Math.round(out.durationMs)}ms long`);
                if (this.pending?.speechStreamId === id) this.pending.speechSec = out.durationMs / 1000 + 0.5;
                if (this.lastReply === reply) {
                    const audioFilePath = await deps.saveMp3(out.mp3);
                    if (this.lastReply === reply) this.lastReply = { ...reply, speechData: { audioFilePath, visemes: out.visemes } };
                }
            })
            .catch(async (err) => {
                console.error(`[${this.uuid}] Streaming speech failed, trying a finished clip instead:`, err.message);
                // The browser switches to this clip (or, if there's none, to
                // its own voice) - the candidate must hear the question.
                let fallback = null;
                try {
                    const out = await deps.speak(parts);
                    fallback = out.speechData || null;
                    if (fallback && this.lastReply === reply) this.lastReply = { ...reply, speechData: fallback };
                } catch (clipErr) {
                    console.error(`[${this.uuid}] Text-to-speech failed too - the browser will use its own voice:`, clipErr.message);
                }
                sink({ id, seq: -1, audio: Buffer.alloc(0), visemes: [], final: true, error: true, fallback });
            });
        return reply;
    }

    // Timings the browser measured for the answer to `questionId`: from the
    // end of the candidate's answer to the interviewer's voice starting.
    recordClientTimings(data) {
        if (!data || typeof data.questionId !== "string") return;
        const clean = {};
        for (const k of ["perceivedMs", "transcribeMs", "transcribeRoundTripMs", "messageRoundTripMs", "replyToAudioMs"]) {
            const v = Number(data[k]);
            if (Number.isFinite(v) && v >= 0 && v < 10 * 60 * 1000) clean[k] = Math.round(v);
        }
        if (["voice", "typed", "timeout"].includes(data.inputMode)) clean.inputMode = data.inputMode;
        if (["azure", "whisper"].includes(data.sttMode)) clean.sttMode = data.sttMode; // live (streaming) or recorded transcription
        Promise.resolve(deps.saveClientTimings({ interviewId: this.interviewId, questionId: data.questionId }, clean)).catch((err) =>
            console.error(`[${this.uuid}] Failed to save client timings:`, err.message)
        );
    }

    async recordUnanswered(status) {
        const question = this.pending;
        this.pending = null;
        await this.persist(question, { answerText: "", answeredAt: null, timeTakenSec: null, timedOut: false, status });
    }

    async persist(question, outcome) {
        const doc = {
            uuid: this.uuid,
            name: this.name,
            interviewId: this.interviewId,
            sequence: question.sequence,
            questionId: question.questionId,
            questionText: question.questionText,
            topic: question.topic || null,
            extraQuestion: Boolean(question.extra),
            round: question.round,
            questionType: question.questionType,
            parentQuestionId: question.parentQuestionId,
            followupReason: question.followupReason,
            timeLimitSec: question.timeLimitSec,
            askedAt: question.askedAt,
            clarifications: question.clarifications || 0,
            // AI tokens spent since the previous saved turn (question plan,
            // answer checks, including any repeat/clarify requests)
            tokenUsage: Object.keys(this.unsavedUsage).length ? this.unsavedUsage : null,
            ...outcome,
        };
        this.unsavedUsage = {};
        this.turns.push(doc);
        try {
            await deps.saveTurn(doc);
        } catch (err) {
            // Don't break the live interview over a storage error.
            console.error(`[${this.uuid}] Failed to save turn ${question.questionId}:`, err.message);
        }
    }
}


// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

// A saved turn as a transcript item (the shape the report works with).
function turnToItem(t) {
    return {
        interviewId: t.interviewId,
        questionId: t.questionId,
        round: t.round,
        questionType: t.questionType,
        parentQuestionId: t.parentQuestionId,
        question: t.questionText,
        topic: t.topic || null,
        answer: t.answerText,
        status: t.status,
        timeTakenSec: t.timeTakenSec,
        timeLimitSec: t.timeLimitSec,
        evaluation: t.evaluation,
    };
}

// Question/answer pairs from the candidate's most recent interview.
async function getTranscript(uuid) {
    const latest = await InterviewTurn.findOne({ uuid }).sort({ askedAt: -1 }).select("interviewId").lean();
    if (latest) {
        const turns = await InterviewTurn.find({ uuid, interviewId: latest.interviewId }).sort({ sequence: 1 }).lean();
        return turns.map(turnToItem);
    }

    // Interviews recorded in the legacy format: the question a chat answers
    // is the AI reply stored on the previous chat.
    const chats = await Chat.find({ uuid }).sort({ _id: 1 }).lean();
    return chats.map((c, i) => ({
        question: i > 0 ? chats[i - 1].ai : null,
        answer: c.user_msg,
        status: "answered",
    }));
}

// ---- Per-question report ---------------------------------------------------
//
// generateReport() scores the latest interview question by question:
//   1. group each main question with its follow-ups (context for judging)
//   2. evaluate the groups in batches with the report model (JSON mode):
//      verdict, score /10, what was wrong or missing, expected answer, tip
//   3. derive the round and overall scores from the per-question scores
//   4. write a short overview with strengths and things to improve
// If the evaluation can't be done, it throws - no made-up scores.

const REPORT_VERSION = 3; // 3 = built from per-round reviews, adds `rounds`
const REPORT_BATCH_SIZE = 5; // question groups per model call
// The report's AI calls run one after another (not in parallel) so they stay
// under Groq's tokens-per-minute limit; on a rate limit each call waits the
// time Groq asks for and tries again, up to this many times.
const REPORT_RATE_LIMIT_WAITS = 3;
const VERDICTS = ["correct", "partial", "incorrect", "not_answered"];

class ReportError extends Error {
    constructor(message) {
        super(message);
        this.code = "REPORT_FAILED";
    }
}

// Main questions with their follow-ups, in the order they were asked.
function groupTranscript(transcript) {
    const groups = [];
    const byMain = new Map();
    transcript.forEach((item, index) => {
        const questionId = item.questionId || `q${index + 1}`;
        const entry = { ...item, questionId };
        const parent = item.questionType === "followup" ? byMain.get(item.parentQuestionId) : null;
        if (parent) {
            parent.items.push(entry);
        } else {
            const group = { id: questionId, round: item.round || null, items: [entry] };
            groups.push(group);
            byMain.set(questionId, group);
        }
    });
    return groups;
}

const asList = (value, max) =>
    (Array.isArray(value) ? value : value ? [value] : [])
        .map((v) => stripMarkdown(typeof v === "string" ? v : JSON.stringify(v)))
        .filter(Boolean)
        .slice(0, max);

// Returns { entries: Map(questionId -> judgement), round } - `round` is the
// round summary, only when `roundSummary` is asked for.
async function evaluateBatch(groups, { resumeText, apiKey, usage = null, roundSummary = false }) {
    const questions = groups.map((g) => ({
        round: g.round,
        items: g.items.map((q) => ({
            questionId: q.questionId,
            type: q.questionType || "main",
            question: q.question || "(question not recorded)",
            answer: q.answer || "",
            answerStatus: q.status || "answered", // answered | timed_out | skipped
            ...(q.evaluation?.gap ? { interviewerNote: q.evaluation.gap } : {}),
        })),
    }));

    const system = [
        "You are an expert interview coach writing a candidate's feedback report. You only respond with a JSON object.",
        "For EVERY item (main questions and their follow-ups) return one entry, judged in the context of its group:",
        '- "questionId": copied exactly',
        '- "verdict": "correct" (right and reasonably complete), "partial" (right track but missing important points), "incorrect" (mostly wrong or off the point), or "not_answered" (empty answer, or only "I don\'t know")',
        '- "score": integer 0-10',
        '- "whatWasWrong": 1-3 short points on what was wrong or missing in THEIR answer; empty list if correct',
        '- "expectedAnswer": 2-4 short points a strong answer would cover',
        '- "tip": one short, specific sentence on how to answer better next time',
        "Rules: judge only what the candidate actually said - never invent things they said or did.",
        "For technical questions, expectedAnswer lists the key facts or concepts.",
        "For questions about the candidate's own projects, experiences or background (project and HR rounds), you don't know their real story: expectedAnswer describes what a strong answer includes and how to structure it (for example the STAR method), without inventing facts about them.",
        "answerStatus timed_out means time ran out, so the answer may be cut off. An empty answer is always not_answered with score 0.",
        roundSummary
            ? 'Also return "round": {"summary": "2 short sentences on how they did in this round", "strengths": [1-3 short points], "improvements": [1-3 short, specific points]}, based only on these answers.\nReturn: {"questions": [ ...one entry per item... ], "round": {...}}'
            : 'Return: {"questions": [ ...one entry per item... ]}',
    ].join("\n");

    const user = [
        resumeText ? `About the candidate (context only):\n${resumeText.slice(0, 3000)}` : "",
        `Interview questions and answers:\n${JSON.stringify(questions, null, 2)}`,
    ].filter(Boolean).join("\n\n");

    const expected = groups.flatMap((g) => g.items.map((q) => q.questionId));
    for (let attempt = 1; attempt <= 2; attempt++) {
        const raw = await deps.completeJson(
            [{ role: "system", content: system }, { role: "user", content: user }],
            apiKey,
            { model: REPORT_MODEL, maxTokens: 8000, reasoningEffort: "medium", temperature: 0.2, usage, rateLimitWaits: REPORT_RATE_LIMIT_WAITS }
        );
        const entries = new Map((Array.isArray(raw?.questions) ? raw.questions : []).map((e) => [String(e?.questionId), e]));
        if (expected.every((id) => entries.has(id))) return { entries, round: roundSummary ? raw?.round || null : null };
        console.warn(`Report batch missing ${expected.filter((id) => !entries.has(id)).join(", ")} (attempt ${attempt}).`);
    }
    throw new ReportError("The AI couldn't evaluate every question.");
}

function toReportQuestion(item, entry) {
    const answered = Boolean((item.answer || "").trim());
    let verdict = VERDICTS.includes(entry?.verdict) ? entry.verdict : "partial";
    let score = Math.round(Math.min(10, Math.max(0, Number(entry?.score) || 0)));
    if (!answered) {
        verdict = "not_answered";
        score = 0;
    }
    if (verdict === "not_answered") score = 0;
    return {
        questionId: item.questionId,
        parentQuestionId: item.parentQuestionId || null,
        round: item.round || null,
        type: item.questionType || "main",
        question: item.question || null,
        answer: item.answer || "",
        status: item.status || "answered",
        timedOut: item.status === "timed_out",
        timeTakenSec: item.timeTakenSec ?? null,
        timeLimitSec: item.timeLimitSec ?? null,
        verdict,
        score,
        whatWasWrong: verdict === "correct" ? [] : asList(entry?.whatWasWrong, 3),
        expectedAnswer: asList(entry?.expectedAnswer, 4),
        tip: stripMarkdown(entry?.tip),
    };
}

// 0-100 from question scores (every question counts equally); null if none.
const percent = (list) => (list.length ? Math.round((list.reduce((sum, q) => sum + q.score, 0) / list.length) * 10) : null);

function computeScores(questions) {
    const inRound = (round) => questions.filter((q) => q.round === round);
    const count = (verdict) => questions.filter((q) => q.verdict === verdict).length;
    return {
        overallScore: percent(questions),
        // The technical round covers projects too. "project" questions only
        // exist in interviews from before the rounds were merged - those keep
        // their own score.
        technicalSkills: percent(inRound("technical")),
        projectSkills: inRound("project").length ? percent(inRound("project")) : null,
        hrSkills: percent(inRound("hr")),
        counts: {
            total: questions.length,
            correct: count("correct"),
            partial: count("partial"),
            incorrect: count("incorrect"),
            notAnswered: count("not_answered"),
            timedOut: questions.filter((q) => q.timedOut).length,
        },
    };
}

// Short written summary. Falls back to a plain factual summary (never to
// invented scores) if the model call fails.
async function summarize(name, questions, scores, apiKey, usage = null) {
    const { counts } = scores;
    const factual = `${name} answered ${counts.total - counts.notAnswered} of ${counts.total} questions: ${counts.correct} correct, ${counts.partial} partly correct and ${counts.incorrect} incorrect.`;
    if (!questions.length) {
        return { overview: "No questions were answered in this interview.", strengths: [], improvements: [] };
    }
    try {
        const brief = questions.map((q) => ({ round: q.round, question: q.question, verdict: q.verdict, score: q.score, missing: q.whatWasWrong }));
        const raw = await deps.completeJson([
            { role: "system", content: "You are an interview coach. You only respond with a JSON object." },
            {
                role: "user",
                content: [
                    `Write a short feedback summary for ${name} from these per-question results.`,
                    'Return {"overview": "3-4 sentences, encouraging but honest", "strengths": [2-3 short points], "improvements": [2-3 short, specific points]}.',
                    "Base everything only on the results given. Plain text, no markdown.",
                    JSON.stringify(brief),
                ].join("\n"),
            },
        ], apiKey, { model: REPORT_MODEL, maxTokens: 2000, temperature: 0.3, usage, rateLimitWaits: REPORT_RATE_LIMIT_WAITS });
        return {
            overview: stripMarkdown(raw?.overview) || factual,
            strengths: asList(raw?.strengths, 3),
            improvements: asList(raw?.improvements, 3),
        };
    } catch (err) {
        if ([401, 403, 429].includes(err.status)) throw err;
        console.error("Report summary failed, using factual overview:", err.message);
        return { overview: factual, strengths: [], improvements: [] };
    }
}

async function buildReport(name, transcript, { apiKey, resumeText = "", usage = {} } = {}) {
    const groups = groupTranscript(transcript);
    const batches = [];
    for (let i = 0; i < groups.length; i += REPORT_BATCH_SIZE) batches.push(groups.slice(i, i + REPORT_BATCH_SIZE));

    const results = [];
    try {
        for (const batch of batches) results.push((await evaluateBatch(batch, { resumeText, apiKey, usage })).entries);
    } catch (err) {
        if ([401, 403, 429].includes(err.status) || err instanceof ReportError) throw err;
        throw new ReportError(`The AI couldn't evaluate the interview: ${err.message}`);
    }

    const questions = [];
    batches.forEach((batch, b) => {
        for (const group of batch) {
            for (const item of group.items) questions.push(toReportQuestion(item, results[b].get(item.questionId)));
        }
    });

    const scores = computeScores(questions);
    const summary = await summarize(name, questions, scores, apiKey, usage);
    return {
        version: REPORT_VERSION,
        generatedAt: new Date().toISOString(),
        interviewId: transcript.find((t) => t.interviewId)?.interviewId || null,
        tokenUsage: usage, // AI tokens used to write this report
        ...scores,
        ...summary,
        questions,
    };
}

// ---- Proctoring (phase E) ---------------------------------------------------
// Events come from the browser; the interview is never stopped over them -
// they're shown to the candidate as a warning and summarised in the report.
const PROCTOR_EVENT_TYPES = ["phone_detected", "tab_hidden", "window_blur", "camera_unavailable", "detector_unavailable", "unprofessional_answer"];
// Recorded by the server itself (from the answer check), never accepted from the browser.
const SERVER_PROCTOR_TYPES = ["unprofessional_answer"];
const MAX_PROCTOR_EVENTS = 200;

// The report's proctoring section: counts, total time away, and a timeline.
function summarizeProctoring(events) {
    const list = Array.isArray(events) ? events.filter((e) => PROCTOR_EVENT_TYPES.includes(e?.type)) : [];
    const counts = Object.fromEntries(PROCTOR_EVENT_TYPES.map((t) => [t, list.filter((e) => e.type === t).length]));
    const awaySec = (type) => list.filter((e) => e.type === type).reduce((sum, e) => sum + (Number(e.durationSec) || 0), 0);
    return {
        counts,
        tabHiddenSec: awaySec("tab_hidden"),
        windowBlurSec: awaySec("window_blur"),
        flagged: counts.phone_detected + counts.tab_hidden + counts.window_blur + counts.unprofessional_answer,
        events: list.slice(0, 50).map((e) => ({
            type: e.type, interviewSec: Number(e.interviewSec) || 0, round: e.round || null, ...(e.durationSec !== undefined ? { durationSec: e.durationSec } : {}),
        })),
    };
}

// ---- Per-round reviews (phase C) -------------------------------------------
//
// When a round ends the session reviews it in the background (reviewRound)
// and saves the review on the interview record. The final report then only
// reviews what's still missing (usually the last round) and writes the
// overview, so it's quick and never fires every AI call at once.

// Reviews one round's questions: per-question judgements + a round summary.
// `items` are that round's transcript items in order.
async function reviewRound({ round, name, items, context = "", apiKey, usage = {} }) {
    const groups = groupTranscript(items);
    const batches = [];
    for (let i = 0; i < groups.length; i += REPORT_BATCH_SIZE) batches.push(groups.slice(i, i + REPORT_BATCH_SIZE));
    const single = batches.length === 1;
    const judged = new Map();
    let roundSummary = null;
    for (const batch of batches) {
        const { entries, round: summary } = await evaluateBatch(batch, { resumeText: context, apiKey, usage, roundSummary: single });
        for (const [id, e] of entries) judged.set(id, e);
        if (summary) roundSummary = summary;
    }
    const questions = items.map((item, i) => toReportQuestion({ ...item, questionId: item.questionId || `q${i + 1}` }, judged.get(item.questionId || `q${i + 1}`)));
    if (!roundSummary && questions.length) {
        const s = await summarize(name, questions, computeScores(questions), apiKey, usage);
        roundSummary = { summary: s.overview, strengths: s.strengths, improvements: s.improvements };
    }
    return {
        round,
        questions,
        score: percent(questions),
        summary: stripMarkdown(roundSummary?.summary).slice(0, 600),
        strengths: asList(roundSummary?.strengths, 3),
        improvements: asList(roundSummary?.improvements, 3),
        tokenUsage: usage,
        reviewedAt: new Date().toISOString(),
    };
}

// True if `review` covers exactly the round's questions as they are now.
function reviewCovers(review, items) {
    if (!review || !Array.isArray(review.questions)) return false;
    const reviewed = new Set(review.questions.map((q) => q.questionId));
    return items.length === review.questions.length && items.every((i) => reviewed.has(i.questionId));
}

// The report from per-round reviews: reuses `savedReviews` ({ [round]:
// review }) where they still match the transcript, reviews the rest now
// (one round at a time), then writes the overall summary.
async function buildReportFromRounds(name, transcript, savedReviews, { apiKey, contextFor = () => "" } = {}) {
    const usage = {};
    const rounds = [...new Set(transcript.map((t) => t.round).filter(Boolean))];
    const reviews = {};
    try {
        for (const round of rounds) {
            const items = transcript.filter((t) => t.round === round);
            let review = savedReviews?.[round];
            if (!reviewCovers(review, items)) {
                review = await reviewRound({ round, name, items, context: contextFor(round), apiKey, usage: {} });
            }
            reviews[round] = review;
            mergeUsage(usage, review.tokenUsage);
        }
    } catch (err) {
        if ([401, 403, 429].includes(err.status) || err instanceof ReportError) throw err;
        throw new ReportError(`The AI couldn't evaluate the interview: ${err.message}`);
    }

    const byId = new Map(Object.values(reviews).flatMap((r) => r.questions.map((q) => [q.questionId, q])));
    const questions = transcript.map((t) => byId.get(t.questionId)).filter(Boolean);
    const scores = computeScores(questions);
    const summaryUsage = {};
    const summary = await summarize(name, questions, scores, apiKey, summaryUsage);
    mergeUsage(usage, summaryUsage);
    return {
        version: REPORT_VERSION,
        generatedAt: new Date().toISOString(),
        interviewId: transcript.find((t) => t.interviewId)?.interviewId || null,
        tokenUsage: usage, // AI tokens for the round reviews + this summary
        ...scores,
        ...summary,
        rounds: Object.fromEntries(Object.entries(reviews).map(([r, rev]) => [r, {
            score: rev.score, summary: rev.summary, strengths: rev.strengths, improvements: rev.improvements, reviewedAt: rev.reviewedAt,
        }])),
        questions,
    };
}

// The short note handed to the next round, built at once from the live
// answer judgements (no AI call). `notes` = [{ round, topic, question, answer, quality, gap }].
const HANDOFF_ITEMS = 4;
function buildHandoff(notes, profile) {
    const label = (n) => n.topic || n.question.split(" ").slice(0, 8).join(" ");
    const unique = (arr) => [...new Set(arr.filter(Boolean))];
    const strengths = unique(notes.filter((n) => n.quality === "complete").map(label)).slice(0, HANDOFF_ITEMS);
    const areasToProbe = unique(notes.filter((n) => ["partial", "vague", "wrong", "dont_know"].includes(n.quality))
        .map((n) => (n.gap ? `${label(n)}: ${n.gap}` : label(n)))).slice(0, HANDOFF_ITEMS);
    const talkedAbout = notes.map((n) => `${n.topic || ""} ${n.question} ${n.answer || ""}`.toLowerCase()).join(" ");
    const projectsToDiscuss = (profile?.projects || []).map((p) => p.name).filter((p) => !talkedAbout.includes(p.toLowerCase())).slice(0, 3);
    return { strengths, areasToProbe, projectsToDiscuss };
}

function handoffText(handoff) {
    if (!handoff) return "";
    const lines = [];
    if (handoff.strengths.length) lines.push(`- Answered well: ${handoff.strengths.join("; ")}`);
    if (handoff.areasToProbe.length) lines.push(`- Weak or incomplete: ${handoff.areasToProbe.join("; ")}`);
    if (handoff.projectsToDiscuss.length) lines.push(`- Projects not discussed yet: ${handoff.projectsToDiscuss.join(", ")}`);
    if (!lines.length) return "";
    return "Notes from earlier rounds (optional signals - only use one where it connects naturally to this round's focus; don't turn every weak area into a question):\n" + lines.join("\n");
}

async function saveReport(name, uuid, reportData) {
    return Report.findOneAndUpdate(
        { uuid },
        { name, uuid, report: reportData, createdAt: Date.now() },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
}

async function getReport(uuid) {
    return Report.findOne({ uuid });
}

// Scores the candidate's latest interview and saves the report, using the
// given Groq key (the candidate's own, or the shared one).
// `session` (optional): the interview that just ended - its round reviews are
// used straight from memory. Without it (retry later, server restarted) the
// reviews saved on the interview record are used.
async function generateReport(name, uuid, apiKey, { resumeText = "", session = null } = {}) {
    const sessionReviews = session ? await session.settleReviews() : null;
    const transcript = await getTranscript(uuid);
    const interviewId = transcript.find((t) => t.interviewId)?.interviewId || null;
    const record = interviewId && !sessionReviews ? await Promise.resolve(deps.loadInterview(interviewId)).catch(() => null) : null;
    const profile = session?.profile ?? record?.profile ?? null;

    let reportData;
    if (interviewId && (sessionReviews || record)) {
        const saved = sessionReviews || Object.fromEntries(Object.entries(record.rounds || {}).map(([r, v]) => [r, v?.review || null]));
        reportData = await buildReportFromRounds(name, transcript, saved, {
            apiKey,
            contextFor: (round) => contextForRound(round, profile, resumeText),
        });
    } else {
        // Interviews recorded before per-round reviews existed.
        reportData = await buildReport(name, transcript, { apiKey, resumeText });
    }
    // Proctoring summary (phase E); null for interviews recorded before it.
    const proctorEvents = session ? session.proctoring : record?.proctoring ?? null;
    reportData.proctoring = Array.isArray(proctorEvents) ? summarizeProctoring(proctorEvents) : null;
    // The coding test's results (no AI needed - they come from the test runs).
    reportData.coding = await getCodingSummary(uuid).catch((err) => {
        console.error("Could not load coding results for the report:", err.message);
        return null;
    });
    await saveReport(name, uuid, reportData);
    if (interviewId) {
        // Kept per attempt on the interview record (Report keeps only the latest).
        await Promise.resolve(deps.saveInterview(interviewId, { report: reportData, endedAt: new Date() }))
            .catch((err) => console.error(`Could not save the report on interview ${interviewId}:`, err.message));
    }
    return reportData;
}

const transcribe = (...args) => deps.transcribeAudio(...args);

// ---- Latency (Feature 3: measure before and after) ------------------------

function stat(values) {
    const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (!v.length) return null;
    const at = (q) => v[Math.min(v.length - 1, Math.floor(q * v.length))];
    const mid = Math.floor(v.length / 2);
    const median = v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
    return { n: v.length, median, p90: at(0.9), mean: Math.round(v.reduce((a, b) => a + b, 0) / v.length) };
}

// Per-interview latency and token statistics from saved turns (newest
// interview first). `reports` (optional) adds each report's own tokens.
function summarizeLatency(turns, limit = 6, reports = []) {
    const byInterview = new Map();
    for (const t of turns) {
        if (!t.timings && !t.tokenUsage) continue;
        if (!byInterview.has(t.interviewId)) byInterview.set(t.interviewId, []);
        byInterview.get(t.interviewId).push(t);
    }
    const reportUsage = new Map(reports.filter((r) => r?.interviewId).map((r) => [r.interviewId, r.tokenUsage || null]));
    return [...byInterview.values()].slice(0, limit).map((all) => {
        const list = all.filter((t) => t.timings);
        const pick = (fn) => list.map(fn).filter((x) => x !== undefined && x !== null);
        const modes = pick((t) => t.timings.speedMode);
        const segments = pick((t) => t.timings.ttsSegments).reduce((a, b) => a + b, 0);
        const cached = pick((t) => t.timings.ttsCachedSegments).reduce((a, b) => a + b, 0);
        const interviewTokens = all.reduce((acc, t) => mergeUsage(acc, t.tokenUsage), {});
        const reportTokens = reportUsage.get(all[0].interviewId) || null;
        return {
            interviewId: all[0].interviewId,
            uuid: all[0].uuid,
            name: all[0].name,
            speedMode: !modes.length ? null : modes.every((m) => m === modes[0]) ? modes[0] : "mixed",
            startedAt: all.map((t) => new Date(t.askedAt)).sort((a, b) => a - b)[0],
            turns: list.length,
            ms: {
                perceived: stat(pick((t) => t.clientTimings?.perceivedMs)), // answer finished -> interviewer's voice starts
                server: stat(pick((t) => t.timings.serverMs)),
                answerCheck: stat(pick((t) => t.timings.evalMs).filter((x) => x > 0)),
                speech: stat(pick((t) => t.timings.ttsMs)),
                transcription: stat(pick((t) => t.clientTimings?.transcribeMs)),
                replyToAudio: stat(pick((t) => t.clientTimings?.replyToAudioMs)),
            },
            speechPartsCachedPercent: segments ? Math.round((cached / segments) * 100) : null,
            // AI tokens per model: during the interview (question plan +
            // answer checks) and for writing the report
            tokens: { interview: interviewTokens, report: reportTokens, total: totalTokens(interviewTokens) + totalTokens(reportTokens) },
        };
    });
}

async function getLatencySummary({ uuid = null, limit = 6 } = {}) {
    const filter = { $or: [{ timings: { $ne: null } }, { tokenUsage: { $ne: null } }], ...(uuid ? { uuid } : {}) };
    const turns = await InterviewTurn.find(filter).sort({ askedAt: -1 }).limit(1000).lean();
    const uuids = [...new Set(turns.map((t) => t.uuid))];
    const reports = uuids.length ? await Report.find({ uuid: { $in: uuids } }).select("report.interviewId report.tokenUsage").lean() : [];
    return summarizeLatency(turns, limit, reports.map((r) => r.report || {}));
}

// Plain-text table of the summary, for pasting into the project report.
function formatLatencyTable(summary) {
    const rows = [["Interview", "Mode", "Turns", "Perceived (median / p90)", "Server", "Answer check", "Speech", "Transcription", "Speech cached", "AI tokens: interview", "report", "total"]];
    const tok = (u) => (totalTokens(u) ? totalTokens(u).toLocaleString("en-US") : "-");
    const cell = (s) => (s ? `${(s.median / 1000).toFixed(2)}s / ${(s.p90 / 1000).toFixed(2)}s` : "-");
    const med = (s) => (s ? `${(s.median / 1000).toFixed(2)}s` : "-");
    for (const i of summary) {
        rows.push([
            `${i.name || i.uuid} ${new Date(i.startedAt).toISOString().slice(0, 16).replace("T", " ")}`,
            i.speedMode || "-",
            String(i.turns),
            cell(i.ms.perceived),
            med(i.ms.server),
            med(i.ms.answerCheck),
            med(i.ms.speech),
            med(i.ms.transcription),
            i.speechPartsCachedPercent === null ? "-" : `${i.speechPartsCachedPercent}%`,
            tok(i.tokens?.interview),
            tok(i.tokens?.report),
            i.tokens?.total ? i.tokens.total.toLocaleString("en-US") : "-",
        ]);
    }
    const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
    return rows.map((r) => r.map((v, c) => v.padEnd(widths[c])).join("  ")).join("\n");
}

module.exports = {
    InterviewSession,
    transcribe,
    generateReport,
    buildReport,
    groupTranscript,
    computeScores,
    getReport,
    getTranscript,
    buildProfileAndPlan,
    readResumeText,
    resumeWordCount,
    resumeIsReadable,
    MIN_RESUME_WORDS,
    planRound,
    reviewRound,
    planExtraQuestion,
    buildReportFromRounds,
    buildHandoff,
    handoffText,
    summarizeProctoring,
    PROCTOR_EVENT_TYPES,
    cleanProfile,
    contextForRound,
    evaluateAnswer,
    sanitizeForSpeech,
    computeTimeTaken,
    estimateSpeechSec,
    ReportError,
    summarizeLatency,
    getLatencySummary,
    addUsage,
    mergeUsage,
    totalTokens,
    formatLatencyTable,
    ACK_PHRASES,
    isRepeatRequest,
    isNeutralAck,
    _deps: deps,
};
