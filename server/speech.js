// Text-to-speech for the interviewer (Azure Speech SDK), in two modes:
//
//   baseline (SPEED_OPTIMIZATIONS=false) - the original behaviour: the whole
//     reply is synthesized in one call, after the reply text is known.
//   fast (default) - a reply is split into segments (acknowledgement, round
//     transition, question). Segments are synthesized as raw PCM, cached in
//     memory, and joined into one WAV. Fixed phrases are also cached on disk,
//     and the session prefetches the next planned question while the
//     candidate is still answering, so moving to a new main question usually
//     needs no speech synthesis at all.
//
// Either way the client gets { audioFilePath, visemes } for one WAV file.
const sdk = require("microsoft-cognitiveservices-speech-sdk");
const dotenv = require("dotenv");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

dotenv.config({ override: true });

if (!process.env.AZURE_SPEECH_KEY || !process.env.AZURE_SPEECH_REGION) {
    throw new Error("AZURE_SPEECH_KEY / AZURE_SPEECH_REGION is not set in server/.env");
}

const VOICE_NAME = "en-US-RogerNeural";
const PUBLIC_DIR = path.join(__dirname, "public");
const AUDIO_DIR = path.join(PUBLIC_DIR, "temp", "audio");
const DISK_CACHE_DIR = path.join(__dirname, ".cache", "tts");
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const SAMPLE_RATE = 16000; // Raw16Khz16BitMonoPcm
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000;
const MEMORY_CACHE_LIMIT = 300; // segments (~100-300 KB each)
const AUDIO_MAX_AGE_MS = 2 * 60 * 60 * 1000;
fs.mkdirSync(AUDIO_DIR, { recursive: true });

// Read at call time so it can be switched per server start (and in tests).
const isFast = () => process.env.SPEED_OPTIMIZATIONS !== "false";
const speedMode = () => (isFast() ? "fast" : "baseline");

// ---------------------------------------------------------------- text

