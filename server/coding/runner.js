// Runs candidate code on the Wandbox online compiler (real gcc / OpenJDK /
// Node.js) - the code never runs on our own server. Called only from the
// server so hidden tests never reach the browser.
const axios = require("axios");
const { buildStdin, gradeOutput } = require("./harness");

const RUNNER_URL = process.env.CODE_RUNNER_URL || "https://wandbox.org/api/compile.json";
const COMPILERS = {
  javascript: process.env.WANDBOX_COMPILER_JS || "nodejs-20.17.0",
  java: process.env.WANDBOX_COMPILER_JAVA || "openjdk-jdk-21+35",
  c: process.env.WANDBOX_COMPILER_C || "gcc-13.2.0-c",
  cpp: process.env.WANDBOX_COMPILER_CPP || "gcc-13.2.0",
};
const RUN_TIMEOUT_MS = 30000;
const MAX_MESSAGE = 3000;

class RunnerError extends Error {}

const clip = (text) => {
  const s = String(text || "").trim();
  return s.length > MAX_MESSAGE ? `${s.slice(0, MAX_MESSAGE)}\n...` : s;
};

// One program execution. Returns { compileError, stdout, stderr, exitCode }.
async function executeOnWandbox({ language, code, stdin }) {
  let data;
  try {
    const res = await axios.post(RUNNER_URL, { compiler: COMPILERS[language], code, stdin }, { timeout: RUN_TIMEOUT_MS });
    data = res.data || {};
  } catch (err) {
    throw new RunnerError(err.code === "ECONNABORTED" ? "The compiler service timed out. Please try again." : "The compiler service is not reachable right now. Please try again.");
  }
  const ran = data.program_output !== undefined || data.program_error !== undefined;
  const compileFailed = Boolean(data.compiler_error) && !ran && String(data.status) !== "0";
  return {
    compileError: compileFailed ? clip(data.compiler_error) : null,
    stdout: data.program_output || "",
    stderr: data.program_error || "",
    exitCode: Number(data.status ?? 0),
    signal: data.signal || null,
  };
}

const deps = { execute: executeOnWandbox };

// Runs all `tests` of `question` in one execution and grades each one.
async function runTests({ question, language, code, tests }) {
  if (!COMPILERS[language]) throw new RunnerError(`Unsupported language: ${language}`);
  const result = await deps.execute({ language, code, stdin: buildStdin(question, tests) });
  if (result.compileError) {
    return { compileError: result.compileError, runtimeError: null, results: tests.map(() => ({ passed: false, expected: null, actual: null })) };
  }
  const failedRun = result.exitCode !== 0 || result.signal;
  const runtimeError = failedRun
    ? clip(result.stderr || (result.signal ? `Program was stopped (${result.signal}) - it may have taken too long.` : `Program exited with code ${result.exitCode}.`))
    : null;
  return { compileError: null, runtimeError, results: gradeOutput(question, tests, result.stdout) };
}

module.exports = { runTests, RunnerError, COMPILERS, _deps: deps };
