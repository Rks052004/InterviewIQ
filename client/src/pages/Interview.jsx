import React, { useState, useEffect, useRef } from 'react';
import PhoneDetectionComponent from '../components/ObjectDetection';
import { useNavigate } from 'react-router-dom';
import Advance from "./Advance";
import { ROUNDS, roundLabel } from "../constants/rounds";
import { SERVER_URL } from "../config";
import { groqKeyHeaders } from "../utils/groqKey";
import { chatbotService } from "../components/chatbotService";

const ROUND_ORDER = ROUNDS.map((r) => r.id);

// Proctoring (phase E): what the banner says for each recorded event.
const WINDOW_BLUR_MIN_SEC = 2; // shorter focus losses (e.g. a click on a system dialog) aren't recorded
const bannerText = (event) => {
  switch (event.type) {
    case 'phone_detected': return 'Phone detected - this is recorded in your report.';
    case 'tab_hidden': return `You left the interview tab for ${event.durationSec} s - this is recorded in your report.`;
    case 'window_blur': return `The interview window lost focus for ${event.durationSec} s - this is recorded in your report.`;
    case 'camera_unavailable': return 'Camera not available - this is recorded in your report.';
    case 'detector_unavailable': return 'Phone detection could not start on this device - noted in your report.';
    default: return null;
  }
};

