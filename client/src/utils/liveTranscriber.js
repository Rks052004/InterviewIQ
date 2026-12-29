// Live transcription (streaming STT) with Azure Speech.
//
// While a question is open, the candidate's microphone is streamed to Azure,
// which returns text as they speak. When their answer ends, its text is
// already there - no upload and no Whisper wait. The Azure key stays on the
// server: the browser gets a short-lived token from /api/speech/token.
//
// One recognizer per question: started when the answer window opens (after
// the interviewer has finished asking), stopped once an answer with text is
// sent - so only answer time is billed and the interviewer's own voice isn't
// transcribed. Anything finished before the candidate started answering is
// left out too: see mark().
//
// Anything going wrong (no token, streaming switched off with
// STREAMING_STT=false, Azure error) makes finishAnswer() return null, and
// the caller falls back to sending the recording to Whisper.
import { SERVER_URL } from "../config";

const MARK_LEAD_MS = 600;   // a phrase finished this long before the answer started still counts (VAD reacts a little late)
const FINISH_WAIT_MS = 1200; // at most this long for Azure to finalize the last phrase
const START_WAIT_MS = 1500;  // ...and for a recognizer that's still connecting

let tokenCache = null; // { token, region, language, expiresInSec, fetchedAt }

async function getToken(uuid) {
  const fresh = tokenCache && Date.now() - tokenCache.fetchedAt < (tokenCache.expiresInSec - 60) * 1000;
  if (fresh) return tokenCache;
  const res = await fetch(`${SERVER_URL}/api/speech/token?uuid=${encodeURIComponent(uuid || "")}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `No speech token (HTTP ${res.status})`);
    err.disabled = Boolean(data.disabled);
    throw err;
  }
  tokenCache = { ...data, fetchedAt: Date.now() };
  return tokenCache;
}

export class LiveTranscriber {
  // Resolves to a transcriber, or null if live transcription isn't available.
  static async create({ stream, uuid, onText }) {
    try {
      await getToken(uuid);
      const sdk = await import("microsoft-cognitiveservices-speech-sdk");
      return new LiveTranscriber({ stream, uuid, onText, sdk });
    } catch (err) {
      console.info(err.disabled ? "Live transcription is switched off - using recorded answers." : `Live transcription not available (${err.message}) - using recorded answers.`);
      return null;
    }
  }

  constructor({ stream, uuid, onText, sdk }) {
    this.stream = stream;
    this.uuid = uuid;
    this.onText = onText;
    this.sdk = sdk;
    this.recognizer = null;
    this.starting = null;
    this.failed = false;
    this.reset();
  }

  reset() {
    this.phrases = [];     // finalized phrases: [{ text, finishedAt }] (performance.now())
    this.interim = null;   // phrase being recognized: { text }
    this.markAt = null;    // performance.now() when the answer started
  }

  // Starts recognizing for a new question (no-op if already running).
  startQuestion() {
    if (this.recognizer || this.starting || this.failed) return this.starting;
    this.starting = this.start().catch((err) => {
      console.warn("Live transcription failed to start - using recorded answers:", err?.message || err);
      this.failed = true;
      this.recognizer = null;
    }).finally(() => { this.starting = null; });
    return this.starting;
  }

  async start() {
    const { sdk } = this;
    const { token, region, language } = await getToken(this.uuid);
    const config = sdk.SpeechConfig.fromAuthorizationToken(token, region);
    config.speechRecognitionLanguage = language || "en-IN";
    config.setProfanity(sdk.ProfanityOption.Raw);
    // A copy of the mic stream: the SDK stops its stream's tracks when it's
    // done, and the original is still needed for voice detection.
    const audio = sdk.AudioConfig.fromStreamInput(this.stream.clone());
    const recognizer = new sdk.SpeechRecognizer(config, audio);
    this.reset();
    recognizer.recognizing = (_, e) => {
      this.interim = { text: e.result.text };
      this.emit();
    };
    recognizer.recognized = (_, e) => {
      if (e.result.reason === sdk.ResultReason.RecognizedSpeech && e.result.text) {
        // When it was finished by the browser's clock - not Azure's audio
        // offset, which can lag behind real time and used to drop the start
        // of answers.
        this.phrases.push({ text: e.result.text, finishedAt: performance.now() });
      }
      this.interim = null;
      this.emit();
    };
    recognizer.canceled = (_, e) => {
      if (e.reason === sdk.CancellationReason.Error) {
        console.warn("Live transcription stopped - using recorded answers:", e.errorDetails);
        this.failed = true;
      }
      this.interim = null;
    };
    this.recognizer = recognizer;
    await new Promise((resolve, reject) => recognizer.startContinuousRecognitionAsync(resolve, reject));
  }

  // The candidate started answering now.
  mark() {
    if (!this.recognizer && !this.starting) this.startQuestion();
    this.markAt = performance.now();
  }

  // The answer's text so far: phrases still going on or finished after the
  // answer started, + the one being recognized.
  text() {
    const from = this.markAt === null ? -Infinity : this.markAt - MARK_LEAD_MS;
    const parts = this.phrases.filter((p) => p.finishedAt >= from).map((p) => p.text);
    if (this.interim?.text) parts.push(this.interim.text);
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }

  emit() {
    if (this.markAt !== null) this.onText?.(this.text());
  }

  // The finished answer's text: waits briefly for Azure to finalize the
  // last phrase. null = live transcription didn't work (use the recording).
  async finishAnswer() {
    // Still connecting (e.g. a stalled network): don't hold the answer up.
    if (this.starting) await Promise.race([this.starting, new Promise((r) => setTimeout(r, START_WAIT_MS))]);
    if (this.failed || !this.recognizer || this.starting) return null;
    const until = performance.now() + FINISH_WAIT_MS;
    while (this.interim && performance.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return this.failed ? null : this.text();
  }

  // The answer was sent: stop until the next question (saves Azure time).
  async stop() {
    const recognizer = this.recognizer;
    this.recognizer = null;
    this.markAt = null;
    if (!recognizer) return;
    await new Promise((resolve) => recognizer.stopContinuousRecognitionAsync(resolve, resolve));
    try { recognizer.close(); } catch { /* already closed */ }
  }

  dispose() {
    this.failed = true; // no restarts
    return this.stop();
  }
}
