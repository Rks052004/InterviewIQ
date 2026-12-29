const express = require("express");
const dotenv = require("dotenv");
const { Server } = require("socket.io");
const { createServer } = require("http");
const { InterviewSession, generateReport, getReport, transcribe, getLatencySummary, formatLatencyTable, readResumeText, resumeWordCount, MIN_RESUME_WORDS } = require("./chatEngine.js");
const { sharedKeyAvailable, resolveKey, validateKey, describeGroqError } = require("./groqKeys");
const { normalizeRound } = require("./rounds");
const { getSpeechToken, streamingSttEnabled } = require("./speechToken");
const { startCleanup } = require("./cleanup");
const crypto = require("crypto");
const cors = require("cors");
const fs = require("fs");
const bodyParser = require("body-parser");
const multer = require("multer");
const path = require("path");
const mongoose = require("mongoose");

dotenv.config({ override: true });

const app = express();

app.use(cors());
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

app.use(express.static("dist"));
app.use(express.static(path.join(__dirname, "public")));

// One interview session per candidate, keyed by uuid. Each session has its
// own conversation history, round and pending question, so candidates
// interviewing at the same time never see each other's state.
const sessions = new Map();
const SESSION_IDLE_MS = 30 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [uuid, session] of sessions) {
    if (now - session.lastActivity > SESSION_IDLE_MS) {
      sessions.delete(uuid);
      session.finish().catch((err) => console.error(`Failed to close idle session ${uuid}:`, err));
      console.log(`Closed idle interview session ${uuid}`);
    }
  }
}, 5 * 60 * 1000).unref();

// socket.io acknowledgement callbacks are optional for the sender.
const ackFn = (ack) => (typeof ack === "function" ? ack : () => {});