const RoundsComponent = () => {
  const [banner, setBanner] = useState(null); // { text, key } - the latest proctoring warning
  const bannerTimerRef = useRef(null);
  const [timer, setTimer] = useState(0); // seconds since this page opened (ticks the clocks)
  const [clock, setClock] = useState(null); // latest times from the server + when they arrived
  const [currentRound, setCurrentRound] = useState("technical");
  const [confirmAction, setConfirmAction] = useState(null); // { type: 'switch'|'end', round? }
  const [isEnding, setIsEnding] = useState(false);
  const [endError, setEndError] = useState(null);
  const [roundNotice, setRoundNotice] = useState(null); // { text, key } shown when a round ends
  const [roundTimeUp, setRoundTimeUp] = useState(null); // id of the round whose time has run out
  const navigate = useNavigate();
  // Round timing comes from the server (server/rounds.js): each round lasts
  // 15 minutes by default. Every reply carries `clock`; between replies the
  // screen adds the time since it arrived. When the round's time is up this
  // page tells the answer box (roundTimeUp), which cuts off the answer being
  // given so the interviewer closes the round at once. The interview's safety
  // stop is the rounds' total plus 2 minutes.
  const sinceClock = clock ? Math.max(0, (Date.now() - clock.receivedAt) / 1000) : 0;
  const interviewElapsed = clock ? clock.interviewElapsedSec + sinceClock : 0;
  const interviewTarget = clock?.interviewTargetSec ?? 30 * 60;
  const interviewHardMax = clock?.interviewHardMaxSec ?? 32 * 60;
  const roundTarget = clock?.roundTargetSec ?? 15 * 60;
  const roundHardMax = clock?.roundHardMaxSec ?? roundTarget;
  const roundElapsed = clock && clock.round === currentRound ? clock.roundElapsedSec + sinceClock : 0;
  const roundOverTarget = roundElapsed >= roundTarget;
  const roundOutOfTime = clock?.round === currentRound && roundElapsed >= roundHardMax;

  const handleClock = (c) => setClock({ ...c, receivedAt: Date.now() });

  // Records a proctoring event (the server timestamps it) and shows a short,
  // non-blocking warning. The interview carries on.
  const handleProctorEvent = (event) => {
    chatbotService.reportProctorEvent(event);
    const text = bannerText(event);
    if (!text) return;
    setBanner({ text, key: Date.now() });
    clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => setBanner(null), 7000);
  };
  const proctorRef = useRef(handleProctorEvent);
  proctorRef.current = handleProctorEvent;

  // Tab switches and focus loss: timed from when they start until the
  // candidate is back, then recorded once.
  useEffect(() => {
    let hiddenAt = null;
    let blurredAt = null;
    const secondsSince = (t) => Math.max(1, Math.round((Date.now() - t) / 1000));
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        blurredAt = null; // counted as a tab switch, not also as focus loss
      } else if (hiddenAt) {
        proctorRef.current({ type: 'tab_hidden', durationSec: secondsSince(hiddenAt) });
        hiddenAt = null;
      }
    };
    const onBlur = () => { if (!document.hidden) blurredAt = Date.now(); };
    const onFocus = () => {
      if (blurredAt && !hiddenAt) {
        const sec = secondsSince(blurredAt);
        if (sec >= WINDOW_BLUR_MIN_SEC) proctorRef.current({ type: 'window_blur', durationSec: sec });
      }
      blurredAt = null;
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      clearTimeout(bannerTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (isEnding) return; // pause while a manual submit is in flight
    const interval = setInterval(() => {
      setTimer((prevTimer) => prevTimer + 1);
    }, 1000);

    if (clock && interviewElapsed >= interviewHardMax) {
      clearInterval(interval);
      endInterview();
    }
    // The current round's time is up: wrap it up (once per round).
    if (roundOutOfTime && roundTimeUp !== currentRound) setRoundTimeUp(currentRound);

    return () => clearInterval(interval);
  }, [timer, isEnding]);

  const getCircleProgress = () => Math.min(100, (roundElapsed / roundTarget) * 100);

  // A round is done once the interview has moved past it. A finished round
  // can't be reopened (its button is disabled, and the server refuses too).
  const isRoundCompleted = (round) => ROUND_ORDER.indexOf(round) < ROUND_ORDER.indexOf(currentRound);

  const requestSwitchRound = (round) => {
    if (round === currentRound || isRoundCompleted(round)) return;
    setConfirmAction({ type: 'switch', round });
  };

  // "Technical & Project round complete - now: HR round", for a few seconds.
  const announceRoundChange = (from, to) => {
    setRoundNotice({ text: `${roundLabel(from)} round complete. Moving on to the ${roundLabel(to)} round.`, key: Date.now() });
    setTimeout(() => setRoundNotice(null), 7000);
  };

  // Manual switch (demos). The clock keeps running - switching never gives
  // extra time.
  const confirmSwitchRound = (round) => {
    if (isRoundCompleted(round)) return;
    announceRoundChange(currentRound, round);
    setCurrentRound(round);
    localStorage.setItem("round", round);
    setConfirmAction(null);
  };

  // The interviewer finished a round's questions and moved on by itself.
  const handleServerRoundChange = (round) => {
    if (!ROUND_ORDER.includes(round) || round === currentRound) return;
    if (ROUND_ORDER.indexOf(round) > ROUND_ORDER.indexOf(currentRound)) announceRoundChange(currentRound, round);
    setCurrentRound(round);
    localStorage.setItem("round", round);
  };

  // The interviewer said goodbye after the last question.
  const handleInterviewComplete = () => {
    if (!isEnding) endInterview();
  };

  const requestEndInterview = () => {
    setConfirmAction({ type: 'end' });
  };

  const endInterview = async () => {
    setIsEnding(true);
    setEndError(null);
    const uuid = localStorage.getItem("uuid");
    const name = localStorage.getItem("name");

    try {
      if (uuid && name) {
        const res = await fetch(`${SERVER_URL}/api/generate-report`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...groqKeyHeaders() },
          body: JSON.stringify({ uuid, name }),
        });
        const data = await res.json();
        if (data.success) {
          navigate("/interviewend", { state: { report: data.report } });
          return;
        }
        navigate("/interviewend", { state: { reportError: data.message } });
        return;
      }
      navigate("/interviewend");
    } catch (error) {
      console.error("Failed to generate report:", error);
      setEndError("Couldn't generate the report right now, but your interview is complete.");
      setTimeout(() => navigate("/interviewend"), 1500);
    } finally {
      setConfirmAction(null);
    }
  };

  const containerStyle = {
    display: 'flex',
    height: '100vh',
    backgroundColor: '#f0f8ff',
   };

   const contentStyle = {
    marginLeft: '280px',
    flex: 1,
    padding: '30px',
    backgroundColor: '#f0f8ff',
    height: '98vh',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'flex-start',
    overflow: 'hidden'
   };

  const sidebarStyle = {
    width: '280px',
    backgroundColor: '#fff',
    padding: '25px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    borderRight: '1px solid #e0e0e0',
    position: 'fixed',
    height: '100vh',
    left: 0,
  };

  const roundButtonStyle = (round, isCompleted) => ({
    width: '200px',
    padding: '12px',
    margin: '8px 0',
    borderRadius: '10px',
    backgroundColor: isCompleted ? '#4CAF50' : round === currentRound ? '#2563eb' : '#e3f2fd',
    color: isCompleted || round === currentRound ? '#fff' : '#333',
    fontWeight: '600',
    textAlign: 'center',
    transition: 'all 0.2s ease',
    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
    cursor: isCompleted ? 'not-allowed' : round === currentRound ? 'default' : 'pointer',
    opacity: isCompleted ? 0.75 : 1,
    border: 'none',
  });

  const timerCircleStyle = {
    margin: '40px 0',
    position: 'relative',
    width: '160px',
    height: '160px',
  };

  const timerTextStyle = {
    position: 'absolute',
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    fontSize: '22px',
    fontWeight: '600',
    color: '#333',
  };

  const currentRoundStyle = {
    fontSize: '16px',
    fontWeight: '600',
    color: '#1d4ed8',
    padding: '10px 20px',
    borderRadius: '8px',
    backgroundColor: '#e3f2fd',
    textAlign: 'center',
  };

  const formatTime = (sec) => {
    const whole = Math.max(0, Math.floor(sec));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
  };

  return (
    <div style={containerStyle}>
      <div style={sidebarStyle}>
        <h1 style={{ fontSize: '26px', fontWeight: '700', marginBottom: '24px' }}>ROUNDS</h1>
        {ROUND_ORDER.map((round) => (
          <button
            key={round}
            data-testid={`round-button-${round}`}
            style={roundButtonStyle(round, isRoundCompleted(round))}
            onClick={() => requestSwitchRound(round)}
            disabled={isRoundCompleted(round) || round === currentRound}
            aria-current={round === currentRound ? 'step' : undefined}
            title={isRoundCompleted(round) ? 'This round is finished - you can\'t go back to it.' : undefined}
          >
            {isRoundCompleted(round) ? `✓ ${roundLabel(round)}` : roundLabel(round)}
          </button>
        ))}

        <div style={timerCircleStyle}>
          <svg width="150" height="150">
            <circle cx="75" cy="75" r="60" stroke="#e0eaff" strokeWidth="10" fill="none" />
            <circle
              cx="75"
              cy="75"
              r="60"
              stroke="#4b9eff"
              strokeWidth="10"
              fill="none"
              strokeDasharray="377"
              strokeDashoffset={377 - (377 * getCircleProgress()) / 100}
              strokeLinecap="round"
            />
          </svg>
          <div style={timerTextStyle} data-testid="round-time-left">{formatTime(roundTarget - roundElapsed)}</div>
        </div>
        <p style={{ marginTop: '-30px', marginBottom: '14px', fontSize: '13px', color: roundOverTarget ? '#b45309' : '#475569', fontWeight: 600 }}>
          {roundOverTarget ? "Time's up - wrapping up this round" : 'left in this round'}
        </p>

        <div style={currentRoundStyle}>
          Current Round: {roundLabel(currentRound)}
        </div>
        <p data-testid="interview-time" style={{ marginTop: '10px', fontSize: '13px', color: '#475569' }}>
          Interview: {formatTime(interviewElapsed)} / {formatTime(interviewTarget)}
        </p>

        <button
          onClick={requestEndInterview}
          disabled={isEnding}
          style={{
            marginTop: 'auto',
            width: '200px',
            padding: '13px',
            borderRadius: '10px',
            border: 'none',
            backgroundColor: '#dc2626',
            color: '#fff',
            fontWeight: '700',
            fontSize: '14px',
            cursor: isEnding ? 'not-allowed' : 'pointer',
            opacity: isEnding ? 0.7 : 1,
            boxShadow: '0 2px 6px rgba(220,38,38,0.3)',
          }}
        >
          {isEnding ? 'Generating Report...' : 'End Interview'}
        </button>
        {endError && (
          <p style={{ color: '#dc2626', fontSize: '12px', marginTop: '10px', textAlign: 'center' }}>{endError}</p>
        )}
      </div>

      <div style={contentStyle}>
        <Advance round={currentRound} onRoundChange={handleServerRoundChange} onInterviewComplete={handleInterviewComplete} onClock={handleClock} roundTimeUp={roundTimeUp} />
      </div>

      <PhoneDetectionComponent onProctorEvent={handleProctorEvent} />

      {roundNotice && (
        <div
          key={roundNotice.key}
          role="status"
          data-testid="round-notice"
          style={{
            position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)', zIndex: 1400,
            maxWidth: '560px', padding: '10px 18px', borderRadius: '10px',
            backgroundColor: '#dcfce7', color: '#166534', border: '1px solid #22c55e',
            fontSize: '14px', fontWeight: 600, boxShadow: '0 6px 18px rgba(0,0,0,0.15)',
          }}
        >
          {roundNotice.text}
        </div>
      )}

      {banner && (
        <div
          key={banner.key}
          role="alert"
          data-testid="proctor-banner"
          style={{
            position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)', zIndex: 1500,
            maxWidth: '560px', padding: '10px 18px', borderRadius: '10px',
            backgroundColor: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b',
            fontSize: '14px', fontWeight: 600, boxShadow: '0 6px 18px rgba(0,0,0,0.15)',
          }}
        >
          {banner.text}
        </div>
      )}

      {confirmAction && (
        <div
          style={{
            position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.5)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000,
          }}
        >
          <div style={{ background: '#fff', borderRadius: '16px', padding: '28px', width: '380px', boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
            <h2 style={{ fontSize: '19px', fontWeight: '700', marginBottom: '10px', color: '#0f172a' }}>
              {confirmAction.type === 'end' ? 'End the interview?' : `Switch to the ${roundLabel(confirmAction.round)} round?`}
            </h2>
            <p style={{ fontSize: '14px', color: '#475569', marginBottom: '22px', lineHeight: 1.5 }}>
              {confirmAction.type === 'end'
                ? 'This will finish the session and generate your feedback report right away. You won\'t be able to continue this interview afterward.'
                : 'The interviewer moves through the rounds by itself. Switching ends the current round for good (you can\'t come back to it), skips the current question, and the interview clock keeps running. Switch now?'}
            </p>
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button
                onClick={() => setConfirmAction(null)}
                style={{ padding: '10px 18px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontWeight: '600', cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                onClick={() => confirmAction.type === 'end' ? endInterview() : confirmSwitchRound(confirmAction.round)}
                style={{
                  padding: '10px 18px', borderRadius: '8px', border: 'none',
                  background: confirmAction.type === 'end' ? '#dc2626' : '#2563eb',
                  color: '#fff', fontWeight: '700', cursor: 'pointer',
                }}
              >
                {confirmAction.type === 'end' ? 'End Interview' : 'Switch Round'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default RoundsComponent;
