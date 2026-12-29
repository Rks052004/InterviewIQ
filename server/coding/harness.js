// Turns a question's function signature into:
//   - starter code for each language (the candidate's function + generated
//     input/output handling),
//   - the stdin for a batch of tests, and
//   - the expected output lines.
//
// I/O format, the same for every question and language:
//   stdin  = number of test cases T, then each case's arguments as
//            whitespace-separated tokens: int -> "5", int[] -> "3 1 2 3"
//            (length first), string -> "word"
//   stdout = one line per test case: int -> "5", bool -> "true"/"false",
//            string -> as is, int[] -> "1 2 3" (empty array -> empty line)
// All tests run in ONE program execution, so Run/Submit is a single call to
// the compiler service.

const LANGUAGES = ["javascript", "java", "c", "cpp"];
const DIVIDER = "---- Input/output handling: do not edit below this line ----";

// ---------------------------------------------------------------- data format

function serializeValue(type, value) {
  switch (type) {
    case "int":
      return String(value);
    case "int[]":
      return [value.length, ...value].join(" ");
    case "string":
      if (typeof value !== "string" || !value || /\s/.test(value)) {
        throw new Error(`String test values must be one non-empty word: ${JSON.stringify(value)}`);
      }
      return value;
    default:
      throw new Error(`Unsupported parameter type: ${type}`);
  }
}

function formatValue(type, value) {
  switch (type) {
    case "int":
      return String(value);
    case "bool":
      return value ? "true" : "false";
    case "string":
      return String(value);
    case "int[]":
      return value.join(" ");
    default:
      throw new Error(`Unsupported return type: ${type}`);
  }
}

function buildStdin(question, tests) {
  const lines = tests.map((test) => question.params.map((p) => serializeValue(p.type, test.input[p.name])).join(" "));
  return `${tests.length}\n${lines.join("\n")}\n`;
}

const expectedLines = (question, tests) => tests.map((t) => formatValue(question.returns, t.output));

// How values are shown to the candidate in examples and results.
function displayValue(type, value) {
  if (type === "int[]") return `[${value.join(", ")}]`;
  if (type === "string") return `"${value}"`;
  return String(value);
}

const displayInput = (question, input) => question.params.map((p) => `${p.name} = ${displayValue(p.type, input[p.name])}`).join(", ");
const displayOutput = (question, output) => displayValue(question.returns, output);

// Program output -> one entry per test, compared line by line (trailing
// spaces ignored). Missing lines (program crashed part-way) count as failed.
function gradeOutput(question, tests, stdout) {
  const text = String(stdout || "").replace(/\r/g, "");
  const lines = text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  const expected = expectedLines(question, tests);
  return expected.map((want, i) => {
    const got = i < lines.length ? lines[i].trimEnd() : null;
    return { passed: got !== null && got === want.trimEnd(), expected: want, actual: got };
  });
}

// ---------------------------------------------------------------- starters

const JAVA_TYPES = { int: "int", "int[]": "int[]", string: "String", bool: "boolean" };
const CPP_TYPES = { int: "int", "int[]": "vector<int>", string: "string", bool: "bool" };
const JAVA_DEFAULT = { int: "0", "int[]": "new int[0]", string: '""', bool: "false" };
const CPP_DEFAULT = { int: "0", "int[]": "{}", string: '""', bool: "false" };

const argList = (q) => q.params.map((p) => p.name).join(", ");
const typesUsed = (q) => new Set(q.params.map((p) => p.type));

function javascriptStarter(q) {
  const reads = q.params.map((p) => `  const ${p.name} = ${{ int: "readInt", "int[]": "readIntArray", string: "readString" }[p.type]}();`);
  return [
    `function ${q.fn}(${argList(q)}) {`,
    "  // Write your code here",
    "}",
    "",
    `// ${DIVIDER}`,
    "const tokens = require('fs').readFileSync(0, 'utf8').split(/\\s+/).filter(Boolean);",
    "let position = 0;",
    "const next = () => tokens[position++];",
    "const readInt = () => Number(next());",
    ...(typesUsed(q).has("int[]") ? ["const readIntArray = () => Array.from({ length: readInt() }, readInt);"] : []),
    ...(typesUsed(q).has("string") ? ["const readString = () => next();"] : []),
    "const format = (v) => (Array.isArray(v) ? v.join(' ') : String(v));",
    "const T = readInt();",
    "for (let testCase = 0; testCase < T; testCase++) {",
    ...reads,
    `  console.log(format(${q.fn}(${argList(q)})));`,
    "}",
    "",
  ].join("\n");
}

