// Checks streaming speech against the real Azure Speech service, using the
// keys in server/.env (they are never printed):
//   1. the token the browser uses for live transcription
//   2. live transcription (STT): Azure speaks a sentence, then transcribes it
//   3. streaming voice (TTS): time to the first MP3 chunk vs the whole clip
//
//   cd server
//   npm run check:speech
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), override: true });
const sdk = require("microsoft-cognitiveservices-speech-sdk");

const KEY = process.env.AZURE_SPEECH_KEY;
const REGION = process.env.AZURE_SPEECH_REGION;
const LANGUAGE = process.env.AZURE_STT_LANGUAGE || "en-IN";
const VOICE = "en-US-RogerNeural";
const SENTENCE = "I used Redis to cache the results of slow database queries.";

const ok = (msg) => console.log(`  OK    ${msg}`);
// Every Azure call gets 20 s - a bad key or a blocked connection can otherwise hang.
const withTimeout = (promise, what) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after 20 s (wrong key/region, or the connection is blocked)`)), 20000)),
]);
const keepAlive = setInterval(() => {}, 1000); // wait for the Azure calls even if their connection stalls
const bad = (msg) => { console.log(`  FAIL  ${msg}`); process.exitCode = 1; };

function synthesize(format, onChunk) {
  const config = sdk.SpeechConfig.fromSubscription(KEY, REGION);
  config.speechSynthesisVoiceName = VOICE;
  config.speechSynthesisOutputFormat = format;
  const synth = new sdk.SpeechSynthesizer(config, sdk.AudioConfig.fromStreamOutput(sdk.AudioOutputStream.createPullStream()));
  if (onChunk) synth.synthesizing = (s, e) => e.result.audioData?.byteLength && onChunk(Buffer.from(e.result.audioData));
  return new Promise((resolve, reject) => synth.speakTextAsync(SENTENCE, (r) => {
    synth.close();
    if (r.reason === sdk.ResultReason.SynthesizingAudioCompleted) resolve(r);
    else reject(new Error(r.errorDetails || "synthesis failed"));
  }, (e) => { synth.close(); reject(new Error(String(e))); }));
}

function recognize(pcm) {
  const config = sdk.SpeechConfig.fromSubscription(KEY, REGION);
  config.speechRecognitionLanguage = LANGUAGE;
  const push = sdk.AudioInputStream.createPushStream(sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
  push.write(pcm); push.close();
  const rec = new sdk.SpeechRecognizer(config, sdk.AudioConfig.fromStreamInput(push));
  return new Promise((resolve, reject) => rec.recognizeOnceAsync((r) => { rec.close(); resolve(r); }, (e) => { rec.close(); reject(new Error(String(e))); }));
}

(async () => {
  console.log(`Azure Speech check - region ${REGION || "(not set)"}, transcription language ${LANGUAGE}\n`);
  if (!KEY || !REGION) { bad("AZURE_SPEECH_KEY / AZURE_SPEECH_REGION missing in server/.env"); return; }

  console.log("1. Token for live transcription (what the browser gets)");
  try {
    const t0 = Date.now();
    const res = await fetch(`https://${REGION}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, { method: "POST", headers: { "Ocp-Apim-Subscription-Key": KEY, "Content-Length": "0" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const token = await res.text();
    ok(`token issued in ${Date.now() - t0} ms (${token.length} characters)`);
  } catch (err) { bad(`token request failed: ${err.message}`); }

  console.log("\n2. Live transcription (Azure speaks a sentence, then transcribes it)");
  try {
    const spoken = await withTimeout(synthesize(sdk.SpeechSynthesisOutputFormat.Raw16Khz16BitMonoPcm), "speaking the test sentence");
    const t0 = Date.now();
    const result = await withTimeout(recognize(Buffer.from(spoken.audioData)), "transcription");
    if (result.reason === sdk.ResultReason.RecognizedSpeech) {
      ok(`heard "${result.text}" (${Date.now() - t0} ms for ${(spoken.audioDuration / 1e7).toFixed(1)} s of audio)`);
      const words = (s) => s.toLowerCase().replace(/[^a-z ]/g, "").split(" ").filter(Boolean);
      const expected = new Set(words(SENTENCE));
      const match = words(result.text).filter((w) => expected.has(w)).length / expected.size;
      match >= 0.8 ? ok(`${Math.round(match * 100)}% of the words right`) : bad(`only ${Math.round(match * 100)}% of the words right`);
    } else {
      bad(`nothing recognized (reason ${sdk.ResultReason[result.reason]}${result.errorDetails ? `: ${result.errorDetails}` : ""})`);
    }
  } catch (err) { bad(`transcription failed: ${err.message}`); }

  console.log("\n3. Streaming voice (time until the interviewer can start talking)");
  try {
    const t0 = Date.now();
    let first = null; let bytes = 0; let head = null;
    const r = await withTimeout(synthesize(sdk.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3, (chunk) => {
      if (first === null) { first = Date.now() - t0; head = chunk.subarray(0, 3); }
      bytes += chunk.length;
    }), "streaming synthesis");
    const total = Date.now() - t0;
    const mp3 = head && (head.toString("latin1") === "ID3" || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0));
    mp3 ? ok("audio arrives as MP3 chunks") : bad("first chunk doesn't look like MP3");
    ok(`first audio after ${first} ms, whole clip after ${total} ms (${(r.audioDuration / 1e7).toFixed(1)} s of speech, ${bytes} bytes)`);
    console.log(`        -> streaming lets the interviewer start ~${total - first} ms sooner for a sentence like this`);
  } catch (err) { bad(`streaming synthesis failed: ${err.message}`); }

  console.log(process.exitCode ? "\nSome checks failed - streaming falls back to the old path automatically, but see above." : "\nAll checks passed.");
  clearInterval(keepAlive);
  process.exit(process.exitCode || 0);
})();
