// Streamed interviewer audio (streaming TTS). The server sends each reply's
// audio as MP3 chunks on the socket ("speech" events: { id, seq, audio,
// visemes, final }) while Azure is still synthesizing it. The reply itself
// only says { speechData: { stream: id } }; chunks may arrive before or after
// it, so they're collected here by id.
//
// attachStream() plays a stream through a normal <audio> element via
// MediaSource, so everything that watches the element (lip-sync by
// currentTime, "has the interviewer finished?", barge-in pause) works as for
// a finished clip.

const streams = new Map(); // id -> { chunks: [Uint8Array], visemes: [], done, error, fallback, listeners, createdAt }
const KEEP_MS = 2 * 60 * 1000;
// No sound this long after a streamed reply arrived = something's wrong
// (Azure slow or failing, audio blocked or undecodable): use a fallback voice.
export const STREAM_START_TIMEOUT_MS = 6000;
export const STREAM_MAX_WAIT_MS = 15000;

export function supportsSpeechStreaming() {
  try {
    return typeof window !== "undefined" && Boolean(window.MediaSource) && window.MediaSource.isTypeSupported("audio/mpeg");
  } catch {
    return false;
  }
}

function getStream(id) {
  let stream = streams.get(id);
  if (!stream) {
    stream = { chunks: [], visemes: [], done: false, error: false, listeners: new Set(), createdAt: Date.now() };
    streams.set(id, stream);
    // forget streams nobody needs any more
    for (const [key, s] of streams) if (Date.now() - s.createdAt > KEEP_MS) streams.delete(key);
  }
  return stream;
}

// The live lip-sync array of stream `id` (grows as its chunks arrive).
export function streamVisemes(id) {
  return getStream(id).visemes;
}

// A "speech" socket event.
export function handleSpeechEvent(event) {
  if (!event?.id) return;
  const stream = getStream(event.id);
  const bytes = event.audio ? new Uint8Array(event.audio) : null;
  if (bytes && bytes.byteLength) stream.chunks.push(bytes);
  if (Array.isArray(event.visemes) && event.visemes.length) stream.visemes.push(...event.visemes);
  if (event.final) {
    stream.done = true;
    stream.error = Boolean(event.error);
    // On a server-side streaming failure the server may send the reply as a
    // finished clip instead: { audioFilePath, visemes }.
    stream.fallback = event.fallback || null;
  }
  stream.listeners.forEach((fn) => fn());
}

// Plays stream `id` through `audio`. Returns { visemes, dispose }: `visemes`
// is a live array that grows as lip-sync data arrives. `onProblem(reason,
// fallbackClip)` is called (at most once) if the stream fails, the audio
// can't be played, or nothing is heard STREAM_START_TIMEOUT_MS after
// attaching; the caller then switches to a fallback voice.
export function attachStream(audio, id, { onProblem } = {}) {
  const stream = getStream(id);
  let reported = false;
  const report = (reason, info = {}) => {
    if (reported) return;
    reported = true;
    onProblem?.(reason, stream.fallback || null, info);
  };
  const mediaSource = new window.MediaSource();
  const url = URL.createObjectURL(mediaSource);
  audio.src = url;
  audio.dataset.speechKey = `stream:${id}`;
  let buffer = null;
  let appended = 0;
  let ended = false;
  const pump = () => {
    if (stream.error && audio.currentTime === 0) {
      report("the server could not stream the voice");
      return;
    }
    if (!buffer || buffer.updating || mediaSource.readyState !== "open") return;
    if (appended < stream.chunks.length) {
      try {
        buffer.appendBuffer(stream.chunks[appended++]);
      } catch (err) {
        console.warn("Could not queue the interviewer's audio:", err.message);
        report(`audio chunk rejected (${err.message})`);
      }
      return; // continues on "updateend"
    }
    if (stream.done && !ended) {
      ended = true;
      try {
        mediaSource.endOfStream();
      } catch {
        /* already ended */
      }
    }
  };
  mediaSource.addEventListener("sourceopen", () => {
    try {
      buffer = mediaSource.addSourceBuffer("audio/mpeg");
      buffer.addEventListener("updateend", pump);
      pump();
    } catch (err) {
      console.warn("Streaming audio is not supported here:", err.message);
      report(`streaming audio not supported (${err.message})`);
    }
  }, { once: true });
  const onError = () => report(`audio error ${audio.error?.code || ""} ${audio.error?.message || ""}`.trim());
  audio.addEventListener("error", onError);
  // Checks once a second from STREAM_START_TIMEOUT_MS on. Audio that is still
  // arriving and not yet playable (a slow connection) gets up to
  // STREAM_MAX_WAIT_MS before it counts as a problem.
  const attachedAt = Date.now();
  let watchdog = null;
  const check = () => {
    watchdog = null;
    // Blocked by the browser's autoplay rule: the candidate gets a "click to
    // hear" button - another voice would be blocked too.
    if (audio.currentTime > 0 || audio.dataset.stopped || audio.dataset.blocked) return;
    if (!stream.chunks.length) {
      report("no audio arrived");
      return;
    }
    const playable = audio.readyState >= 2; // HAVE_CURRENT_DATA
    if (!playable && !stream.done && Date.now() - attachedAt < STREAM_MAX_WAIT_MS) {
      watchdog = setTimeout(check, 1000);
      return;
    }
    report(`audio arrived (${stream.chunks.length} chunks${playable ? "" : ", not playable yet"}) but did not play`, { dataArrived: playable });
  };
  watchdog = setTimeout(check, STREAM_START_TIMEOUT_MS);
  stream.listeners.add(pump);
  pump(); // the stream may already have failed
  return {
    visemes: stream.visemes,
    dispose() {
      reported = true;
      if (watchdog) clearTimeout(watchdog);
      audio.removeEventListener("error", onError);
      stream.listeners.delete(pump);
      URL.revokeObjectURL(url);
    },
  };
}

