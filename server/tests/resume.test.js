// Run: npm run test:resume (no network, no database; uses fake AI replies)
// Resume reading: image-only PDFs are read with OCR, and an unreadable
// resume never reaches the AI as "the resume" (it used to invent projects).
process.env.GROQ_API_KEY = 'gsk_' + 'S'.repeat(40); process.env.AZURE_SPEECH_KEY = 'x'; process.env.AZURE_SPEECH_REGION = 'eastus';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/test?serverSelectionTimeoutMS=300';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const eng = require('../chatEngine');
const { jpegsInPdf } = require('../resumeOcr');

(async () => {
  // 1. Word counting / readability
  assert.strictEqual(eng.resumeWordCount(''), 0);
  assert.ok(!eng.resumeIsReadable('Resume'));
  assert.ok(eng.resumeIsReadable('Built web apps with React and Node. '.repeat(8)));

  // 2. An unreadable resume: no profile, general questions, and the prompt
  //    says there's no resume instead of passing an empty one.
  const prompts = [];
  eng._deps.completeJson = async (msgs) => {
    prompts.push(msgs.map((m) => m.content).join('\n'));
    return { questions: [{ question: 'Which programming language do you enjoy most, and why?', topic: 'languages' }] };
  };
  const plan = await eng.buildProfileAndPlan({ name: 'R', resumeText: '', round: 'technical', apiKey: 'k' });
  assert.strictEqual(plan.profile, null);
  assert.strictEqual(prompts.length, 1);
  assert.ok(!prompts[0].includes('read resumes'), 'no profile call for an empty resume');
  assert.ok(prompts[0].includes('could not be read'), 'the AI is told the resume is unreadable');
  assert.ok(!/Resume:\s*$/m.test(prompts[0]), 'no empty "Resume:" block');
  assert.ok(plan.questions.length >= 1);
  assert.ok(eng.contextForRound('project', null, '').includes('could not be read'));

  // 3. A readable resume still builds a profile.
  prompts.length = 0;
  eng._deps.completeJson = async (msgs) => {
    prompts.push(msgs[0].content);
    return { profile: { skills: [], projects: [{ name: 'X', summary: 'y', tech: [] }] }, questions: [] };
  };
  const ok = await eng.buildProfileAndPlan({ name: 'R', resumeText: 'Built web apps with React and Node. '.repeat(8), round: 'technical', apiKey: 'k' });
  assert.ok(prompts[0].includes('read resumes'));
  assert.ok(ok.profile && ok.profile.projects.length === 1);

  // 4. OCR: an image-only PDF (a fictional resume rendered as one JPEG).
  const fixture = path.join(__dirname, 'fixtures', 'image-only-resume.pdf');
  assert.strictEqual(jpegsInPdf(fs.readFileSync(fixture)).length, 1);
  const uploads = path.join(__dirname, '..', 'public', 'uploads');
  fs.mkdirSync(uploads, { recursive: true });
  const name = `resume-${Date.now()}-0123456789ab.pdf`;
  fs.copyFileSync(fixture, path.join(uploads, name));
  try {
    const t0 = Date.now();
    const text = await eng.readResumeText(name);
    console.log(`OCR: ${eng.resumeWordCount(text)} words in ${Date.now() - t0} ms`);
    assert.ok(eng.resumeIsReadable(text), 'OCR text is long enough');
    assert.ok(/Library Booking System/i.test(text), 'OCR found the project name');
    assert.ok(/Django/i.test(text) && /PostgreSQL/i.test(text));
    assert.ok(fs.existsSync(path.join(uploads, `${name}.ocr.txt`)), 'OCR result cached');
    const t1 = Date.now();
    assert.strictEqual(await eng.readResumeText(name), text);
    assert.ok(Date.now() - t1 < 1000, 'second read uses the cache');
  } finally {
    fs.rmSync(path.join(uploads, name), { force: true });
    fs.rmSync(path.join(uploads, `${name}.ocr.txt`), { force: true });
  }

  console.log('RESUME TESTS PASSED');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
