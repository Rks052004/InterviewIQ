// Cleanup test: old audio, resumes and interview chats are deleted; reports,
// coding results, users, recent data and dot files are kept.
//
//   cd server
//   npm run test:cleanup
//
// Uses a throwaway in-memory MongoDB and temp folders - never your real
// database, uploads or server/.env (see SAFETY in db.test.js).
const path = require("path");
const os = require("os");
const fs = require("fs");
const assert = require("assert");
const { MongoMemoryServer } = require("mongodb-memory-server");

const SERVER_DIR = path.join(__dirname, "..");
const DAY = 24 * 60 * 60 * 1000;

(async () => {
  const mongo = await MongoMemoryServer.create();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-cleanuptest-"));
  process.chdir(workDir); // no server/.env here, so the test URI stays
  Object.assign(process.env, { MONGODB_URI: mongo.getUri("interviewiq-cleanup-test"), CLEANUP_RETENTION_DAYS: "7" });

  const mongoose = require("mongoose");
  const { Chat, InterviewTurn, Interview, Report } = require(path.join(SERVER_DIR, "models"));
  const cleanup = require(path.join(SERVER_DIR, "cleanup"));
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(process.env.MONGODB_URI)) throw new Error("Refusing to run: not the local test database.");
  await mongoose.connection.asPromise();

  // files
  const audioDir = path.join(workDir, "audio");
  const uploadsDir = path.join(workDir, "uploads");
  fs.mkdirSync(audioDir);
  fs.mkdirSync(uploadsDir);
  Object.assign(cleanup._dirs, { audio: audioDir, uploads: uploadsDir });
  const make = (dir, name, ageDays) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "x");
    const t = new Date(Date.now() - ageDays * DAY);
    fs.utimesSync(file, t, t);
  };
  make(audioDir, "new.mp3", 0);
  make(audioDir, "old.wav", 1);
  make(uploadsDir, "resume-1-aaaaaaaaaaaa.pdf", 10);
  make(uploadsDir, "resume-1-aaaaaaaaaaaa.pdf.ocr.txt", 10);
  make(uploadsDir, "Ravi.pdf", 30);
  make(uploadsDir, "resume-2-bbbbbbbbbbbb.pdf", 1);
  make(uploadsDir, ".gitkeep", 100);

  // database: one old and one new of each
  const oldId = () => mongoose.Types.ObjectId.createFromTime(Math.floor((Date.now() - 10 * DAY) / 1000));
  const turn = (id) => ({ ...(id ? { _id: id } : {}), uuid: "u", interviewId: "i", sequence: 1, questionId: "q", questionText: "Q?", round: "technical", questionType: "main", askedAt: new Date(), status: "answered" });
  await InterviewTurn.create([turn(oldId()), { ...turn(), questionId: "q2" }]);
  await Interview.create([{ _id: oldId(), interviewId: "old", uuid: "u" }, { interviewId: "new", uuid: "u" }]);
  await Chat.create([{ _id: oldId(), name: "n", user_msg: "a", ai: "b", duration: 1, uuid: "u" }, { name: "n", user_msg: "a", ai: "b", duration: 1, uuid: "u" }]);
  await Report.collection.insertOne({ _id: oldId(), uuid: "u", report: { overall: 1 } });

  // startup run: all audio goes
  const result = await cleanup.runCleanup({ allAudio: true });
  assert.deepStrictEqual(fs.readdirSync(audioDir), [], "all reply audio deleted at startup");
  assert.deepStrictEqual(fs.readdirSync(uploadsDir).sort(), [".gitkeep", "resume-2-bbbbbbbbbbbb.pdf"], "old resumes (+ OCR text) deleted, recent ones and dot files kept");
  assert.strictEqual(await InterviewTurn.countDocuments(), 1, "old interview turns deleted");
  assert.strictEqual(await Interview.countDocuments(), 1, "old interview records deleted");
  assert.strictEqual(await Chat.countDocuments(), 1, "old chat messages deleted");
  assert.strictEqual(await Report.countDocuments(), 1, "reports kept, however old");
  assert.deepStrictEqual(result, { audio: 2, resumes: 3, turns: 1, interviews: 1, chats: 1 });

  // periodic run: only audio older than 2 hours
  make(audioDir, "playing.mp3", 0);
  make(audioDir, "stale.mp3", 1);
  await cleanup.runCleanup();
  assert.deepStrictEqual(fs.readdirSync(audioDir), ["playing.mp3"], "while running, only old audio is deleted");

  console.log("CLEANUP TESTS PASSED");
  await mongoose.disconnect();
  await mongo.stop();
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
