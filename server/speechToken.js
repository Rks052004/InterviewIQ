// Live transcription (streaming STT) with Azure Speech, done in the browser.
// The browser never gets the Azure key: it asks this server for a short-lived
// authorization token (valid 10 minutes), which Azure issues in exchange for
// the key. One token works for every candidate, so it's cached for 9 minutes.
//
// STREAMING_STT=false in server/.env turns live transcription off; the
// browser then records each answer and it's transcribed by Groq Whisper, as
// before.
const dotenv = require("dotenv");

dotenv.config({ override: true });

const TOKEN_TTL_MS = 9 * 60 * 1000; // Azure tokens last 10 minutes
let cached = null; // { token, expiresAt }

const streamingSttEnabled = () => process.env.STREAMING_STT !== "false";
// Indian English by default (most candidates); override with AZURE_STT_LANGUAGE.
const sttLanguage = () => process.env.AZURE_STT_LANGUAGE || "en-IN";

async function fetchAzureToken() {
    const region = process.env.AZURE_SPEECH_REGION;
    const res = await fetch(`https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
        method: "POST",
        headers: { "Ocp-Apim-Subscription-Key": process.env.AZURE_SPEECH_KEY, "Content-Length": "0" },
    });
    if (!res.ok) throw new Error(`Azure token request failed (HTTP ${res.status})`);
    return res.text();
}

const deps = { fetchAzureToken, now: () => Date.now() };

// { token, region, language, expiresInSec }. Throws if Azure refuses.
async function getSpeechToken() {
    const now = deps.now();
    if (!cached || cached.expiresAt <= now) {
        const token = await deps.fetchAzureToken();
        cached = { token, expiresAt: now + TOKEN_TTL_MS };
    }
    return {
        token: cached.token,
        region: process.env.AZURE_SPEECH_REGION,
        language: sttLanguage(),
        expiresInSec: Math.floor((cached.expiresAt - now) / 1000),
    };
}

function forgetToken() {
    cached = null;
}

module.exports = { getSpeechToken, forgetToken, streamingSttEnabled, sttLanguage, _deps: deps };
