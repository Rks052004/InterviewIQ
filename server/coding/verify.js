// Checks the coding question bank. Run from server/:  node coding/verify.js
//
//  1. Every question has a model solution in all four languages and an
//     explanation (solutions.js), and every solution passes every test.
//     That also proves each expected output is right.
//  2. The untouched starter code compiles and runs in every language (it
//     should print one line per test).
//
// Needs node, and gcc, g++ and javac/java on PATH for C, C++ and Java
// (a language whose compiler is missing is skipped with a note).
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { QUESTIONS, TIME_LIMIT_SEC } = require("./questions");
const SOLUTIONS = require("./solutions");
const { starterCode, buildStdin, gradeOutput, withBody, LANGUAGES } = require("./harness");

const has = (cmd, flag) => spawnSync(cmd, [flag], { encoding: "utf8" }).status === 0;
const available = { javascript: has("node", "--version"), c: has("gcc", "--version"), cpp: has("g++", "--version"), java: has("javac", "-version") && has("java", "-version") };

// Compiles (if needed) and runs one program locally.
function runLocal(language, code, stdin) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iq-verify-"));
  const exe = path.join(dir, process.platform === "win32" ? "prog.exe" : "prog");
  const file = path.join(dir, { javascript: "prog.js", c: "prog.c", cpp: "prog.cpp", java: "prog.java" }[language]);
  fs.writeFileSync(file, code);
  const steps = {
    javascript: [["node", [file]]],
    c: [["gcc", ["-O1", "-o", exe, file]], [exe, []]],
    cpp: [["g++", ["-std=c++17", "-O1", "-o", exe, file]], [exe, []]],
    java: [["javac", [file]], ["java", ["-cp", dir, "prog"]]],
  }[language];
  let out = null;
  for (const [cmd, args] of steps) {
    const r = spawnSync(cmd, args, { input: stdin, encoding: "utf8", timeout: 20000 });
    if (r.status !== 0) return { error: `${path.basename(cmd)} failed:\n${String(r.stderr || r.error || "").slice(0, 800)}` };
    out = r.stdout;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { stdout: out };
}

let failures = 0;
const fail = (msg) => {
  failures++;
  console.log(`  FAIL ${msg}`);
};

const byDifficulty = {};
for (const q of QUESTIONS) byDifficulty[q.difficulty] = (byDifficulty[q.difficulty] || 0) + 1;
console.log(`Checking ${QUESTIONS.length} questions (${Object.entries(byDifficulty).map(([d, n]) => `${n} ${d}`).join(", ")}).`);
console.log(`Compilers: ${LANGUAGES.map((l) => `${l}=${available[l] ? "yes" : "missing"}`).join(", ")}`);

const ids = new Set();
for (const q of QUESTIONS) {
  const before = failures;
  if (ids.has(q.id)) fail(`${q.id}: duplicate id`);
  ids.add(q.id);
  if (!TIME_LIMIT_SEC[q.difficulty]) fail(`${q.id}: unknown difficulty ${q.difficulty}`);
  const tests = [...q.examples, ...q.hidden];
  if (q.examples.length < 1 || q.hidden.length < 3) fail(`${q.id}: needs examples and at least 3 hidden tests`);
  const solution = SOLUTIONS[q.id];
  if (!solution || !solution.explanation || !solution.complexity) fail(`${q.id}: missing solution, explanation or complexity in solutions.js`);

  const stdin = buildStdin(q, tests);
  const starters = starterCode(q);
  for (const language of LANGUAGES) {
    if (!available[language]) continue;
    if (!solution?.[language]) {
      fail(`${q.id}: no ${language} solution`);
      continue;
    }
    // 1. model solution passes every test
    const run = runLocal(language, withBody(starters[language], solution[language], language), stdin);
    if (run.error) fail(`${q.id} ${language} solution: ${run.error}`);
    else gradeOutput(q, tests, run.stdout).forEach((r, i) => { if (!r.passed) fail(`${q.id} ${language} test ${i + 1}: expected "${r.expected}", solution gave "${r.actual}"`); });
    // 2. untouched starter compiles and prints a line per test
    if (language !== "javascript") {
      const plain = runLocal(language, starters[language], stdin);
      if (plain.error) fail(`${q.id} ${language} starter: ${plain.error}`);
      else if (gradeOutput(q, tests, plain.stdout).some((r) => r.actual === null)) fail(`${q.id} ${language} starter did not print a line per test`);
    }
  }
  if (failures === before) console.log(`  ok ${q.id}`);
}
for (const id of Object.keys(SOLUTIONS)) if (!ids.has(id)) fail(`solutions.js has "${id}" but questions.js doesn't`);
console.log(failures ? `\n${failures} problem(s) found.` : "\nAll questions verified.");
process.exit(failures ? 1 : 0);
