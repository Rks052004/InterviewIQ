// Run: npm run test:conversation (no network, no database; fake AI replies)
// Conversation tests: the interviewer builds on what the candidate says -
// cross-questions (incl. contradictions), bridges and reworded next
// questions, reactions to jokes / nonsense / rude answers.
process.env.ROUND_TARGET_SEC = '600';
process.env.GROQ_API_KEY = 'gsk_' + 'C'.repeat(40); process.env.AZURE_SPEECH_KEY = 'x'; process.env.AZURE_SPEECH_REGION = 'eastus';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/test?serverSelectionTimeoutMS=300';
const assert = require('assert');
const eng = require('../chatEngine');
require('../speech')._deps.synthesizePcm = async () => ({ pcm: Buffer.alloc(3200), visemes: [{ visemeId: 1, audioOffset: 10 }], durationMs: 100 });
const saved = []; let evals = []; const evalPrompts = [];
let now = 1_000_000;
eng._deps.now = () => now;
eng._deps.saveClientTimings = async () => {};
eng._deps.readResumeText = async () => 'Resume: Java, MySQL. Project: Hospital Management System.' + ' Built web apps with Java and MySQL.'.repeat(8);
eng._deps.speak = async (parts) => ({ speechData: { audioFilePath: 'x.wav', visemes: [{ visemeId: 1, audioOffset: 2000 }] }, ttsMs: 1, segments: parts.length, cachedSegments: 0 });
eng._deps.saveTurn = async (d) => { saved.push(d); };
eng._deps.saveInterview = async () => {};
eng._deps.completeJson = async (msgs) => {
  if (msgs[0].content.includes('feedback report')) {
    const ids = [...msgs[1].content.matchAll(/"questionId": "([^"]+)"/g)].map((m) => m[1]);
    return { questions: ids.map((id) => ({ questionId: id, verdict: 'partial', score: 5, whatWasWrong: [], expectedAnswer: [], tip: '' })), round: { summary: 's', strengths: [], improvements: [] } };
  }
  if (msgs[0].content.includes('write job interview questions') || msgs[0].content.includes('one more question')) {
    return { questions: ['Q1 about Java?', 'Q2 about MySQL indexes?', 'Q3 about testing?', 'Q4 about Git?', 'Q5 about OOP?'].map((q) => ({ question: q, topic: q.split(' ')[2] })), question: 'Extra?', topic: 'x' };
  }
  evalPrompts.push(msgs);
  const e = evals.shift(); if (e instanceof Error) throw e; return e;
};
const ev = (quality, extra = {}) => ({ quality, gap: '', acknowledgement: '', followUp: '', redirect: '', ...extra });
const last = () => saved[saved.length - 1];

