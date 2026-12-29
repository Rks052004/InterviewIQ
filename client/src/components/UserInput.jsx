import React, { useState, useEffect, useRef } from "react";
import { useChatbot } from "./useChatbot";
import { chatbotService } from "./chatbotService";
import { LiveTranscriber } from "../utils/liveTranscriber";
import { speechKeyOf, isSpeechAudio } from "../utils/speechStream";
import { Mic, MicOff, Keyboard, Volume2 } from "lucide-react";
import '../pages/Advance.css';

const SpeechRecognitionApi =
  typeof window !== "undefined" &&
  (window.SpeechRecognition || window.webkitSpeechRecognition);

// Voice-activity-detection tuning. RMS is computed from time-domain audio
// samples normalized to [-1, 1]; ~0.02 is a good "silence floor" default
// for a typical laptop mic in a quiet room. Raise it if background noise
// keeps triggering false starts, lower it if quiet speech gets missed.
const VAD_SPEECH_RMS_THRESHOLD = 0.02;
// Silence that counts as "done answering". Long enough to pause and think:
// after VAD_SILENCE_WARN_MS a "sending in 2s... keep talking" countdown shows,
// and speaking again simply continues the same answer.
const VAD_SILENCE_MS = 3200;
const VAD_SILENCE_WARN_MS = 1200;
const VAD_MIN_SPEECH_MS = 300; // ignore blips shorter than this
// Barge-in (talking over the interviewer to interrupt them) is OFF: on laptop
// speakers the interviewer's own voice leaks into the mic, looks like the
// candidate speaking, cut the question off and got recorded as the "answer".
// The mic only listens once the question has finished playing.
const BARGE_IN_ENABLED = false;
// If it's switched on: only sustained, loud speech interrupts the interviewer.
const VAD_BARGE_IN_MS = 400;
const VAD_BARGE_IN_RMS = VAD_SPEECH_RMS_THRESHOLD * 1.5;
const VAD_POLL_MS = 100;
const TIMER_TICK_MS = 250;
const DEFAULT_TIME_LIMIT_SEC = 90;
// Live (Azure) text this short for this much speech means words were lost:
// use the recording (Whisper) instead. People say ~2-3 words per second.
const MIN_LIVE_WORDS_PER_VOICED_SEC = 0.6;
const MIN_VOICED_MS_TO_CHECK = 3000;

// Per-question answer state:
//   idle          - no question yet
//   waiting_audio - question received, interviewer still speaking (timer not started)
//   open          - answer timer running
//   sent          - answer captured and on its way; no more recording for this question
//   done          - interview over
const formatTime = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

const speechSecondsOf = (reply) => {
  const offsets = (reply?.speechData?.visemes || []).map((v) => Number(v.audioOffset) || 0);
  if (offsets.length) return Math.max(...offsets) / 1000 + 0.5;
  return String(reply?.response || "").split(/\s+/).filter(Boolean).length / 2.5;
};