// Has this page been clicked or typed in yet? Browsers only allow sound after
// that ("autoplay" rule). true/false, or null if the browser can't tell.
export function pageActivated() {
  const ua = typeof navigator !== "undefined" ? navigator.userActivation : null;
  return ua ? Boolean(ua.hasBeenActive) : null;
}

// The browser won't play `audio` until the candidate clicks: ask for a click
// (UserInput shows a "Click to hear the question" button on this event).
// `onFail` runs if it still can't play after the click.
export function requestClickToPlay(audio, onFail) {
  if (typeof window === "undefined" || audio.dataset.blocked) return;
  audio.dataset.blocked = "1";
  // After the current render's effects (one of them clears an old button).
  setTimeout(() => window.dispatchEvent(new CustomEvent("iq:audio-blocked", {
    detail: {
      play: () => {
        delete audio.dataset.blocked;
        return Promise.resolve(audio.play()).catch((err) => {
          onFail?.(err);
          throw err;
        });
      },
    },
  })), 0);
}

// The key identifying a reply's audio: "stream:<id>", the clip's URL, or -
// for a reply that has text but no audio (text-to-speech failed on the
// server) - "voice:<replyId>", spoken by the browser's own voice.
export function speechKeyOf(speechData, reply = null) {
  if (speechData?.stream) return `stream:${speechData.stream}`;
  if (speechData?.audioFilePath) return speechData.audioFilePath;
  if (reply?.replyId && String(reply.response || "").trim()) return `voice:${reply.replyId}`;
  return null;
}

// Last resort: the browser's built-in voice (Web Speech API) reads `text`.
// Returns an object that behaves enough like an <audio> element (paused,
// ended, currentTime, pause(), "ended" event) for the rest of the app, or
// null if the browser has no speech synthesis.
export function speakWithBrowserVoice(text, key) {
  const synth = typeof window !== "undefined" ? window.speechSynthesis : null;
  if (!synth || typeof window.SpeechSynthesisUtterance !== "function" || !String(text || "").trim()) return null;
  const listeners = new Set();
  let startedAt = null;
  const voice = {
    dataset: { speechKey: key, fallback: "browser" },
    src: "",
    error: null,
    paused: false,
    ended: false,
    get currentTime() {
      if (startedAt === null) return 0;
      return (performance.now() - startedAt) / 1000;
    },
    set currentTime(_) { /* can't seek */ },
    play: () => Promise.resolve(),
    pause() {
      if (this.ended) return;
      this.paused = true;
      synth.cancel();
    },
    addEventListener: (type, fn) => type === "ended" && listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
  };
  const finish = () => {
    if (voice.ended) return;
    voice.ended = true;
    voice.paused = true;
    listeners.forEach((fn) => fn());
  };
  const utterance = new window.SpeechSynthesisUtterance(String(text));
  const english = synth.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
  utterance.voice = english.find((v) => /en[-_]IN/i.test(v.lang)) || english.find((v) => /en[-_]US/i.test(v.lang)) || english[0] || null;
  utterance.lang = utterance.voice?.lang || "en-US";
  utterance.onstart = () => { startedAt = performance.now(); };
  utterance.onend = finish;
  utterance.onerror = finish;
  // Some browsers never fire "end": stop waiting after a generous estimate.
  const words = String(text).split(/\s+/).length;
  setTimeout(finish, (words / 2 + 6) * 1000);
  synth.cancel();
  synth.speak(utterance);
  startedAt = startedAt ?? performance.now(); // counts as moving while it talks
  return voice;
}

// Is `audio` currently playing the speech with this key?
export function isSpeechAudio(audio, key) {
  if (!audio || !key) return false;
  return audio.dataset?.speechKey === key || audio.src === key;
}