io.on("connection", (socket) => {
  console.log(`CONNECTED ${socket.id}`);

  socket.on("disconnect", (reason) => {
    console.log(`DISCONNECTED ${socket.id}: ${reason}`);
  });

  // Start (or resume) this candidate's interview. Acks with the
  // interviewer's opening question: { ok, response, speechData, question }.
  socket.on("init", async (payload, ack) => {
    const reply = ackFn(ack);
    const { uuid, name, filename, round, groqApiKey } = payload || {};
    if (!uuid || !filename) {
      reply({ ok: false, error: "uuid and filename are required to start the interview." });
      return;
    }

    try {
      // The resume saved with this candidate's application wins over the
      // file name the browser sends (it may be stale or someone else's).
      const resumeFile = (await resumeFileFor(uuid)) || filename;
      if (resumeFile !== filename) console.log(`INIT uuid=${uuid}: using the resume saved with the application (${resumeFile}), not ${filename}`);
      let session = sessions.get(uuid);
      if (!session || session.finished || session.filename !== resumeFile) {
        session = new InterviewSession({ uuid, name, filename: resumeFile, groqApiKey });
        sessions.set(uuid, session);
      } else {
        session.setApiKey(groqApiKey); // the candidate may have changed their key choice
      }
      socket.data.uuid = uuid;
      // Streaming speech: this browser can play streamed MP3; send its audio here.
      session.clientStreaming = Boolean(payload.speechStreaming);
      session.speechSink = (event) => socket.emit("speech", event);

      const opening = await session.enterRound(round);
      console.log(`INITIALIZED ${socket.id} uuid=${uuid} round=${session.round} key=${session.keySource}`);
      reply({ ok: true, ...opening });
    } catch (err) {
      const { code, message } = describeGroqError(err);
      console.error(`INIT FAILED ${socket.id}: ${code} ${err.message}`);
      reply({ ok: false, errorCode: code, error: code === "GROQ_ERROR" ? err.message : message });
    }
  });

  // Move the interview to another round; the interviewer restarts with that
  // round's prompt. Acks like "init".
  socket.on("switchRound", async (payload, ack) => {
    const reply = ackFn(ack);
    const round = normalizeRound(payload?.round);
    const session = sessions.get(socket.data.uuid);
    if (!round) {
      reply({ ok: false, error: `Unknown round: ${payload?.round}` });
      return;
    }
    if (!session) {
      reply({ ok: false, error: "No interview session for this candidate - start the interview again." });
      return;
    }

    try {
      session.speechSink = (event) => socket.emit("speech", event);
      const opening = await session.enterRound(round);
      console.log(`ROUND ${socket.id} uuid=${session.uuid} round=${session.round}${session.round !== round ? ` (asked for ${round} - a finished round can't be reopened)` : ""}`);
      reply({ ok: true, ...opening });
    } catch (err) {
      const { code, message } = describeGroqError(err);
      console.error(`SWITCH ROUND FAILED ${socket.id}: ${code} ${err.message}`);
      reply({ ok: false, errorCode: code, error: message });
    }
  });

  // Proctoring event from the browser (phase E). The session stamps the time.
  socket.on("proctorEvent", (data) => {
    const session = sessions.get(socket.data.uuid || data?.uuid);
    if (session && !session.finished) session.recordProctorEvent(data);
  });

  // The interviewer's voice failed in the browser and it switched to a
  // fallback voice. Logged so the problem shows up here, next to the interview.
  socket.on("speechProblem", (data) => {
    const reason = String(data?.reason || "unknown").slice(0, 200);
    const fallback = String(data?.fallback || "").slice(0, 20);
    console.warn(`SPEECH PROBLEM uuid=${socket.data.uuid || data?.uuid || "?"}: ${reason} -> ${fallback || "no fallback"}`);
  });

  // Browser-measured latency for the reply to an answer (Feature 3).
  socket.on("turnTimings", (data) => {
    const session = sessions.get(socket.data.uuid);
    if (session) session.recordClientTimings(data);
  });

  // One interview turn. `question` holds the candidate's transcribed answer
  // (field name kept from the original protocol). Acks with the next question.
  socket.on("message", async (data, ack) => {
    const reply = ackFn(ack);
    try {
      if (!data || typeof data.question !== "string") {
        throw new TypeError("The 'question' property must be a string.");
      }
      const session = sessions.get(socket.data.uuid || data.uuid);
      if (!session) {
        throw new Error("No interview session for this candidate - start the interview again.");
      }

      session.speechSink = (event) => socket.emit("speech", event); // this socket (it may have reconnected)
      const result = await session.answer({
        text: data.question,
        clientDurationSec: data.duration,
        timedOut: Boolean(data.timedOut),
        roundTimeUp: Boolean(data.roundTimeUp), // the round's time ran out during this answer
        questionId: data.questionId || null,
      });

      console.log(`RESPONSE (${socket.id}) [${result.question ? result.question.id : "end"}]: ${result.response}`);
      reply({ ok: true, ...result });
    } catch (err) {
      const { code, message } = describeGroqError(err);
      console.error(`ERROR (${socket.id}): ${code} ${err.message}`);
      reply({
        ok: false,
        errorCode: code,
        error: code === "GROQ_ERROR" ? "Sorry, I didn't catch that. Could you say that again?" : message,
        response: "Sorry, I didn't catch that. Could you say that again?",
        speechData: null,
      });
    }
  });
});



// Configure Multer for the uploads folder
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadPath = path.join(__dirname, "./public/uploads");

    // Create uploads folder if it doesn't exist
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }

    cb(null, uploadPath); // Set the destination to the uploads folder
  },
  // A new name for every upload. (Naming it after the candidate made two
  // candidates with the same name overwrite each other's resume.)
  filename: (req, file, cb) => {
    cb(null, `resume-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.pdf`);
  },
});

const RESUME_FILE = /^resume-\d+-[0-9a-f]{12}\.pdf$/;

// The resume file saved with this candidate's application, or null.
async function resumeFileFor(uuid) {
  if (!uuid || mongoose.connection.readyState !== 1) return null;
  try {
    const user = await User.findOne({ uuid }).select("resumeFile").lean();
    return user?.resumeFile || null;
  } catch {
    return null;
  }
}

const upload = multer({ storage });

app.post("/upload", upload.single("resume"), async (req, res) => {
  try {
    const filename = req.file.filename;
    // Check now that the PDF has readable text, so the candidate can be told
    // (a scanned or image resume gets general questions instead).
    let resumeWords = 0;
    try {
      resumeWords = resumeWordCount(await readResumeText(filename));
    } catch (err) {
      console.warn(`Could not read the uploaded resume ${filename}:`, err.message);
    }
    const readable = resumeWords >= MIN_RESUME_WORDS;
    console.log(`UPLOAD ${filename}: ${resumeWords} words of text${readable ? "" : " - NOT readable (scanned/image PDF?)"}`);
    res.status(200).json({
      message: "File uploaded successfully",
      filename,
      filePath: path.join("uploads", filename),
      resumeWords,
      readable,
    });
  } catch (error) {
    res.status(500).json({
      message: "File upload failed",
      error,
    });
  }
});

app.use(express.json());
app.use(bodyParser.json());

// Coding assessment: question bank, code runner and scores.
app.use("/api/coding", require("./coding/routes"));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send("Something broke!");
});

