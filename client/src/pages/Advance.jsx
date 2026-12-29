import { Canvas } from "@react-three/fiber";
import { Experience } from "../components/Experience";
import UserInput from "../components/UserInput";
import { useState,useEffect,useRef } from "react";
import './Advance.css';
import logo from '../assets/loding.gif';
import { useNavigate } from "react-router-dom";

function App({ round, onRoundChange, onInterviewComplete, onClock, roundTimeUp }) {
  const [response, setResponse] = useState({
    response: "Hello, thank you for having me here today. I'm excited to learn more about this opportunity.",
    speechData: {
      audioFilePath: "",
      visemes: null,
    },
  });

  const [isChatbotReady, setIsChatbotReady] = useState(false);
  const [initError, setInitError] = useState(null); // why the interview couldn't start
  const navigate = useNavigate();
  // Shared handle to the avatar's current TTS Audio element, so the mic
  // pipeline can pause it the instant the user starts talking (barge-in).
  const assistantAudioRef = useRef(null);

  useEffect(() => {
    const handleBeforeUnload = (event) => {
      const message = "Are you sure you want to leave? Your work might be lost.";
      event.returnValue = message;
      return message;
    };
    // Tab switches are recorded by the Interview page (proctoring), with an
    // on-page banner instead of a blocking alert().
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  return (
    <div className="main-container" data-chatbot-ready={isChatbotReady} >
      {!isChatbotReady && !initError && (
        <div className="loading-overlay">
          <img src = {logo} alt="Loading..." className="loading-gif" />
        </div>
      )}
      {initError && (
        <div className="loading-overlay" style={{ flexDirection: "column", gap: "14px", textAlign: "center", padding: "24px" }}>
          <p style={{ fontSize: "18px", fontWeight: 700, color: "#b91c1c" }}>The interview couldn&apos;t start</p>
          <p style={{ fontSize: "14px", color: "#334155", maxWidth: "420px" }}>{initError.message}</p>
          {["GROQ_AUTH", "GROQ_RATE_LIMIT", "GROQ_KEY_INVALID", "GROQ_KEY_REQUIRED"].includes(initError.code) && (
            <button
              type="button"
              onClick={() => navigate("/settingsDisplay")}
              style={{ padding: "10px 18px", borderRadius: "8px", border: "none", backgroundColor: "#4f46e5", color: "#fff", fontWeight: 600, cursor: "pointer" }}
            >
              Change API key
            </button>
          )}
        </div>
      )}
      <div className="canvas-wrapper" style={{borderRadius:"30px",}}>
        <Canvas shadows camera={{ position: [0, 0, 8], fov: 42 }} className="canvas">
          <color attach="background" args={["#ececec"]} />
          <Experience response={response} audioRef={assistantAudioRef} />
        </Canvas>
        <div style={{marginBottom:"350px"}}>
        <UserInput setResponse={setResponse} isChatbotReady={isChatbotReady} setIsChatbotReady={setIsChatbotReady} response={response} audioRef={assistantAudioRef} round={round} onInitError={setInitError} onRoundChange={onRoundChange} onInterviewComplete={onInterviewComplete} onClock={onClock} roundTimeUp={roundTimeUp} />
        </div>
      </div>
    </div>
  );
}

export default App;
