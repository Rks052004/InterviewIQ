import React, { useState, useEffect } from "react";
import { GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut } from "firebase/auth";
import { auth } from "./firebase"; // Import your Firebase auth configuration
import { clearLogin, whenSessionReady } from "../utils/session";
import "./Login.css";
import Logo from "../assets/logo.png";
import { useNavigate } from "react-router-dom";

const GoogleIcon = () => (
  <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.6 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.1 8 3l6-6C34.5 5.1 29.6 3 24 3 12.4 3 3 12.4 3 24s9.4 21 21 21 21-9.4 21-21c0-1.4-.1-2.7-.4-3.5z"/>
    <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.9 19 13 24 13c3.1 0 5.8 1.1 8 3l6-6C34.5 5.1 29.6 3 24 3 16.3 3 9.7 7.3 6.3 14.7z"/>
    <path fill="#4CAF50" d="M24 45c5.5 0 10.4-1.9 14.1-5.1l-6.5-5.5C29.6 36.4 26.9 37.5 24 37.5c-5.3 0-9.7-3.4-11.3-8.1l-6.6 5.1C9.6 40.6 16.2 45 24 45z"/>
    <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.2 5.7l6.5 5.5C41.5 35.5 45 30.2 45 24c0-1.4-.1-2.7-.4-3.5z"/>
  </svg>
);

const featureList = [
  {
    title: "Face-verified sessions",
    desc: "Confirms it's really you before every interview using on-device face recognition.",
  },
  {
    title: "AI interviewer, real conversation",
    desc: "Speak or type naturally with a voice-driven AI interviewer built from your resume.",
  },
  {
    title: "Live coding assessment",
    desc: "A real compiler, not a simulation — write and run code in JavaScript, Java, C, or C++.",
  },
];

const LandingPage = () => {
  const [user, setUser] = useState(null);
  const [error, setError] = useState(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const navigate = useNavigate();

  const provider = new GoogleAuthProvider();

  const handleGoogleSignIn = async () => {
    setIsSigningIn(true);
    try {
      const result = await signInWithPopup(auth, provider);
      const user = result.user;

      localStorage.setItem("loggedIn", "true");
      localStorage.setItem("email", user.email);
      localStorage.setItem("name", user.displayName);
      localStorage.setItem("uid", user.uid);

      setUser(user);
      navigate("/resumupload");
    } catch (error) {
      setError(error.message);
      console.error("Google sign-in error:", error);
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
      setUser(null);
      clearLogin();
      navigate("/");
    } catch (error) {
      console.error("Error signing out:", error);
      setError("Failed to log out. Please try again.");
    }
  };

  useEffect(() => {
    let unsubscribe = () => {};
    let cancelled = false;
    // After a previous browser session's login has been signed out.
    whenSessionReady().then(() => {
      if (cancelled) return;
      unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      if (currentUser) {
        setUser(currentUser);
        localStorage.setItem("loggedIn", "true");
        localStorage.setItem("email", currentUser.email);
        localStorage.setItem("name", currentUser.displayName);
        localStorage.setItem("uid", currentUser.uid);
      } else {
        clearLogin({ keepRememberedKey: true });
        setUser(null);
      }
      });
    });

    const isLoggedIn = localStorage.getItem("loggedIn");
    if (isLoggedIn) {
      setUser({
        email: localStorage.getItem("email"),
        displayName: localStorage.getItem("name"),
        uid: localStorage.getItem("uid"),
      });
    }

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return (
    <div className="landing-page">
      <header className="landing-navbar">
        <div className="landing-logo-container">
          <img src={Logo} alt="InterviewIQ logo" className="landing-logo" />
          <span className="landing-logo-text">InterviewIQ</span>
        </div>
      </header>

      <main className="landing-hero">
        <div className="landing-hero-copy">
          <span className="landing-eyebrow">Final Year Project &middot; AI Interview Platform</span>
          <h1>
            Practice real interviews with an <span className="landing-highlight">AI interviewer</span> that actually listens.
          </h1>
          <p className="landing-description">
            InterviewIQ is an end-to-end mock interview platform: verify your identity with face
            recognition, talk through technical, project, and HR rounds with a voice-driven AI
            interviewer built from your own resume, then prove your skills with a live, real
            code-compiling assessment. Built to help students and job-seekers walk into the real
            thing prepared.
          </p>

          {user ? (
            <div className="landing-signed-in">
              <p>Welcome back, <strong>{user.displayName}</strong></p>
              <button onClick={handleLogout} className="landing-secondary-btn">
                Log Out
              </button>
            </div>
          ) : (
            <button onClick={handleGoogleSignIn} disabled={isSigningIn} className="landing-google-btn">
              <GoogleIcon />
              <span>{isSigningIn ? "Signing in..." : "Sign in with Google"}</span>
            </button>
          )}
          {error && <p className="landing-error-text">{error}</p>}
        </div>

        <div className="landing-feature-panel">
          {featureList.map((f) => (
            <div className="landing-feature-card" key={f.title}>
              <div className="landing-feature-dot" />
              <div>
                <h3>{f.title}</h3>
                <p>{f.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
};

export default LandingPage;