const userSchema = new mongoose.Schema({
  uuid: {
    type: String,
    default: () => crypto.randomUUID(), // Using Node.js built-in crypto module
    unique: true
  },
  name: String,
  email: String,
  role: String,
  additionalInfo: String, // This can be either college name or last company name based on the role
  resumeFile: String, // the uploaded resume in public/uploads (resume-<time>-<random>.pdf)
  interviewStatus: {
    type: String,
    default: "pending",
    enum: ["pending", "scheduled", "completed", "rejected", "accepted"]
  }
});

const User = mongoose.model("User", userSchema);

app.post("/upload-resume", upload.single('resume'), async (req, res) => {
  const { name, email, role, additionalInfo, resumeFile } = req.body;

  try {
    const newUser = new User({ 
      name, 
      email, 
      role, 
      additionalInfo,
      resumeFile: RESUME_FILE.test(String(resumeFile || "")) ? resumeFile : undefined,
      // UUID and interviewStatus will be set by their default values
    });
    await newUser.save();

    // Return a UI-friendly response with all needed information
    res.status(200).json({ 
      success: true,
      message: "Resume uploaded successfully",
      user: {
        uuid: newUser.uuid,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        additionalInfo: newUser.additionalInfo,
        interviewStatus: newUser.interviewStatus,
        applicationDate: newUser._id.getTimestamp() // Extract timestamp from MongoDB ObjectId
      },
      nextSteps: {
        message: "Your application has been received. We will review your resume and contact you soon.",
        status: "pending"
      }
    });
  } catch (err) {
    console.error("Error saving data:", err);
    res.status(500).json({ 
      success: false,
      message: "Error uploading resume", 
      error: err.message 
    });
  }
});

// GET endpoint to retrieve user application data
app.get("/api/allUsers", async (req, res) => {
  try {
    const users = await User.find();
    
    if (!users || users.length === 0) {
      return res.status(404).json({
        success: false,
        message: "No users found"
      });
    }
    
    // Map users to include only the fields you want to expose
    const formattedUsers = users.map(user => ({
      uuid: user.uuid,
      name: user.name,
      email: user.email,
      role: user.role,
      additionalInfo: user.additionalInfo,
      interviewStatus: user.interviewStatus,
      applicationDate: user._id.getTimestamp()
    }));
    
    res.status(200).json({
      success: true,
      user: formattedUsers
    });
  } catch (err) {
    console.error("Error retrieving users data:", err);
    res.status(500).json({
      success: false,
      message: "Error retrieving users data",
      error: err.message
    });
  }
});

// PUT endpoint to update interview status
app.put("/api/applications/:uuid/status", async (req, res) => {
  const { uuid } = req.params;
  const { interviewStatus } = req.body;
  
  try {
    const user = await User.findOne({ uuid });
    
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }
    
    // Update interview status
    user.interviewStatus = interviewStatus;
    await user.save();
    
    res.status(200).json({
      success: true,
      message: "Interview status updated successfully",
      user: {
        uuid: user.uuid,
        name: user.name,
        email: user.email,
        role: user.role,
        interviewStatus: user.interviewStatus,
        applicationDate: user._id.getTimestamp()
      }
    });
  } catch (err) {
    console.error("Error updating interview status:", err);
    res.status(500).json({
      success: false,
      message: "Error updating interview status",
      error: err.message
    });
  }
});



// ---- Groq keys (bring your own key) ----------------------------------------

// Whether candidates may use the shared server key or must bring their own.
app.get("/api/groq/options", (req, res) => {
  res.json({ sharedKeyAvailable: sharedKeyAvailable() });
});

// Checks a candidate's own key before the interview starts. The key is only
// used for this one call - it isn't stored or logged.
app.post("/api/groq/validate", async (req, res) => {
  const result = await validateKey(req.body?.apiKey);
  res.status(result.ok ? 200 : 400).json(result);
});

// The Groq key for a plain HTTP request: the live session's key, else the
// candidate's key from the X-Groq-Api-Key header, else the shared key.
function groqKeyForRequest(req, uuid, { requireSession = false } = {}) {
  const session = uuid ? sessions.get(uuid) : null;
  if (session) return session.apiKey;
  const headerKey = req.get("x-groq-api-key");
  if (headerKey) return resolveKey(headerKey);
  if (requireSession) {
    // Don't let the shared key be used by anyone who isn't in an interview.
    const err = new Error("No active interview for this candidate.");
    err.httpStatus = 409;
    throw err;
  }
  return resolveKey(null);
}