function javaStarter(q) {
  const used = typesUsed(q);
  const signature = q.params.map((p) => `${JAVA_TYPES[p.type]} ${p.name}`).join(", ");
  const reads = q.params.map((p) => `            ${JAVA_TYPES[p.type]} ${p.name} = ${{ int: "readInt", "int[]": "readIntArray", string: "readString" }[p.type]}();`);
  const formatters = {
    int: "    private static String format(int v) { return String.valueOf(v); }",
    bool: '    private static String format(boolean v) { return v ? "true" : "false"; }',
    string: "    private static String format(String v) { return v; }",
    "int[]": [
      "    private static String format(int[] v) {",
      "        StringBuilder sb = new StringBuilder();",
      "        for (int i = 0; i < v.length; i++) { if (i > 0) sb.append(' '); sb.append(v[i]); }",
      "        return sb.toString();",
      "    }",
    ].join("\n"),
  };
  return [
    "import java.util.*;",
    "import java.io.*;",
    "",
    "// Keep the class name \"prog\" - the online compiler requires it.",
    "public class prog {",
    `    static ${JAVA_TYPES[q.returns]} ${q.fn}(${signature}) {`,
    "        // Write your code here",
    `        return ${JAVA_DEFAULT[q.returns]};`,
    "    }",
    "",
    `    // ${DIVIDER}`,
    "    private static StringTokenizer in;",
    "    private static int readInt() { return Integer.parseInt(in.nextToken()); }",
    ...(used.has("int[]") ? ["    private static int[] readIntArray() { int n = readInt(); int[] a = new int[n]; for (int i = 0; i < n; i++) a[i] = readInt(); return a; }"] : []),
    ...(used.has("string") ? ["    private static String readString() { return in.nextToken(); }"] : []),
    formatters[q.returns],
    "",
    "    public static void main(String[] args) throws IOException {",
    "        BufferedReader reader = new BufferedReader(new InputStreamReader(System.in));",
    "        StringBuilder all = new StringBuilder();",
    "        String line;",
    "        while ((line = reader.readLine()) != null) all.append(line).append(' ');",
    "        in = new StringTokenizer(all.toString());",
    "        int T = readInt();",
    "        for (int testCase = 0; testCase < T; testCase++) {",
    ...reads,
    `            System.out.println(format(${q.fn}(${argList(q)})));`,
    "        }",
    "    }",
    "}",
    "",
  ].join("\n");
}

function cppStarter(q) {
  const used = typesUsed(q);
  const signature = q.params.map((p) => `${CPP_TYPES[p.type]} ${p.name}`).join(", ");
  const reads = q.params.map((p) => `        ${CPP_TYPES[p.type]} ${p.name} = ${{ int: "readInt", "int[]": "readIntArray", string: "readString" }[p.type]}();`);
  const formatters = {
    int: "static string format(int v) { return to_string(v); }",
    bool: 'static string format(bool v) { return v ? "true" : "false"; }',
    string: "static string format(const string& v) { return v; }",
    "int[]": [
      "static string format(const vector<int>& v) {",
      "    string s;",
      "    for (size_t i = 0; i < v.size(); i++) { if (i) s += ' '; s += to_string(v[i]); }",
      "    return s;",
      "}",
    ].join("\n"),
  };
  return [
    "#include <bits/stdc++.h>",
    "using namespace std;",
    "",
    `${CPP_TYPES[q.returns]} ${q.fn}(${signature}) {`,
    "    // Write your code here",
    `    return ${CPP_DEFAULT[q.returns]};`,
    "}",
    "",
    `// ${DIVIDER}`,
    "static int readInt() { int x = 0; cin >> x; return x; }",
    ...(used.has("int[]") ? ["static vector<int> readIntArray() { int n = readInt(); vector<int> a(n); for (auto& x : a) cin >> x; return a; }"] : []),
    ...(used.has("string") ? ["static string readString() { string s; cin >> s; return s; }"] : []),
    formatters[q.returns],
    "",
    "int main() {",
    "    int T = readInt();",
    "    for (int testCase = 0; testCase < T; testCase++) {",
    ...reads,
    `        cout << format(${q.fn}(${argList(q)})) << endl;`,
    "    }",
    "    return 0;",
    "}",
    "",
  ].join("\n");
}