(async () => {
  const s = new eng.InterviewSession({ uuid: 'c1', name: 'Ritik', filename: 'r.pdf' });
  let r = await s.enterRound('technical');
  assert.ok(r.response.endsWith('Q1 about Java?'));

  // ---- the answer check sees the next planned question and earlier answers
  evals = [ev('complete', { acknowledgement: 'So you mostly used Java for the backend.', followUp: 'You said you used JDBC - why not an ORM?', dig: true })];
  r = await s.answer({ text: 'I used Java with JDBC for the hospital system backend.' });
  assert.strictEqual(r.question.id, 'technical-q1-f1');
  assert.strictEqual(r.response, 'So you mostly used Java for the backend. You said you used JDBC - why not an ORM?');
  assert.ok(evalPrompts[0][1].content.includes('Q2 about MySQL indexes?'), 'next planned question given: ' + evalPrompts[0][1].content.slice(-200));
  assert.ok(evalPrompts[0][0].content.includes('"bridge"'), 'asked for a bridge');

  // ---- complete + interesting thread (dig) -> a second follow-up on a complete answer
  evals = [ev('complete', { followUp: 'How did you handle connection pooling then?', dig: true })];
  r = await s.answer({ text: 'JDBC gave me full control over the SQL.' });
  assert.strictEqual(r.question.id, 'technical-q1-f2');

  // ---- moving on: a bridge + the next planned question reworded to follow on
  evals = [ev('complete', { followUp: '', bridge: 'Since you brought up raw SQL, let me stay on the database for a moment', nextQuestion: 'With raw SQL in that project, how did you use indexes to keep queries fast?' })];
  r = await s.answer({ text: 'I used HikariCP for pooling.' });
  assert.strictEqual(r.question.id, 'technical-q2');
  assert.strictEqual(r.response, 'Since you brought up raw SQL, let me stay on the database for a moment. With raw SQL in that project, how did you use indexes to keep queries fast?');
  assert.strictEqual(s.currentMain.text, 'With raw SQL in that project, how did you use indexes to keep queries fast?');
  // the earlier answers are passed on for the next check
  evals = [ev('partial', { followUp: 'Which columns did you index?' })];
  r = await s.answer({ text: 'I added some indexes.' });
  assert.ok(evalPrompts[3][1].content.includes('Earlier in this interview:') && evalPrompts[3][1].content.includes('HikariCP'), 'earlier exchanges in the prompt');

  // ---- contradiction -> cross-question it (reason "contradiction")
  evals = [ev('complete', { followUp: 'Earlier you said you wrote raw SQL, but now you say you never wrote SQL - which is it?', contradiction: 'Said raw SQL earlier, now says never wrote SQL.' })];
  r = await s.answer({ text: 'Actually I never wrote any SQL myself.' });
  assert.strictEqual(r.question.id, 'technical-q2-f2'); assert.strictEqual(r.question.reason, 'contradiction');

  // ---- a joke / nonsense answer: reaction + the same question again, once
  evals = [ev('nonsense', { reaction: "Ha, I don't think that's a serious answer" })];
  r = await s.answer({ text: 'banana banana' });
  assert.strictEqual(r.question.id, 'technical-q2-f3'); assert.strictEqual(r.question.reason, 'reaction');
  assert.ok(r.response.startsWith("Ha, I don't think that's a serious answer.") && r.response.endsWith(s.currentMain.text), r.response);
  // follow-up budget (3) used: on to the next main question, with a reaction prefix and NOT a reworded question
  evals = [ev('nonsense', { reaction: 'Okay, moving on then', nextQuestion: 'Should not be used?', bridge: 'x' })];
  r = await s.answer({ text: 'lol' });
  assert.strictEqual(r.question.id, 'technical-q3'); assert.strictEqual(r.response, 'Okay, moving on then. Q3 about testing?');

  // ---- rude answer: professional reaction, re-ask once, flagged for the report
  evals = [ev('inappropriate', { reaction: 'Let us keep this professional, please' })];
  r = await s.answer({ text: 'this is a stupid question' });
  assert.strictEqual(r.question.id, 'technical-q3-f1'); assert.strictEqual(r.question.reason, 'reaction');
  assert.ok(r.response.startsWith('Let us keep this professional, please.'), r.response);
  assert.strictEqual(s.proctoring.filter((e) => e.type === 'unprofessional_answer').length, 1);
  assert.strictEqual(s.proctoring[0].questionId, 'technical-q3');
  assert.strictEqual(eng.summarizeProctoring(s.proctoring).flagged, 1);
  // the browser can't send that kind of event itself
  assert.strictEqual(s.recordProctorEvent({ type: 'unprofessional_answer' }), false);
  // no reaction written by the model -> a fixed professional line
  evals = [ev('inappropriate', { reaction: '' })];
  r = await s.answer({ text: 'whatever, idiot' });
  assert.strictEqual(r.question.id, 'technical-q4'); assert.ok(r.response.startsWith("Let's keep this professional, please.") || r.response.startsWith("Let's keep things respectful, please."), r.response);

  // ---- a model reaction or bridge that judges / asks is dropped
  const out = await (async () => {
    evals = [{ quality: 'complete', acknowledgement: 'ok', followUp: 'Not a question.', bridge: 'Great answer', nextQuestion: 'No question mark', reaction: 'x' }];
    return eng.evaluateAnswer({ round: 'technical', context: '', thread: [], question: 'Q?', answer: 'a', timedOut: false, nextQuestion: { text: 'N?', topic: 't' }, apiKey: 'k' });
  })();
  assert.strictEqual(out.followUp, ''); assert.strictEqual(out.bridge, ''); assert.strictEqual(out.nextQuestion, ''); assert.strictEqual(out.reaction, '');

  console.log('CONVERSATION TESTS PASSED');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