// The model sometimes adds markdown even when told not to; strip it so the
// stored text and the spoken audio are plain sentences.
function stripMarkdown(text) {
    if (!text) return "";
    return String(text)
        .replace(/^#{1,6}\s+/gm, '')          // headers
        .replace(/^\s*[-*+]\s+/gm, '')        // bullet list markers
        .replace(/^\s*\d+[.)]\s+/gm, '')      // numbered list markers
        .replace(/[*_`#]/g, '')               // bold/italic/code/leftover header markers
        .replace(/\s+/g, ' ')
        .trim();
}

// TTS reads text literally, so markdown symbols get spoken as words. Strip
// markdown and XML-escape what's left so it's safe to embed in SSML.
function sanitizeForSpeech(text) {
    return stripMarkdown(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const ssmlFor = (text) =>
    `<speak version="1.0" xmlns="https://www.w3.org/2001/10/synthesis" xml:lang="en-US"><voice name="${VOICE_NAME}">${sanitizeForSpeech(text)}</voice></speak>`;

// ---------------------------------------------------------------- Azure calls

const speechConfig = sdk.SpeechConfig.fromSubscription(process.env.AZURE_SPEECH_KEY, process.env.AZURE_SPEECH_REGION);
speechConfig.speechSynthesisVoiceName = VOICE_NAME;

const pcmConfig = sdk.SpeechConfig.fromSubscription(process.env.AZURE_SPEECH_KEY, process.env.AZURE_SPEECH_REGION);
pcmConfig.speechSynthesisVoiceName = VOICE_NAME;
pcmConfig.speechSynthesisOutputFormat = sdk.SpeechSynthesisOutputFormat.Raw16Khz16BitMonoPcm;

function runSynthesis(synthesizer, text, onDone) {
    const visemes = [];
    synthesizer.visemeReceived = (s, e) => {
        visemes.push({ visemeId: e.visemeId, audioOffset: e.audioOffset / 10000 }); // ms
    };
    return new Promise((resolve, reject) => {
        synthesizer.speakSsmlAsync(
            ssmlFor(text),
            (result) => {
                synthesizer.close();
                if (result.reason === sdk.ResultReason.SynthesizingAudioCompleted) resolve(onDone(result, visemes));
                else reject(new Error(result.errorDetails || "Speech synthesis failed."));
            },
            (error) => {
                synthesizer.close();
                reject(new Error(String(error)));
            }
        );
    });
}

// Baseline: the whole text straight to a WAV file.
function synthesizeFile(text) {
    const fileName = `${crypto.randomUUID()}.wav`;
    const audioConfig = sdk.AudioConfig.fromAudioFileOutput(path.join(AUDIO_DIR, fileName));
    return runSynthesis(new sdk.SpeechSynthesizer(speechConfig, audioConfig), text, (result, visemes) => ({
        audioFilePath: `${PUBLIC_BASE_URL}/temp/audio/${fileName}`,
        visemes,
    }));
}

// Fast: one segment as raw PCM in memory.
function synthesizePcm(text) {
    const audioConfig = sdk.AudioConfig.fromStreamOutput(sdk.AudioOutputStream.createPullStream());
    return runSynthesis(new sdk.SpeechSynthesizer(pcmConfig, audioConfig), text, (result, visemes) => {
        const pcm = Buffer.from(result.audioData);
        return { pcm, visemes, durationMs: pcm.length / BYTES_PER_MS };
    });
}

// ---------------------------------------------------------------- streaming (MP3)
//
// Streaming mode (STREAMING_TTS, on by default in fast mode): the reply's audio
// is sent to the browser in MP3 chunks as Azure produces them, so the
// interviewer starts talking ~0.2 s after synthesis starts instead of after the
// whole reply is ready. MP3 frames are independent, so pieces synthesized
// separately can simply be sent one after the other.
const streamingTtsEnabled = () => isFast() && process.env.STREAMING_TTS !== "false";

const mp3Config = sdk.SpeechConfig.fromSubscription(process.env.AZURE_SPEECH_KEY, process.env.AZURE_SPEECH_REGION);
mp3Config.speechSynthesisVoiceName = VOICE_NAME;
mp3Config.speechSynthesisOutputFormat = sdk.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3;

// One piece of text as MP3. `onChunk(buffer, newVisemes)` is called as audio
// arrives; resolves to { visemes, durationMs } when done.
function synthesizeMp3(text, onChunk) {
    const synthesizer = new sdk.SpeechSynthesizer(mp3Config, sdk.AudioConfig.fromStreamOutput(sdk.AudioOutputStream.createPullStream()));
    const visemes = [];
    let sentVisemes = 0;
    synthesizer.visemeReceived = (s, e) => {
        visemes.push({ visemeId: e.visemeId, audioOffset: e.audioOffset / 10000 }); // ms
    };
    synthesizer.synthesizing = (s, e) => {
        const data = e.result?.audioData;
        if (!data || !data.byteLength) return;
        onChunk(Buffer.from(data), visemes.slice(sentVisemes));
        sentVisemes = visemes.length;
    };
    return new Promise((resolve, reject) => {
        synthesizer.speakSsmlAsync(
            ssmlFor(text),
            (result) => {
                synthesizer.close();
                if (result.reason !== sdk.ResultReason.SynthesizingAudioCompleted) {
                    reject(new Error(result.errorDetails || "Speech synthesis failed."));
                    return;
                }
                if (sentVisemes < visemes.length) onChunk(Buffer.alloc(0), visemes.slice(sentVisemes));
                resolve({ visemes, durationMs: result.audioDuration / 10000 });
            },
            (error) => {
                synthesizer.close();
                reject(new Error(String(error)));
            }
        );
    });
}

const deps = { synthesizeFile, synthesizePcm, synthesizeMp3 };

// ---------------------------------------------------------------- segment cache

const memory = new Map(); // key -> Promise<{ pcm, visemes, durationMs }>
const keyOf = (text) => crypto.createHash("sha1").update(`${VOICE_NAME}|pcm16k|${stripMarkdown(text)}`).digest("hex");

function readDisk(key) {
    try {
        const pcm = fs.readFileSync(path.join(DISK_CACHE_DIR, `${key}.pcm`));
        const { visemes } = JSON.parse(fs.readFileSync(path.join(DISK_CACHE_DIR, `${key}.json`), "utf8"));
        return { pcm, visemes, durationMs: pcm.length / BYTES_PER_MS };
    } catch {
        return null;
    }
}

function writeDisk(key, segment) {
    try {
        fs.mkdirSync(DISK_CACHE_DIR, { recursive: true });
        fs.writeFileSync(path.join(DISK_CACHE_DIR, `${key}.pcm`), segment.pcm);
        fs.writeFileSync(path.join(DISK_CACHE_DIR, `${key}.json`), JSON.stringify({ visemes: segment.visemes }));
    } catch (err) {
        console.error("Could not write TTS disk cache:", err.message);
    }
}

// Audio for one piece of text. `persist` also keeps it on disk across server
// restarts - only for fixed phrases (acknowledgements, round transitions).
function segment(text, { persist = false } = {}) {
    const key = keyOf(text);
    if (memory.has(key)) {
        const hit = memory.get(key);
        memory.delete(key); // move to the end (most recently used)
        memory.set(key, hit);
        return hit;
    }
    const promise = (async () => {
        const fromDisk = persist ? readDisk(key) : null;
        if (fromDisk) return fromDisk;
        const fresh = await deps.synthesizePcm(text);
        if (persist) writeDisk(key, fresh);
        return fresh;
    })();
    memory.set(key, promise);
    promise.catch(() => memory.delete(key));
    while (memory.size > MEMORY_CACHE_LIMIT) memory.delete(memory.keys().next().value);
    return promise;
}

// MP3 pieces for streaming: a "job" per text holds the chunks received so far,
// so a reply can start sending a piece that's still being synthesized (e.g. a
// prefetched question) and pick up the rest as it arrives.
//   job = { chunks: [Buffer], visemes, durationMs, done, error, listeners, promise }
const mp3Memory = new Map();
const SYNTH_TIMEOUT_MS = 30000;
const mp3KeyOf = (text) => crypto.createHash("sha1").update(`${VOICE_NAME}|mp3-24k-48k|${stripMarkdown(text)}`).digest("hex");

function readDiskMp3(key) {
    try {
        const mp3 = fs.readFileSync(path.join(DISK_CACHE_DIR, `${key}.mp3`));
        const { visemes, durationMs } = JSON.parse(fs.readFileSync(path.join(DISK_CACHE_DIR, `${key}.mp3.json`), "utf8"));
        return { mp3, visemes, durationMs };
    } catch {
        return null;
    }
}

function writeDiskMp3(key, job) {
    try {
        fs.mkdirSync(DISK_CACHE_DIR, { recursive: true });
        fs.writeFileSync(path.join(DISK_CACHE_DIR, `${key}.mp3`), Buffer.concat(job.chunks));
        fs.writeFileSync(path.join(DISK_CACHE_DIR, `${key}.mp3.json`), JSON.stringify({ visemes: job.visemes, durationMs: job.durationMs }));
    } catch (err) {
        console.error("Could not write TTS disk cache:", err.message);
    }
}

function mp3Job(text, { persist = false } = {}) {
    const key = mp3KeyOf(text);
    if (mp3Memory.has(key)) {
        const hit = mp3Memory.get(key);
        mp3Memory.delete(key); // most recently used
        mp3Memory.set(key, hit);
        return hit;
    }
    const job = { chunks: [], visemes: [], durationMs: 0, done: false, error: null, listeners: new Set() };
    const notify = () => job.listeners.forEach((fn) => fn());
    const fromDisk = persist ? readDiskMp3(key) : null;
    if (fromDisk) {
        Object.assign(job, { chunks: [fromDisk.mp3], visemes: fromDisk.visemes, durationMs: fromDisk.durationMs, done: true });
        job.promise = Promise.resolve(job);
    } else {
        // A stalled Azure call must not leave this piece (and every later reply
        // that uses it) waiting forever.
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("Speech synthesis timed out")), SYNTH_TIMEOUT_MS);
        });
        job.promise = Promise.race([deps.synthesizeMp3(stripMarkdown(text), (chunk, newVisemes) => {
            if (job.done) return; // arrived after a timeout
            if (chunk.length) job.chunks.push(chunk);
            job.visemes.push(...newVisemes);
            notify();
        }), timeout]).finally(() => clearTimeout(timer)).then(
            (result) => {
                job.durationMs = result.durationMs;
                if (result.visemes.length > job.visemes.length) job.visemes.push(...result.visemes.slice(job.visemes.length));
                job.done = true;
                if (persist) writeDiskMp3(key, job);
                notify();
                return job;
            },
            (err) => {
                job.error = err;
                job.done = true;
                mp3Memory.delete(key);
                notify();
                throw err;
            }
        );
        job.promise.catch(() => {}); // failures are handled by whoever waits for the job
    }
    mp3Memory.set(key, job);
    while (mp3Memory.size > MEMORY_CACHE_LIMIT) mp3Memory.delete(mp3Memory.keys().next().value);
    return job;
}

// Streams `parts` ([{ text, persist? }]) as one utterance. All pieces are
// synthesized at once, but sent in order: `emit({ seq, audio, visemes,
// final })` with viseme offsets from the start of the utterance. Resolves to
// { mp3, visemes, durationMs, ttsMs (until the first audio was sent),
// segments, cachedSegments }.
async function speakStream(parts, emit) {
    const started = Date.now();
    const pieces = parts.map((p) => ({ ...p, text: stripMarkdown(p.text) })).filter((p) => p.text);
    const cachedSegments = pieces.filter((p) => mp3Memory.get(mp3KeyOf(p.text))?.done || (p.persist && fs.existsSync(path.join(DISK_CACHE_DIR, `${mp3KeyOf(p.text)}.mp3`)))).length;
    const jobs = pieces.map((p) => mp3Job(p.text, { persist: p.persist }));
    const allAudio = [];
    const allVisemes = [];
    let offsetMs = 0;
    let seq = 0;
    let firstAudioAt = null;
    for (const job of jobs) {
        let sentChunks = 0;
        let sentVisemes = 0;
        await new Promise((resolve, reject) => {
            const pump = () => {
                const audio = Buffer.concat(job.chunks.slice(sentChunks));
                sentChunks = job.chunks.length;
                const visemes = job.visemes.slice(sentVisemes).map((v) => ({ visemeId: v.visemeId, audioOffset: v.audioOffset + offsetMs }));
                sentVisemes = job.visemes.length;
                if (audio.length || visemes.length) {
                    if (audio.length && firstAudioAt === null) firstAudioAt = Date.now();
                    emit({ seq: seq++, audio, visemes, final: false });
                    allAudio.push(audio);
                    allVisemes.push(...visemes);
                }
                if (job.done) {
                    job.listeners.delete(pump);
                    if (job.error) reject(job.error);
                    else resolve();
                }
            };
            job.listeners.add(pump);
            pump();
        });
        offsetMs += job.durationMs;
    }
    emit({ seq: seq++, audio: Buffer.alloc(0), visemes: [], final: true, durationMs: offsetMs });
    return {
        mp3: Buffer.concat(allAudio),
        visemes: allVisemes,
        durationMs: offsetMs,
        ttsMs: (firstAudioAt ?? Date.now()) - started,
        segments: pieces.length,
        cachedSegments,
    };
}

// A finished streamed utterance as a file (for a replay after a reconnect).
async function saveMp3(mp3) {
    const fileName = `${crypto.randomUUID()}.mp3`;
    await fs.promises.writeFile(path.join(AUDIO_DIR, fileName), mp3);
    return `${PUBLIC_BASE_URL}/temp/audio/${fileName}`;
}

// Start synthesizing now so it's ready later (fast mode only). Never throws.
// `format` "mp3" fills the streaming cache, otherwise the PCM one.
function warm(text, { format = "pcm", ...options } = {}) {
    if (!isFast() || !stripMarkdown(text)) return;
    if (format === "mp3") {
        mp3Job(text, options).promise.catch((err) => console.error("TTS prefetch failed:", err.message));
        return;
    }
    segment(text, options).catch((err) => console.error("TTS prefetch failed:", err.message));
}

const isCached = (text) => memory.has(keyOf(text));

function wavHeader(dataLength) {
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + dataLength, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16); // PCM chunk size
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(1, 22); // mono
    header.writeUInt32LE(SAMPLE_RATE, 24);
    header.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
    header.writeUInt16LE(2, 32); // block align
    header.writeUInt16LE(16, 34); // bits per sample
    header.write("data", 36);
    header.writeUInt32LE(dataLength, 40);
    return header;
}

// ---------------------------------------------------------------- public API

// Speaks `parts` ([{ text, persist? }]) as one clip. Returns
// { speechData: { audioFilePath, visemes }, ttsMs, segments, cachedSegments }.
async function speak(parts) {
    const started = Date.now();
    const pieces = parts.map((p) => ({ ...p, text: stripMarkdown(p.text) })).filter((p) => p.text);

    if (!isFast()) {
        const speechData = await deps.synthesizeFile(pieces.map((p) => p.text).join(" "));
        return { speechData, ttsMs: Date.now() - started, segments: 1, cachedSegments: 0 };
    }

    const cachedSegments = pieces.filter((p) => isCached(p.text)).length;
    const segments = await Promise.all(pieces.map((p) => segment(p.text, { persist: p.persist })));
    const visemes = [];
    let offsetMs = 0;
    for (const s of segments) {
        for (const v of s.visemes) visemes.push({ visemeId: v.visemeId, audioOffset: v.audioOffset + offsetMs });
        offsetMs += s.durationMs;
    }
    const pcm = Buffer.concat(segments.map((s) => s.pcm));
    const fileName = `${crypto.randomUUID()}.wav`;
    await fs.promises.writeFile(path.join(AUDIO_DIR, fileName), Buffer.concat([wavHeader(pcm.length), pcm]));
    return {
        speechData: { audioFilePath: `${PUBLIC_BASE_URL}/temp/audio/${fileName}`, visemes },
        ttsMs: Date.now() - started,
        segments: pieces.length,
        cachedSegments,
    };
}

// Old reply audio is only needed while it plays; delete files over 2 hours old.
function cleanOldAudio() {
    fs.readdir(AUDIO_DIR, (err, files) => {
        if (err) return;
        const cutoff = Date.now() - AUDIO_MAX_AGE_MS;
        for (const f of files) {
            const file = path.join(AUDIO_DIR, f);
            fs.stat(file, (statErr, st) => {
                if (!statErr && st.isFile() && st.mtimeMs < cutoff) fs.unlink(file, () => {});
            });
        }
    });
}
setInterval(cleanOldAudio, 30 * 60 * 1000).unref();

module.exports = {
    speak,
    speakStream,
    saveMp3,
    streamingTtsEnabled,
    warm,
    isFast,
    speedMode,
    stripMarkdown,
    sanitizeForSpeech,
    wavHeader,
    AUDIO_DIR,
    _deps: deps,
    _memory: memory,
    _mp3Memory: mp3Memory,
};
