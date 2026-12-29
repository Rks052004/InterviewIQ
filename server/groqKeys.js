// Bring-your-own-key support for Groq.
//
// Each interview runs on either the candidate's own Groq key or the shared
// server key (GROQ_API_KEY). A candidate's key lives only in memory on their
// InterviewSession: it is never written to MongoDB and never logged.
const Groq = require("groq-sdk");
const dotenv = require("dotenv");

dotenv.config({ override: true });

// Optional override so tests can point the SDK at a mock server.
const BASE_URL = process.env.GROQ_BASE_URL || undefined;

function sharedKeyAvailable() {
  return Boolean(process.env.GROQ_API_KEY) && process.env.ALLOW_SHARED_GROQ_KEY !== "false";
}

// Groq keys look like "gsk_" followed by a long token. This is only a cheap
// format check - validateKey() asks Groq whether the key actually works.
function looksLikeGroqKey(value) {
  return typeof value === "string" && /^gsk_[A-Za-z0-9]{20,}$/.test(value.trim());
}

class GroqKeyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Picks the key to use: the candidate's own key if they gave one, otherwise
// the shared key if it's allowed.
function resolveKey(userKey) {
  if (userKey) {
    const key = String(userKey).trim();
    if (!looksLikeGroqKey(key)) {
      throw new GroqKeyError("GROQ_KEY_INVALID", "That doesn't look like a Groq API key (it should start with gsk_).");
    }
    return key;
  }
  if (sharedKeyAvailable()) return process.env.GROQ_API_KEY;
  throw new GroqKeyError("GROQ_KEY_REQUIRED", "Please enter your own Groq API key to start the interview.");
}

// One SDK client per distinct key.
const clients = new Map();
function getGroqClient(apiKey) {
  let client = clients.get(apiKey);
  if (!client) {
    client = new Groq({ apiKey, baseURL: BASE_URL, maxRetries: 1 });
    clients.set(apiKey, client);
  }
  return client;
}

function forgetClient(apiKey) {
  if (apiKey && apiKey !== process.env.GROQ_API_KEY) clients.delete(apiKey);
}

// Turns a Groq SDK error into a code + message that's safe to show the user.
function describeGroqError(err) {
  if (err instanceof GroqKeyError) return { code: err.code, message: err.message };
  const status = err?.status;
  if (status === 401 || status === 403) {
    return { code: "GROQ_AUTH", message: "The Groq API key was rejected. Check the key and try again." };
  }
  if (status === 429) {
    return { code: "GROQ_RATE_LIMIT", message: "The Groq API key hit its rate limit. Wait a minute and try again." };
  }
  return { code: "GROQ_ERROR", message: "The AI service is not responding right now. Please try again." };
}

// Checks a key with a cheap call (list models). Never throws.
async function validateKey(apiKey) {
  if (!looksLikeGroqKey(apiKey)) {
    return { ok: false, code: "GROQ_KEY_INVALID", message: "That doesn't look like a Groq API key (it should start with gsk_)." };
  }
  try {
    await new Groq({ apiKey: apiKey.trim(), baseURL: BASE_URL, maxRetries: 0, timeout: 10000 }).models.list();
    return { ok: true };
  } catch (err) {
    return { ok: false, ...describeGroqError(err) };
  }
}

module.exports = {
  GroqKeyError,
  sharedKeyAvailable,
  looksLikeGroqKey,
  resolveKey,
  getGroqClient,
  forgetClient,
  describeGroqError,
  validateKey,
};
