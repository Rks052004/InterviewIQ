// Cleans up old data when the server starts (and once a day after that).
//
//   - Reply audio (public/temp/audio): all of it at startup - it's only
//     needed while a reply plays, and interviews don't survive a restart.
//     While running, speech.js deletes clips older than 2 hours.
//   - Uploaded resumes (public/uploads/*.pdf + their .ocr.txt) older than
//     the retention period.
//   - Interview conversation records older than the retention period:
//     question/answer turns (InterviewTurn), the per-interview record
//     (Interview) and old-style chat messages (Chat).
//
// Kept: feedback reports (Report), coding results (CodingSession), user
// accounts (User) and the cached fixed interviewer phrases (.cache/tts).
//
// server/.env:
//   CLEANUP_RETENTION_DAYS=7   how old data must be to be deleted (default 7)
//   CLEANUP_ON_START=false     switch the cleanup off
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const { Chat, InterviewTurn, Interview } = require("./models");

const PUBLIC_DIR = path.join(__dirname, "public");
const AUDIO_DIR = path.join(PUBLIC_DIR, "temp", "audio");
const UPLOADS_DIR = path.join(PUBLIC_DIR, "uploads");
const DAY_MS = 24 * 60 * 60 * 1000;
const dirs = { audio: AUDIO_DIR, uploads: UPLOADS_DIR }; // tests point these at temp folders

const enabled = () => process.env.CLEANUP_ON_START !== "false";

function retentionDays() {
    const days = Number(process.env.CLEANUP_RETENTION_DAYS);
    return Number.isFinite(days) && days > 0 ? days : 7;
}

// Deletes files in `dir` that `shouldDelete(name, stat)` picks. Returns how
// many were deleted. A missing folder is fine.
async function deleteFiles(dir, shouldDelete) {
    let names = [];
    try {
        names = await fs.promises.readdir(dir);
    } catch {
        return 0;
    }
    let deleted = 0;
    for (const name of names) {
        if (name.startsWith(".")) continue; // .gitkeep and other dot files
        const file = path.join(dir, name);
        try {
            const stat = await fs.promises.stat(file);
            if (!stat.isFile() || !shouldDelete(name, stat)) continue;
            await fs.promises.unlink(file);
            deleted += 1;
        } catch (err) {
            console.warn(`CLEANUP could not delete ${name}:`, err.message);
        }
    }
    return deleted;
}

// Documents created before `cutoff`, found by their _id's creation time
// (works for collections without timestamps too).
const olderThan = (cutoff) => ({ _id: { $lt: mongoose.Types.ObjectId.createFromTime(Math.floor(cutoff / 1000)) } });

async function cleanDatabase(cutoff) {
    if (mongoose.connection.readyState !== 1) {
        // Wait (up to a minute) for the connection models.js opens.
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("MongoDB not connected after 60 s")), 60000);
            mongoose.connection.once("open", () => {
                clearTimeout(timer);
                resolve();
            });
        });
    }
    const filter = olderThan(cutoff);
    const [turns, interviews, chats] = await Promise.all([
        InterviewTurn.deleteMany(filter),
        Interview.deleteMany(filter),
        Chat.deleteMany(filter),
    ]);
    return { turns: turns.deletedCount, interviews: interviews.deletedCount, chats: chats.deletedCount };
}

// `allAudio`: delete every reply clip (startup) instead of only old ones.
async function runCleanup({ allAudio = false, now = Date.now() } = {}) {
    const days = retentionDays();
    const cutoff = now - days * DAY_MS;
    const audio = await deleteFiles(dirs.audio, (_, stat) => allAudio || stat.mtimeMs < now - 2 * 60 * 60 * 1000);
    const resumes = await deleteFiles(dirs.uploads, (name, stat) => /\.(pdf|ocr\.txt)$/i.test(name) && stat.mtimeMs < cutoff);
    let db = null;
    try {
        db = await cleanDatabase(cutoff);
    } catch (err) {
        console.warn("CLEANUP skipped the database:", err.message);
    }
    console.log(
        `CLEANUP (older than ${days} days): ${audio} audio file(s), ${resumes} resume file(s)` +
            (db ? `, ${db.turns} interview turn(s), ${db.interviews} interview record(s), ${db.chats} old chat message(s)` : "") +
            " deleted. Reports, coding results and users are kept."
    );
    return { audio, resumes, ...(db || {}) };
}

// At startup, then once a day.
function startCleanup() {
    if (!enabled()) {
        console.log("CLEANUP is off (CLEANUP_ON_START=false).");
        return;
    }
    runCleanup({ allAudio: true }).catch((err) => console.error("CLEANUP failed:", err.message));
    setInterval(() => {
        runCleanup().catch((err) => console.error("CLEANUP failed:", err.message));
    }, DAY_MS).unref();
}

module.exports = { startCleanup, runCleanup, retentionDays, _dirs: dirs };