function cStarter(q) {
  const used = typesUsed(q);
  const cParams = q.params.flatMap((p) =>
    p.type === "int[]" ? [`int* ${p.name}`, `int ${p.name}Size`] : [`${{ int: "int", string: "char*" }[p.type]} ${p.name}`]
  );
  const cArgs = q.params.flatMap((p) => (p.type === "int[]" ? [p.name, `${p.name}Size`] : [p.name]));
  const returnsArray = q.returns === "int[]";
  if (returnsArray) {
    cParams.push("int* returnSize");
    cArgs.push("&resultSize");
  }
  const cReturn = { int: "int", bool: "bool", string: "char*", "int[]": "int*" }[q.returns];
  const body = {
    int: ["    return 0;"],
    bool: ["    return false;"],
    string: ["    // Return a string you allocated with malloc (remember the '\\0').", '    return "";'],
    "int[]": ["    // Return an array you allocated with malloc and set *returnSize to its length.", "    *returnSize = 0;", "    return NULL;"],
  }[q.returns];
  const reads = q.params.map((p) =>
    p.type === "int[]"
      ? `        int ${p.name}Size; int* ${p.name} = readIntArray(&${p.name}Size);`
      : p.type === "string"
      ? `        char* ${p.name} = readString();`
      : `        int ${p.name} = readInt();`
  );
  const call = `${q.fn}(${cArgs.join(", ")})`;
  const print = {
    int: [`        printf("%d\\n", ${call});`],
    bool: [`        printf("%s\\n", ${call} ? "true" : "false");`],
    string: [`        char* result = ${call};`, '        printf("%s\\n", result ? result : "");'],
    "int[]": [
      "        int resultSize = 0;",
      `        int* result = ${call};`,
      '        for (int i = 0; i < resultSize; i++) printf(i ? " %d" : "%d", result[i]);',
      '        printf("\\n");',
    ],
  }[q.returns];
  return [
    "#include <stdio.h>",
    "#include <stdlib.h>",
    "#include <string.h>",
    "#include <stdbool.h>",
    "",
    `${cReturn} ${q.fn}(${cParams.join(", ")}) {`,
    "    // Write your code here",
    ...body,
    "}",
    "",
    `// ${DIVIDER}`,
    "static int readInt(void) { int x = 0; if (scanf(\"%d\", &x) != 1) exit(0); return x; }",
    ...(used.has("int[]")
      ? ["static int* readIntArray(int* size) { *size = readInt(); int* a = malloc(sizeof(int) * (*size > 0 ? *size : 1)); for (int i = 0; i < *size; i++) a[i] = readInt(); return a; }"]
      : []),
    ...(used.has("string") ? ['static char* readString(void) { char* s = malloc(100005); if (scanf("%100004s", s) != 1) exit(0); return s; }'] : []),
    "",
    "int main(void) {",
    "    int T = readInt();",
    "    for (int testCase = 0; testCase < T; testCase++) {",
    ...reads,
    ...print,
    "        fflush(stdout);",
    "    }",
    "    return 0;",
    "}",
    "",
  ].join("\n");
}

// Replaces the starter's function body ("// Write your code here" up to the
// function's closing brace) with `body`. Bodies use 4 spaces per indent
// level; JavaScript starters use 2, so the body is converted.
function withBody(starter, body, language) {
  const lines = starter.split("\n");
  const start = lines.findIndex((l) => l.includes("// Write your code here"));
  const indent = lines[start].match(/^\s*/)[0];
  let end = start + 1;
  while (lines[end].replace(/\s/g, "") !== "}" || lines[end].match(/^\s*/)[0].length >= indent.length) end++;
  const bodyLines = String(body)
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => {
      const lead = l.match(/^ */)[0].length;
      const relative = language === "javascript" ? " ".repeat(lead / 2) : " ".repeat(lead);
      return `${indent}${relative}${l.trimStart()}`;
    });
  return [...lines.slice(0, start), ...bodyLines, ...lines.slice(end)].join("\n");
}

// The model solution as the candidate would have written it: the starter's
// includes/imports and function with the solution body, without the
// generated input/output code.
function solutionCode(question, language, body) {
  const full = withBody(starterCode(question)[language], body, language);
  const lines = full.split("\n");
  const cut = lines.findIndex((l) => l.includes(DIVIDER));
  const kept = lines.slice(0, cut);
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  if (language === "java") kept.push("}");
  return kept.join("\n");
}

function starterCode(question) {
  return {
    javascript: javascriptStarter(question),
    java: javaStarter(question),
    c: cStarter(question),
    cpp: cppStarter(question),
  };
}

module.exports = {
  LANGUAGES,
  DIVIDER,
  buildStdin,
  expectedLines,
  gradeOutput,
  displayInput,
  displayOutput,
  starterCode,
  withBody,
  solutionCode,
};