// Speech-to-text for one recorded answer. Done here rather than in the
// browser so no Groq key ever has to be shipped in the client bundle.
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
app.post("/api/transcribe", audioUpload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ ok: false, error: "No audio file received." });
    }
    const apiKey = groqKeyForRequest(req, req.body?.uuid, { requireSession: true });
    const started = Date.now();
    const text = await transcribe(req.file.buffer, req.file.originalname, req.file.mimetype, apiKey);
    res.json({ ok: true, text, transcribeMs: Date.now() - started });
  } catch (err) {
    if (err.httpStatus) {
      return res.status(err.httpStatus).json({ ok: false, error: err.message });
    }
    const { code, message } = describeGroqError(err);
    console.error(`TRANSCRIBE FAILED: ${code} ${err.message}`);
    res.status(code === "GROQ_ERROR" ? 502 : 400).json({ ok: false, errorCode: code, error: message });
  }
});

// Live transcription (streaming STT): a short-lived Azure Speech token for
// the browser. Only for a candidate with an interview in progress - the same
// rule as /api/transcribe - so the key can't be used by anyone else.
app.get("/api/speech/token", async (req, res) => {
  if (!streamingSttEnabled()) {
    return res.json({ ok: false, disabled: true });
  }
  const uuid = req.query.uuid;
  if (!uuid || !sessions.get(uuid)) {
    return res.status(409).json({ ok: false, error: "No active interview for this candidate." });
  }
  try {
    res.json({ ok: true, ...(await getSpeechToken()) });
  } catch (err) {
    console.error("SPEECH TOKEN FAILED:", err.message);
    res.status(502).json({ ok: false, error: "Live transcription is not available right now." });
  }
});

// Latency of the interviewer's replies, per interview (Feature 3). Add
// ?uuid=<candidate> to limit it to one candidate and ?format=text for a table.
app.get("/api/latency", async (req, res) => {
  // Measurement tool, not a product feature: off in production unless enabled.
  if (process.env.NODE_ENV === "production" && process.env.ENABLE_LATENCY_ENDPOINT !== "true") {
    return res.status(404).json({ success: false, message: "Not found" });
  }
  try {
    const summary = await getLatencySummary({ uuid: req.query.uuid || null, limit: Math.min(20, Number(req.query.limit) || 6) });
    if (req.query.format === "text") {
      res.type("text/plain").send(summary.length ? formatLatencyTable(summary) : "No timed interviews yet.");
    } else {
      res.json({ success: true, interviews: summary });
    }
  } catch (err) {
    console.error("Latency summary failed:", err);
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/report/:uuid', async (req, res) => {
  try {
      const { uuid } = req.params;

      const report = await getReport(uuid);

      if (!report) {
          return res.status(404).json({ error: `No report found for UUID: ${uuid}` });
      }

      res.json({
          success: true,
          name: report.name,
          uuid: report.uuid,
          report: report.report,
          createdAt: report.createdAt
      });

  } catch (error) {
      console.error('Error retrieving report:', error);
      res.status(500).json({ error: 'Internal server error', message: error.message });
  }
});

// Generates (or regenerates) the feedback report for a candidate from their
// persisted chat history. Used by the "End Interview" flow so a demo can
// submit early and get a report immediately instead of waiting out the timer.
app.post('/api/generate-report', async (req, res) => {
  try {
    const { uuid, name } = req.body;
    if (!uuid || !name) {
      return res.status(400).json({ success: false, message: 'uuid and name are required' });
    }

    // Use the same Groq key the interview ran on.
    const apiKey = groqKeyForRequest(req, uuid);

    // Close the live session first so a question left unanswered is saved
    // (as skipped) before the transcript is scored.
    const session = sessions.get(uuid);
    if (session) {
      await session.finish();
      sessions.delete(uuid);
    }

    // The session's round reviews (done in the background as rounds ended)
    // are reused; without a live session the saved ones are.
    const reportData = await generateReport(name, uuid, apiKey, { resumeText: session?.resumeText || "", session });
    res.json({ success: true, report: reportData });
  } catch (error) {
    if (error.code === "REPORT_FAILED") {
      console.error("Report generation failed:", error.message);
      return res.status(502).json({ success: false, errorCode: error.code, message: "We couldn't generate your report right now. Please try again." });
    }
    const { code, message } = describeGroqError(error);
    console.error('Error generating report:', code, error.message);
    const status = code === "GROQ_ERROR" ? 500 : 400;
    res.status(status).json({ success: false, errorCode: code, message: code === "GROQ_ERROR" ? 'Failed to generate report' : message, error: error.message });
  }
});


server.listen(3000, () => {
  console.log("Server started on port 3000");
  // Delete old audio, resumes and interview chats (reports are kept) - see cleanup.js.
  startCleanup();
});