const UserInput = ({
  setResponse,
  isChatbotReady,
  setIsChatbotReady,
  response,
  audioRef,
  round,
  onInitError,
  onRoundChange,
  onInterviewComplete,
  onClock,
  roundTimeUp = null, // id of the round whose time just ran out (from the Interview page)
}) => {
  const urlParams = new URLSearchParams(window.location.search);
  const [settings] = useState({
    job_title: urlParams.get("job_title") || "Software Engineer",
    company_name: urlParams.get("company_name") || "Google",
    interviewer_name: urlParams.get("interviewer_name") || "Jeyachandran J",
    resume_title: urlParams.get("resume_title") || 'all'
  });

  const { initChatbot, switchRound, sendMessage } = useChatbot(setResponse);

  const [liveTranscript, setLiveTranscript] = useState("");
  const [listening, setListening] = useState(false); // currently capturing an utterance
  const [micMuted, setMicMuted] = useState(false);
  const [status, setStatus] = useState("idle"); // idle | listening | thinking
  const [typedMode, setTypedMode] = useState(false);
  const [typedText, setTypedText] = useState("");
  const [turnError, setTurnError] = useState(null); // last error to show the candidate
  const [timerPhase, setTimerPhase] = useState(null); // null | waiting | running | sent | done
  const [timeLeft, setTimeLeft] = useState(null);
  const [audioBlocked, setAudioBlocked] = useState(null); // { play } when the browser blocked the interviewer's sound
  const [sendingIn, setSendingIn] = useState(null); // seconds until a paused answer is sent, or null
  const [notice, setNotice] = useState(null); // short note, e.g. "Question repeated"

  const micStreamRef = useRef(null);
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const vadTimerRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const isRecordingRef = useRef(false);
  const recordingStartRef = useRef(0);
  const voicedMsRef = useRef(0); // how long the current recording had speech in it
  const silenceStartRef = useRef(null);
  const speechStartRef = useRef(null); // start of the current loud stretch (barge-in)
  const sendingInRef = useRef(null);
  const micMutedRef = useRef(false);
  const speechRecognitionRef = useRef(null);
  // Live transcription with Azure (streaming STT); null = not available, so
  // answers are recorded and transcribed by Whisper instead.
  const liveSttRef = useRef(null);
  const sendQueueRef = useRef(Promise.resolve());
  const inputRef = useRef(null);

  // The question being answered and its timer.
  const currentQuestionRef = useRef(null); // { id, timeLimitSec, speechUrl, speechSec, receivedAt }
  const answerStateRef = useRef("idle");
  const answerStartRef = useRef(null);
  const completionRef = useRef(null); // { speechUrl, speechSec, receivedAt, fired }
  // Latency of the reply to the last answer (Feature 3), measured from the
  // moment the answer was finished until the interviewer's voice starts:
  // { questionId, inputMode, answerEndAt, transcribeRoundTripMs, transcribeMs, messageRoundTripMs, replyAt }
  const timingRef = useRef(null);

  // Parent callbacks kept in refs so they don't retrigger effects.
  const onRoundChangeRef = useRef(onRoundChange);
  onRoundChangeRef.current = onRoundChange;
  const onInterviewCompleteRef = useRef(onInterviewComplete);
  onInterviewCompleteRef.current = onInterviewComplete;
  const onClockRef = useRef(onClock);
  onClockRef.current = onClock;

  // `round` comes from the Interview page. roundRef lets the init effect read
  // the latest value; activeRoundRef is the round the server is running.
  const roundRef = useRef(round);
  roundRef.current = round;
  const activeRoundRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    const startRound = roundRef.current;
    initChatbot(startRound).then(({ reply, error }) => {
      if (cancelled) return;
      if (reply) {
        activeRoundRef.current = startRound;
        setResponse(reply); // the interviewer's opening question
      } else if (onInitError) {
        onInitError(error);
      }
      setIsChatbotReady(Boolean(reply));
    });
    return () => {
      cancelled = true;
    };
  }, [settings]);

  // When the Interview page moves to another round (its round timer or a
  // manual switch), restart the interviewer in that round. It's queued behind
  // any answer still being sent, so that answer stays paired with its question.
  useEffect(() => {
    if (!isChatbotReady || !round || round === activeRoundRef.current) return;
    if (answerStateRef.current === "done") return;
    activeRoundRef.current = round;
    answerStateRef.current = "sent"; // the old question is being replaced
    setTimerPhase("sent");
    setStatus("thinking");
    sendQueueRef.current = sendQueueRef.current
      .then(() => switchRound(round))
      .then(() => setTurnError(null))
      .catch((e) => {
        console.error("switchRound failed:", e);
        setTurnError(e.message);
      })
      .finally(() => setStatus(micMutedRef.current ? "idle" : "listening"));
  }, [round, isChatbotReady]);

  // Every interviewer reply: follow the server's round, reset the answer
  // timer for the new question, or wrap up when the interview is over.
  useEffect(() => {
    if (!response || !isChatbotReady) return;
    setAudioBlocked(null); // a new reply: an old "click to hear" button no longer applies
    const q = response.question;
    if (response.clock) onClockRef.current?.(response.clock);

    if (response.round && response.round !== activeRoundRef.current) {
      // The server moved on by itself (the round's questions ran out).
      activeRoundRef.current = response.round;
      onRoundChangeRef.current?.(response.round);
    }

    if (response.interviewComplete) {
      answerStateRef.current = "done";
      currentQuestionRef.current = null;
      completionRef.current = {
        speechUrl: speechKeyOf(response.speechData, response),
        speechSec: speechSecondsOf(response),
        receivedAt: Date.now(),
        fired: false,
      };
      if (isRecordingRef.current) endRecording({ discard: true });
      liveSttRef.current?.stop();
      setMicMuted(true);
      setTimerPhase("done");
      return;
    }
    if (!q) return;

    if (response.error && currentQuestionRef.current?.id === q.id) {
      // The turn failed and the same question is still open: let them answer
      // again within whatever time is left.
      answerStateRef.current = answerStartRef.current ? "open" : "waiting_audio";
      setTimerPhase(answerStartRef.current ? "running" : "waiting");
      return;
    }

    // Asked again (the candidate asked to repeat / explain it): same question,
    // fresh timer.
    setNotice(q.repeated ? "Question asked again - your answer timer starts over." : null);
    currentQuestionRef.current = {
      id: q.id,
      timeLimitSec: q.timeLimitSec || DEFAULT_TIME_LIMIT_SEC,
      speechUrl: speechKeyOf(response.speechData, response), // clip URL or "stream:<id>"
      speechSec: speechSecondsOf(response),
      receivedAt: Date.now(),
    };
    answerStateRef.current = "waiting_audio";
    answerStartRef.current = null;
    setTimeLeft(currentQuestionRef.current.timeLimitSec);
    setTimerPhase("waiting");
  }, [response, isChatbotReady]);

  useEffect(() => {
    micMutedRef.current = micMuted;
  }, [micMuted]);

  // The browser refused to play the interviewer's voice until the page is
  // clicked (autoplay rule): offer a button - a click lets it play.
  useEffect(() => {
    const onBlocked = (e) => setAudioBlocked(e.detail);
    window.addEventListener("iq:audio-blocked", onBlocked);
    return () => window.removeEventListener("iq:audio-blocked", onBlocked);
  }, []);
  const playBlockedAudio = () => {
    const blocked = audioBlocked;
    setAudioBlocked(null);
    blocked?.play().catch((err) => console.warn("Still could not play the interviewer's audio:", err.message));
  };

  // Has the interviewer finished speaking this question? While its audio is
  // still moving forward it hasn't. Otherwise: finished once it ended or was
  // stopped, or once it has clearly had time to finish (audio blocked or
  // broken). A failed voice is replaced by a fallback voice (see Avatar) under
  // the same key, so this waits for that one too. `target` also remembers
  // when the audio last moved.
  const speechFinished = (target) => {
    const { speechUrl, speechSec, receivedAt } = target;
    const audio = audioRef?.current;
    const now = Date.now();
    if (isSpeechAudio(audio, speechUrl)) {
      if (audio.dataset?.blocked) return false; // waiting for the "click to hear" button
      if (audio.ended || (audio.paused && audio.currentTime > 0)) return true;
      if (audio.currentTime !== target.lastAudioTime) {
        target.lastAudioTime = audio.currentTime;
        target.lastProgressAt = now;
        if (!audio.paused) return false;
      }
    }
    if (!speechUrl) return true; // nothing to say out loud
    const cap = receivedAt + (speechSec + 4) * 1000;
    return now > Math.max(cap, (target.lastProgressAt || 0) + 3000);
  };

  const startAnswerWindow = () => {
    if (answerStateRef.current !== "waiting_audio") return;
    answerStateRef.current = "open";
    answerStartRef.current = Date.now();
    setTimerPhase("running");
    // Live transcription starts now, not while the question plays - so the
    // interviewer's voice leaking into the mic isn't transcribed as the answer.
    liveSttRef.current?.startQuestion();
  };

  const answerDurationSec = () =>
    answerStartRef.current ? (Date.now() - answerStartRef.current) / 1000 : 0;

  // Marks the current question as answered: the timer stops and no more
  // speech is recorded until the next question arrives.
  const commitAnswer = () => {
    answerStateRef.current = "sent";
    setTimerPhase("sent");
  };

  // Timer tick: starts the answer window when the question audio ends,
  // counts down, and handles running out of time. Also ends the interview
  // once the goodbye has been spoken.
  useEffect(() => {
    if (!isChatbotReady) return;
    const tick = setInterval(() => {
      reportLatencyIfAudioStarted();
      const done = completionRef.current;
      if (done && !done.fired && speechFinished(done)) {
        done.fired = true;
        onInterviewCompleteRef.current?.();
        return;
      }

      const q = currentQuestionRef.current;
      if (!q) return;
      if (answerStateRef.current === "waiting_audio" && speechFinished(q)) {
        startAnswerWindow();
      }
      if (answerStateRef.current === "open") {
        const remaining = q.timeLimitSec - answerDurationSec();
        setTimeLeft(Math.max(0, Math.ceil(remaining)));
        if (remaining <= 0) handleTimeout();
      }
    }, TIMER_TICK_MS);
    return () => clearInterval(tick);
  }, [isChatbotReady]);

  // Time ran out: send whatever is being said right now, or an empty
  // timed-out answer so the interviewer moves on.
  const handleTimeout = () => {
    if (answerStateRef.current !== "open") return;
    if (isRecordingRef.current) {
      endRecording({ timedOut: true });
      return;
    }
    commitAnswer();
    startTiming(currentQuestionRef.current?.id, "timeout");
    queueSend("", { timedOut: true, duration: currentQuestionRef.current?.timeLimitSec });
  };

  // The round's time ran out (Interview page clock): cut off the answer being
  // given - or skip the question still waiting - so the interviewer closes
  // the round right away instead of carrying on past the time.
  const timeUpHandledRef = useRef(null);
  useEffect(() => {
    if (!roundTimeUp || roundTimeUp !== activeRoundRef.current) return;
    const state = answerStateRef.current;
    if (!["waiting_audio", "open"].includes(state)) return; // nothing open (the answer is already on its way)
    // Once per question (a question that still arrives after the time is up
    // is cut off too - the server then closes the round).
    const key = `${roundTimeUp}:${currentQuestionRef.current?.id}`;
    if (timeUpHandledRef.current === key) return;
    timeUpHandledRef.current = key;
    if (isRecordingRef.current) {
      endRecording({ timedOut: true, roundTimeUp: true });
      return;
    }
    if (audioRef?.current && !audioRef.current.paused) audioRef.current.pause();
    const duration = answerDurationSec();
    commitAnswer();
    startTiming(currentQuestionRef.current?.id, "timeout");
    queueSend("", { timedOut: true, duration, roundTimeUp: true });
  }, [roundTimeUp, timerPhase]);

  // ---- latency measurement -------------------------------------------------
  const startTiming = (questionId, inputMode) => {
    timingRef.current = questionId ? { questionId, inputMode, answerEndAt: performance.now() } : null;
  };

  // Called every timer tick: once the reply's audio has started playing,
  // report how long the candidate waited.
  const reportLatencyIfAudioStarted = () => {
    const t = timingRef.current;
    if (!t || !t.replyAt) return;
    // The reply's own question (or goodbye) - not the one just answered.
    const target = currentQuestionRef.current || completionRef.current;
    if (!target || target.receivedAt < t.sentAtWall) return;
    const audio = audioRef?.current;
    let audioStartAt = null;
    if (!target.speechUrl) audioStartAt = t.replyAt; // no audio (speech failed)
    else if (isSpeechAudio(audio, target.speechUrl) && audio.currentTime > 0) {
      audioStartAt = performance.now() - audio.currentTime * 1000;
    } else if (performance.now() - t.replyAt > 15000) {
      timingRef.current = null; // audio never started (e.g. autoplay blocked) - drop this sample
      return;
    }
    if (audioStartAt === null) return;
    timingRef.current = null;
    chatbotService.reportTimings({
      questionId: t.questionId,
      inputMode: t.inputMode,
      ...(t.sttMode ? { sttMode: t.sttMode } : {}),
      perceivedMs: audioStartAt - t.answerEndAt,
      transcribeRoundTripMs: t.transcribeRoundTripMs,
      transcribeMs: t.transcribeMs,
      messageRoundTripMs: t.messageRoundTripMs,
      replyToAudioMs: audioStartAt - t.replyAt,
    });
  };

  // The browser's own live text, only when Azure live transcription isn't
  // running (Azure's text is shown instead).
  const startLiveTranscript = () => {
    if (liveSttRef.current && !liveSttRef.current.failed) return;
    if (!SpeechRecognitionApi) return;
    stopLiveTranscript();
    const recognition = new SpeechRecognitionApi();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";

    recognition.onresult = (event) => {
      let text = "";
      for (let i = 0; i < event.results.length; i++) {
        text += event.results[i][0].transcript;
      }
      setLiveTranscript(text);
    };

    recognition.onerror = (e) => {
      console.error("Live transcript error:", e.error);
    };

    try {
      recognition.start();
      speechRecognitionRef.current = recognition;
    } catch (e) {
      // start() throws if already started; safe to ignore.
    }
  };

  const stopLiveTranscript = () => {
    if (speechRecognitionRef.current) {
      speechRecognitionRef.current.onresult = null;
      speechRecognitionRef.current.onerror = null;
      try {
        speechRecognitionRef.current.stop();
      } catch (e) {
        // already stopped
      }
      speechRecognitionRef.current = null;
    }
  };

  // Runs a queued, ordered send so an answer and a round switch can't race
  // each other's responses.
  const queueSend = (text, options = {}) => {
    const timing = timingRef.current;
    sendQueueRef.current = sendQueueRef.current
      .then(async () => {
        const sentAt = performance.now();
        if (timing) timing.sentAtWall = Date.now();
        const reply = await sendMessage(text, options);
        if (timing && timingRef.current === timing) {
          if (reply?.error) timingRef.current = null; // failed turn - no sample
          else Object.assign(timing, { messageRoundTripMs: performance.now() - sentAt, replyAt: performance.now() });
        }
        return reply;
      })
      .then((reply) => setTurnError(reply?.errorCode && reply.errorCode !== "GROQ_ERROR" ? reply.error : null))
      .catch((e) => {
        console.error("sendMessage failed:", e);
        setTurnError(e.message);
      });
  };

  const finishUtterance = async (audioBlob, meta) => {
    if (meta.discard) return;
    setStatus("thinking");
    let text = "";
    const timing = timingRef.current;
    const transcribeStarted = performance.now();
    const live = liveSttRef.current;
    try {
      // Live transcription: the text is already here (at most a short wait for
      // the last phrase). Nothing heard, or it failed -> use the recording.
      let liveText = live ? await live.finishAnswer() : null;
      const voicedMs = meta.voicedMs || 0;
      if (liveText && voicedMs >= MIN_VOICED_MS_TO_CHECK) {
        const words = liveText.split(/\s+/).filter(Boolean).length;
        if (words < (voicedMs / 1000) * MIN_LIVE_WORDS_PER_VOICED_SEC) {
          console.warn(`Live transcription heard only ${words} word(s) in ${(voicedMs / 1000).toFixed(1)} s of speech - using the recording instead.`);
          liveText = null;
        }
      }
      if (liveText) {
        text = liveText;
        if (timing && timing.questionId === meta.questionId) {
          timing.transcribeRoundTripMs = timing.transcribeMs = performance.now() - transcribeStarted;
          timing.sttMode = "azure";
        }
      } else {
        text = (await chatbotService.transcribe(audioBlob)).trim();
        if (timing && timing.questionId === meta.questionId) {
          timing.transcribeRoundTripMs = performance.now() - transcribeStarted;
          timing.transcribeMs = chatbotService.lastTranscribeMs;
          timing.sttMode = "whisper";
        }
      }
    } catch (error) {
      console.error("Error transcribing audio:", error);
      if (error.code && error.code !== "GROQ_ERROR") setTurnError(error.message);
    } finally {
      setLiveTranscript("");
      setStatus(micMutedRef.current ? "idle" : "listening");
    }

    if (text || meta.timedOut) {
      live?.stop(); // answered: no more listening until the next question
      queueSend(text, { timedOut: meta.timedOut, duration: meta.duration, roundTimeUp: Boolean(meta.roundTimeUp) });
    } else if (currentQuestionRef.current?.id === meta.questionId && answerStateRef.current === "sent") {
      timingRef.current = null; // nothing was sent, so there's no reply to time
      // Nothing usable was heard (noise, or transcription failed): reopen the
      // question. If its time is already up, the timer sends a timed-out answer.
      answerStateRef.current = "open";
      setTimerPhase("running");
    }
  };

  const beginRecording = () => {
    if (!micStreamRef.current || isRecordingRef.current) return;
    // Only record while a question is waiting for its answer (with barge-in
    // off: only once the question has finished playing).
    if (!["waiting_audio", "open"].includes(answerStateRef.current)) return;
    if (answerStateRef.current === "waiting_audio" && !BARGE_IN_ENABLED) return;

    // Barge-in: if the interviewer is mid-sentence, cut it off the moment the
    // candidate starts talking, and start their answer timer.
    if (audioRef?.current && !audioRef.current.paused) {
      audioRef.current.pause();
    }
    startAnswerWindow();

    audioChunksRef.current = [];
    const recorder = new MediaRecorder(micStreamRef.current);
    recorder.meta = { questionId: currentQuestionRef.current?.id, timedOut: false, discard: false, duration: 0 };
    recorder.ondataavailable = (e) => audioChunksRef.current.push(e.data);
    recorder.onstop = () => {
      const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || "audio/webm" });
      finishUtterance(blob, recorder.meta);
    };
    recorder.start();
    mediaRecorderRef.current = recorder;
    isRecordingRef.current = true;
    recordingStartRef.current = performance.now();
    voicedMsRef.current = 0;
    silenceStartRef.current = null;
    setListening(true);
    setStatus("listening");
    liveSttRef.current?.mark();
    startLiveTranscript();
  };

  const updateSendingIn = (value) => {
    if (sendingInRef.current === value) return;
    sendingInRef.current = value;
    setSendingIn(value);
  };

  const endRecording = ({ timedOut = false, discard = false, roundTimeUp = false } = {}) => {
    if (!isRecordingRef.current) return;
    isRecordingRef.current = false;
    setListening(false);
    updateSendingIn(null);
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      recorder.meta = { ...recorder.meta, timedOut, discard, roundTimeUp, duration: answerDurationSec(), voicedMs: voicedMsRef.current };
    }
    if (!discard) {
      commitAnswer();
      startTiming(recorder?.meta?.questionId, timedOut ? "timeout" : "voice");
    }
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }
    stopLiveTranscript();
  };

  // Continuous VAD loop: watches mic volume, auto-starts/stops recording
  // around speech, and sends the answer after a sustained silence gap.
  useEffect(() => {
    if (!isChatbotReady) return;

    let cancelled = false;

    const setup = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;
        LiveTranscriber.create({ stream, uuid: localStorage.getItem("uuid"), onText: (t) => setLiveTranscript(t) }).then((live) => {
          if (cancelled) { live?.dispose(); return; }
          liveSttRef.current = live;
          if (live && answerStateRef.current === "open") live.startQuestion();
        });

        const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
        const audioContext = new AudioContextCtor();
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        audioContextRef.current = audioContext;
        analyserRef.current = analyser;

        setStatus("listening");

        const dataArray = new Uint8Array(analyser.fftSize);
        vadTimerRef.current = setInterval(() => {
          if (micMutedRef.current) return;
          analyser.getByteTimeDomainData(dataArray);
          let sumSquares = 0;
          for (let i = 0; i < dataArray.length; i++) {
            const normalized = (dataArray[i] - 128) / 128;
            sumSquares += normalized * normalized;
          }
          const rms = Math.sqrt(sumSquares / dataArray.length);
          const now = performance.now();
          const interviewerTalking = Boolean(audioRef?.current && !audioRef.current.paused && !audioRef.current.ended);

          if (rms > VAD_SPEECH_RMS_THRESHOLD) {
            silenceStartRef.current = null;
            updateSendingIn(null); // speaking again continues the same answer
            if (isRecordingRef.current) voicedMsRef.current += VAD_POLL_MS;
            if (!isRecordingRef.current) {
              if (!interviewerTalking) {
                beginRecording();
              } else if (BARGE_IN_ENABLED && rms > VAD_BARGE_IN_RMS) {
                // Interrupt the interviewer only for sustained speech.
                if (speechStartRef.current === null) speechStartRef.current = now;
                else if (now - speechStartRef.current >= VAD_BARGE_IN_MS) beginRecording();
              }
            }
          } else {
            speechStartRef.current = null;
            if (isRecordingRef.current) {
              if (silenceStartRef.current === null) {
                silenceStartRef.current = now;
              } else {
                const silentMs = now - silenceStartRef.current;
                if (silentMs > VAD_SILENCE_MS && now - recordingStartRef.current > VAD_MIN_SPEECH_MS) {
                  endRecording();
                } else if (silentMs > VAD_SILENCE_WARN_MS) {
                  updateSendingIn(Math.max(1, Math.ceil((VAD_SILENCE_MS - silentMs) / 1000)));
                }
              }
            }
          }
        }, VAD_POLL_MS);
      } catch (error) {
        console.error("Error accessing microphone:", error);
      }
    };

    setup();

    return () => {
      cancelled = true;
      if (vadTimerRef.current) clearInterval(vadTimerRef.current);
      stopLiveTranscript();
      liveSttRef.current?.dispose();
      liveSttRef.current = null;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, [isChatbotReady]);

  const toggleMute = () => {
    if (answerStateRef.current === "done") return;
    setMicMuted((prev) => {
      const next = !prev;
      if (next && isRecordingRef.current) {
        endRecording();
      }
      setStatus(next ? "idle" : "listening");
      return next;
    });
  };

  const sendTyped = () => {
    const text = typedText.trim();
    if (!text || !["waiting_audio", "open"].includes(answerStateRef.current)) return;
    const duration = answerDurationSec();
    commitAnswer();
    startTiming(currentQuestionRef.current?.id, "typed");
    queueSend(text, { duration });
    setTypedText("");
  };

  const statusText = micMuted
    ? timerPhase === "done" ? "Interview complete" : "Mic muted"
    : status === "thinking" || timerPhase === "sent"
    ? "Thinking..."
    : liveTranscript || (timerPhase === "waiting" ? "Listen to the question..." : "Listening... (you can ask me to repeat the question)");

  const timerColor = timeLeft !== null && timeLeft <= 10 ? "#dc2626" : timeLeft !== null && timeLeft <= 20 ? "#d97706" : "rgba(0,0,0,0.65)";

  return (
    <div className="chatbotInputWrap" style={{ width: "500px", marginTop: "0px" }}>
      {isChatbotReady && (
        <section className="chatbotInputContainer">
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", marginLeft: "200px", marginBottom: "360px" }}>
            {audioBlocked && (
              <button
                type="button"
                onClick={playBlockedAudio}
                data-testid="play-blocked-audio"
                style={{
                  display: "inline-flex", alignItems: "center", gap: "8px",
                  backgroundColor: "#2563eb", color: "#fff", border: "none", borderRadius: "999px",
                  padding: "8px 18px", fontSize: "14px", fontWeight: 600, cursor: "pointer",
                  boxShadow: "0 4px 14px rgba(37,99,235,0.35)",
                }}
              >
                <Volume2 size={16} aria-hidden="true" />
                Click to hear the question
              </button>
            )}
            {(timerPhase === "waiting" || timerPhase === "running") && timeLeft !== null && (
              <div
                aria-live="polite"
                style={{
                  color: "#fff",
                  backgroundColor: timerPhase === "running" ? timerColor : "rgba(0,0,0,0.45)",
                  fontSize: "14px",
                  fontWeight: 600,
                  padding: "4px 14px",
                  borderRadius: "999px",
                }}
              >
                {timerPhase === "running"
                  ? `Time left to answer: ${formatTime(timeLeft)}`
                  : `You'll have ${formatTime(timeLeft)} to answer`}
              </div>
            )}

            <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
              <button
                type="button"
                onClick={toggleMute}
                title={micMuted ? "Unmute microphone" : "Mute microphone"}
                style={{
                  backgroundColor: micMuted ? "#555" : listening ? "red" : "black",
                  padding: "8px",
                  borderRadius: "50%",
                  border: "none",
                  cursor: "pointer",
                }}
              >
                {micMuted || !listening ? <MicOff size={20} color="white" /> : <Mic size={20} color="white" />}
              </button>
              <button
                type="button"
                onClick={() => setTypedMode((v) => !v)}
                title="Type instead"
                style={{
                  backgroundColor: typedMode ? "#3F100C" : "black",
                  padding: "8px",
                  borderRadius: "50%",
                  border: "none",
                  cursor: "pointer",
                }}
              >
                <Keyboard size={20} color="white" />
              </button>
              {listening && (
                <button
                  type="button"
                  onClick={() => endRecording()}
                  title="Send my answer now"
                  style={{
                    backgroundColor: "#16a34a",
                    color: "#fff",
                    padding: "6px 14px",
                    borderRadius: "999px",
                    border: "none",
                    cursor: "pointer",
                    fontSize: "13px",
                    fontWeight: 600,
                  }}
                >
                  Done answering
                </button>
              )}
            </div>

            {listening && sendingIn !== null && (
              <div
                aria-live="polite"
                data-testid="sending-in"
                style={{ color: "#1e3a8a", backgroundColor: "#dbeafe", fontSize: "13px", fontWeight: 600, padding: "4px 14px", borderRadius: "999px" }}
              >
                Sending your answer in {sendingIn}s - keep talking to add more
              </div>
            )}

            {notice && timerPhase !== "sent" && (
              <div style={{ color: "#334155", backgroundColor: "rgba(255,255,255,0.85)", fontSize: "13px", padding: "4px 14px", borderRadius: "999px" }}>
                {notice}
              </div>
            )}

            {turnError && (
              <div
                role="alert"
                style={{
                  color: "#fff",
                  backgroundColor: "rgba(185, 28, 28, 0.9)",
                  fontSize: "13px",
                  width: "450px",
                  padding: "6px 14px",
                  borderRadius: "12px",
                  textAlign: "center",
                }}
              >
                {turnError}
              </div>
            )}

            {!typedMode ? (
              <div
                style={{
                  color: "#fff",
                  backgroundColor: "rgba(0,0,0,0.55)",
                  fontSize: "15px",
                  width: "450px",
                  minHeight: "20px",
                  maxHeight: "80px",
                  overflowY: "auto",
                  padding: "8px 14px",
                  borderRadius: "999px",
                  textAlign: "center",
                  fontStyle: liveTranscript ? "normal" : "italic",
                }}
              >
                {statusText}
              </div>
            ) : (
              <div style={{ display: "flex", gap: "8px", width: "450px" }}>
                <input
                  ref={inputRef}
                  type="text"
                  value={typedText}
                  onChange={(e) => setTypedText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      sendTyped();
                    }
                  }}
                  placeholder="Type your answer and press Enter..."
                  style={{
                    flex: 1,
                    color: "black",
                    backgroundColor: "white",
                    fontSize: "16px",
                    padding: "8px 14px",
                    borderRadius: "999px",
                    border: "2px solid #ccc",
                  }}
                />
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
};

export default UserInput;
