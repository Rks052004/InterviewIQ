import { io } from "socket.io-client";
import { SERVER_URL } from "../config";
import { ownGroqKey, groqKeyHeaders } from "../utils/groqKey";
import { handleSpeechEvent, supportsSpeechStreaming } from "../utils/speechStream";

// Error carrying the server's errorCode (e.g. GROQ_AUTH, GROQ_RATE_LIMIT).
const serverError = (res, fallback) => {
  const err = new Error(res?.error || fallback);
  err.code = res?.errorCode || null;
  return err;
};

const AUDIO_EXTENSIONS = { webm: "webm", ogg: "ogg", mp4: "m4a", mpeg: "mp3", wav: "wav" };
// Generous: one turn is an LLM call plus text-to-speech on the server.
const ACK_TIMEOUT_MS = 60000;

// Wraps the socket.io connection to the interview server. Every call uses a
// socket.io acknowledgement, so each reply is tied to the request that caused
// it (no shared "response" listeners that could resolve the wrong promise).
class ChatbotService {
  constructor() {
    this.socket = io(SERVER_URL);
    // Streamed interviewer audio arrives as "speech" events (streaming TTS).
    this.socket.on("speech", handleSpeechEvent);
    // The question the interviewer is waiting on: { id, type, round, parentQuestionId }.
    this.currentQuestion = null;
    // Proctoring events that happened before the interview started; sent
    // once the server has this candidate's session (phase E).
    this.started = false;
    this.pendingProctorEvents = [];
  }

  request(event, payload) {
    return new Promise((resolve, reject) => {
      this.socket.timeout(ACK_TIMEOUT_MS).emit(event, payload, (err, res) => {
        if (err) {
          reject(new Error(`The server did not answer "${event}" in time.`));
          return;
        }
        resolve(res || { ok: false, error: `Empty reply to "${event}".` });
      });
    });
  }

  // Normalizes a server reply into the { response, speechData, question }
  // shape the avatar expects, and remembers which question is now open.
  applyReply(res) {
    this.currentQuestion = res.question || null;
    this.replyCount = (this.replyCount || 0) + 1;
    return {
      replyId: this.replyCount, // tells two replies with the same text apart
      response: res.response,
      speechData: res.speechData,
      question: res.question, // { id, type, round, parentQuestionId, reason, timeLimitSec } or null
      round: res.round,
      interviewComplete: Boolean(res.interviewComplete),
      clock: res.clock || null, // round/interview times from the server (phase D)
    };
  }

  // Starts (or resumes) the interview in the given round and returns the
  // interviewer's opening question.
  async init(round) {
    const payload = {
      round,
      uuid: localStorage.getItem("uuid"),
      name: localStorage.getItem("name"),
      filename: localStorage.getItem("rename"),
      groqApiKey: ownGroqKey(), // null = use the server's shared key
      speechStreaming: supportsSpeechStreaming(), // can play streamed MP3 audio
    };
    localStorage.removeItem("questionStartTime");
    const res = await this.request("init", payload);
    if (!res.ok) throw serverError(res, "Could not start the interview.");
    this.started = true;
    this.pendingProctorEvents.splice(0).forEach((e) => this.reportProctorEvent(e));
    return this.applyReply(res);
  }

  // Moves the interview to another round; returns that round's first question.
  async switchRound(round) {
    localStorage.removeItem("questionStartTime");
    const res = await this.request("switchRound", { round });
    if (!res.ok) throw serverError(res, "Could not switch round.");
    return this.applyReply(res);
  }

  // Sends the candidate's answer to the current question and returns the
  // interviewer's next question. `timedOut` marks an answer cut off by the
  // per-question timer; `duration` is seconds from when the answer timer
  // started (falls back to the avatar's audio-end timestamp).
  async sendMessage(message, { timedOut = false, duration: answerDuration, roundTimeUp = false } = {}) {
    const uuid = localStorage.getItem("uuid");
    const name = localStorage.getItem("name");
    const questionStartTime = localStorage.getItem("questionStartTime"); // set when the avatar finishes speaking
    const interviewStartTime = localStorage.getItem("interviewStartTime");

    let duration = 0;
    if (Number.isFinite(answerDuration)) {
      duration = answerDuration;
    } else if (questionStartTime) {
      duration = (Date.now() - Number(questionStartTime)) / 1000;
    }
    localStorage.removeItem("questionStartTime");

    const res = await this.request("message", {
      question: message, // the candidate's answer (field name kept for the server protocol)
      questionId: this.currentQuestion?.id ?? null,
      duration,
      timedOut,
      roundTimeUp, // the round's time ran out during this answer: the interviewer closes the round
      interviewStartTime,
      name,
      uuid,
    });

    if (!res.ok) {
      // The server kept the same question open; pass the error on so the
      // UI can show it (e.g. the candidate's Groq key was rejected).
      console.error("Interview turn failed:", res.error);
      this.replyCount = (this.replyCount || 0) + 1;
      return { replyId: this.replyCount, response: res.response, speechData: null, question: this.currentQuestion, error: res.error, errorCode: res.errorCode };
    }
    return this.applyReply(res);
  }

  // Speech-to-text for one recorded answer, done by the server with this
  // interview's Groq key. Returns the transcribed text.
  async transcribe(audioBlob) {
    const subtype = (audioBlob.type.split("/")[1] || "webm").split(";")[0];
    const formData = new FormData();
    formData.append("file", audioBlob, `answer.${AUDIO_EXTENSIONS[subtype] || "webm"}`);
    formData.append("uuid", localStorage.getItem("uuid") || "");

    const res = await fetch(`${SERVER_URL}/api/transcribe`, {
      method: "POST",
      headers: groqKeyHeaders(),
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw serverError(data, `Transcription failed (HTTP ${res.status}).`);
    this.lastTranscribeMs = Number.isFinite(data.transcribeMs) ? data.transcribeMs : null; // Whisper time on the server
    return data.text || "";
  }

  // Latency the browser measured for the reply to one answer (see
  // UserInput). Fire-and-forget; the server stores it with that question.
  // A proctoring event (phone seen, tab switched, camera off...). The server
  // adds the time; fire-and-forget.
  // The interviewer's voice had a problem in this browser (streamed audio
  // failed, a clip didn't play, ...). Logged by the server so it shows up in
  // its terminal next to the interview.
  reportSpeechProblem(details) {
    try {
      this.socket.emit("speechProblem", { ...details, uuid: localStorage.getItem("uuid") });
    } catch {
      /* logging only */
    }
  }

  reportProctorEvent(event) {
    if (!this.started) {
      if (this.pendingProctorEvents.length < 20) this.pendingProctorEvents.push(event);
      return;
    }
    this.socket.emit("proctorEvent", { ...event, uuid: localStorage.getItem("uuid") });
  }

  reportTimings(timings) {
    this.socket.emit("turnTimings", timings);
  }
}

export const chatbotService = new ChatbotService();
