import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  normalizeVietnameseName,
  getSecurityStatus,
  registerStudent,
  loginStudent,
  loginAdmin,
  authenticateRequest,
  refreshAuthSession,
  syncUserCloudData,
  getClassActivityStats,
  adminUpdateStudent,
  adminDeleteStudent,
  SCHOOL_GRADES,
  MAX_CLASS_NUMBER,
  isValidSchoolClass,
  parseGradeFromClassName,
} from '../authStore.js';
import {
  listLectures,
  createLecture,
  deleteLecture,
  getContentStorageMode,
  buildTutorStageInstruction,
  isSimpleArithmeticQuery,
  detectRequiredGradeAndTopic,
  buildChatPromptPayload,
  handleRequest,
} from '../server.js';
import {
  createExam,
  deleteExamById,
  startExamAttempt,
  getActiveExamAttemptForStudent,
  advanceExamQuestion,
  recordExamLeave,
  submitExamAttempt,
  getExamReviewAfterClose,
  getAdminExamAttemptsReport,
} from '../examMode.js';
import {
  normalizeOcrNewlines,
  verifyExpressionLines,
  verifyOcrText,
  applyLineVerificationToGrading,
} from '../lineVerifier.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

test('normalizeVietnameseName normalizes NFC/NFD, spaces, and Title Case', () => {
  const nfc = normalizeVietnameseName('  lê   dương trường   hải  ');
  const nfd = normalizeVietnameseName(('LÊ DƯƠNG TRƯỜNG HẢI').normalize('NFD'));
  assert.equal(nfc.display, 'Lê Dương Trường Hải');
  assert.equal(nfc.lookup, 'lê dương trường hải');
  assert.equal(nfd.lookup, nfc.lookup);
  assert.equal(nfd.display, nfc.display);
});

test('getSecurityStatus returns expected boolean flags', () => {
  const s = getSecurityStatus();
  assert.equal(typeof s.supabaseConfigured, 'boolean');
  assert.equal(typeof s.usingDefaultAdminPassword, 'boolean');
  assert.equal(typeof s.isProduction, 'boolean');
});

test('student register, duplicate-name check, cross-class allowance, and login flow', async () => {
  const uniq = `Test Học Sinh ${Date.now()}`;
  const r1 = await registerStudent({ fullName: `  ${uniq.toLowerCase()} `, className: '8/1', password: 'pw123456', approved: true });
  assert.equal(r1.ok, true);
  assert.equal(r1.profile.class_name, '8/1');

  // Same name + same class -> rejected (409)
  const rDup = await registerStudent({ fullName: uniq, className: '8/1', password: 'pw123456', approved: true });
  assert.equal(rDup.ok, false);
  assert.equal(rDup.status, 409);

  // Same name + different class -> allowed
  const rOtherClass = await registerStudent({ fullName: uniq, className: '8/2', password: 'pw123456', approved: true });
  assert.equal(rOtherClass.ok, true);

  // Login with normalized name + class
  const loginOk = await loginStudent({ fullName: uniq.toUpperCase(), className: '8/1', password: 'pw123456', clientIp: '127.0.0.1' });
  assert.equal(loginOk.ok, true);

  // Admin edit duplicate check & cleanup
  const editDup = await adminUpdateStudent(rOtherClass.profile.id, { full_name: uniq, class_name: '8/1' });
  assert.equal(editDup.ok, false);
  assert.equal(editDup.status, 409);

  await adminDeleteStudent(r1.profile.id);
  await adminDeleteStudent(rOtherClass.profile.id);
});

test('createLecture, listLectures, and deleteLecture persist and read back lecture data', async () => {
  const mode = getContentStorageMode();
  assert.ok(mode === 'supabase' || mode === 'local_temp');
  const title = `Bài giảng Test ${Date.now()}`;
  const created = await createLecture({
    title,
    grade: '8',
    chapter: 'Chương I',
    content: 'Nội dung kiểm thử $x^2 + 2x + 1 = (x+1)^2$',
  });
  assert.equal(created.ok, true);
  assert.equal(created.lecture.title, title);
  assert.equal(created.lecture.grade, '8');

  const all = await listLectures();
  const found = all.find((l) => l.id === created.lecture.id);
  assert.ok(found, 'Saved lecture must be returned by listLectures()');
  assert.equal(found.content, 'Nội dung kiểm thử $x^2 + 2x + 1 = (x+1)^2$');

  await deleteLecture(created.lecture.id);
  const afterDel = await listLectures();
  assert.equal(afterDel.some((l) => l.id === created.lecture.id), false);
});

test('Câu 31 (dữ liệu thật, lỗi ở Dòng 2): phát hiện sai tại Dòng 2, kèm nhắc kiểm tra chữ viết tay và ưu tiên hơn AI', () => {
  const ocrText = [
    'Câu 31:',
    '(√2+√3)/(2−√6) + (√3−√2)/(√6+2)',
    'dòng 1 = (4√3+5√2+4√3−5√2)/((2−√6)(2+√6))',
    'dòng 2 = 8√3/(2−6)',
    'dòng 3 = 8√3/(−4)',
    'dòng 4 = −2√3',
  ].join('\n');
  const v = verifyOcrText(ocrText);
  assert.equal(v.status, 'VERIFIED_ERROR');
  assert.equal(v.firstErrorLine, 2);
  assert.equal(v.lines[0].lineNumber, 0);
  assert.equal(v.lines[0].ok, true);
  assert.equal(v.lines[1].ok, true);
  assert.equal(v.lines[2].ok, false);
  assert.match(v.summary, /Em kiểm tra lại dòng app đọc được có đúng với bài viết của em không/);

  const overridden = applyLineVerificationToGrading({
    ocr_summary: ocrText,
    first_error_step: 'Không có lỗi',
    error_reason: 'Bài làm đúng.',
  });
  assert.match(overridden.first_error_step, /Dòng 2/);
  assert.match(overridden.error_reason, /Em kiểm tra lại dòng app đọc được có đúng với bài viết của em không/);
});

test('Bài 40 (dữ liệu thật, đúng hoàn toàn): các bước rút gọn đúng 100%', () => {
  const ocrText = [
    'Bài 40:',
    '2/(√3−√5) + (3−2√3)/(√3−2)',
    '2(√3+√5)/((√3−√5)(√3+√5)) + (3−2√3)(√3+2)/((√3−2)(√3+2))',
    '(2√3+2√5)/(3−5) + (−√3)/(3−4)',
    '(2√3+2√5)/(−2) − √3/(−1)',
    '−√3−√5+√3',
    '−√5',
  ].join('\n');
  const v = verifyOcrText(ocrText);
  assert.equal(v.status, 'VERIFIED_CORRECT');
  assert.equal(v.firstErrorLine, null);
  assert.equal(v.lines.length, 6);
  assert.equal(v.lines[0].lineNumber, 0);
  assert.ok(v.lines.every((r) => r.ok === true));

  const overridden = applyLineVerificationToGrading({
    ocr_summary: ocrText,
    first_error_step: 'Dòng 3: AI nghi ngờ sai',
    error_reason: 'AI đoán sai.',
  });
  assert.match(overridden.first_error_step, /các bước biến đổi đúng/i);
});

test('Bài 39 (dữ liệu thật, đúng hoàn toàn): (5−√5)/(1−√5) + 3/(√2−√5) = −2√5−√2', () => {
  const ocrText = [
    'Bài 39:',
    '(5−√5)/(1−√5) + 3/(√2−√5)',
    '−2√5−√2',
  ].join('\n');
  const v = verifyOcrText(ocrText);
  assert.equal(v.status, 'VERIFIED_CORRECT');
  assert.equal(v.firstErrorLine, null);
  assert.ok(v.lines.every((r) => r.ok === true));
});

test('Tách nhiều bài trong cùng 1 ảnh: Bài 40 đúng và Bài 39 đúng không so chéo giữa các bài', () => {
  const ocrText = [
    'Bài 40: 2/(√3−√5) + (3−2√3)/(√3−2)',
    '−√3−√5+√3',
    '−√5',
    'Bài 39: (5−√5)/(1−√5) + 3/(√2−√5)',
    '−2√5−√2',
  ].join('\n');
  const v = verifyOcrText(ocrText);
  assert.equal(v.problems.length, 2);
  assert.equal(v.status, 'VERIFIED_CORRECT');
});

test('Giải phương trình 3(x−2)=12 -> x−2=4 -> x=6 ghi chưa kiểm chứng tự động, không báo sai', () => {
  const v = verifyExpressionLines(['3(x−2)=12', 'x−2=4', 'x=6']);
  assert.equal(v.status, 'UNVERIFIED');
  assert.equal(v.firstErrorLine, null);
  assert.match(v.summary, /chưa kiểm chứng tự động/i);
});

test('Chế độ Gia sư áp dụng thang 3 mức (không đưa đáp số ngay khi xin lời giải), giữ nguyên Chấm nhanh và câu tính ngắn', () => {
  const problem = 'Đề 3: x = ∛(3+2√2) + ∛(3−2√2), tính P = x³ − 3x − 2026. Cho em xin đáp số luôn ạ!';
  const s1 = buildTutorStageInstruction({ mode: 'tutor', message: problem, tutorHintCount: 1 });
  assert.equal(s1.stage, 1);
  assert.match(s1.rule, /TUYỆT ĐỐI KHÔNG đưa đáp số/i);

  const s2 = buildTutorStageInstruction({ mode: 'tutor', message: 'Em vẫn chưa làm được, gợi ý tiếp đi cô', tutorHintCount: 2 });
  assert.equal(s2.stage, 2);
  assert.match(s2.rule, /TUYỆT ĐỐI CHƯA đưa đáp số/i);

  const s3 = buildTutorStageInstruction({ mode: 'tutor', message: 'Cho em lời giải chi tiết ạ', tutorHintCount: 3 });
  assert.equal(s3.stage, 3);
  assert.match(s3.rule, /lời giải đầy đủ.*đáp số/i);

  const sAttempt = buildTutorStageInstruction({ mode: 'tutor', message: 'Em ra P = -2020 có đúng không ạ?', tutorHintCount: 1 });
  assert.equal(sAttempt.stage, 3);

  const qMode = buildTutorStageInstruction({ mode: 'quick', message: problem, tutorHintCount: 1 });
  assert.equal(qMode.stage, 0);

  assert.equal(isSimpleArithmeticQuery('15 + 27 bằng mấy?'), true);
  assert.equal(isSimpleArithmeticQuery(problem), false);
});

test('OCR literal \\n được đổi thành xuống dòng thật nhưng giữ nguyên lệnh LaTeX như \\neq', () => {
  const withNeq = 'Dòng 1: x \\neq 2\\nDòng 2: x + 1';
  assert.equal(normalizeOcrNewlines(withNeq), 'Dòng 1: x \\neq 2\nDòng 2: x + 1');

  const raw = 'Câu 31:\\n(√2+√3)/(2−√6) + (√3−√2)/(√6+2)\\ndòng 1 = (4√3+5√2+4√3−5√2)/((2−√6)(2+√6))\\ndòng 2 = 8√3/(2−6)';
  const v = verifyOcrText(raw);
  assert.equal(v.status, 'VERIFIED_ERROR');
  assert.equal(v.firstErrorLine, 2);
});

test('Ảnh chỉ có đề bài (chưa có bước giải): ẩn Điểm làm tốt, báo chưa trình bày bước giải và giữ gợi ý mức 1', () => {
  const out = applyLineVerificationToGrading({
    ocr_summary: 'Đề 3: x = \\sqrt[3]{3+2\\sqrt{2}} + \\sqrt[3]{3-2\\sqrt{2}}',
    good_points: ['Chữ viết rõ ràng'],
    first_error_step: 'Không có lỗi',
    error_reason: '',
    hint_level_1: 'Em thử đặt a = ∛(3+2√2), b = ∛(3−2√2) và tính tích ab xem bằng bao nhiêu?',
  });
  assert.equal(out.problem_only, true);
  assert.deepEqual(out.good_points, []);
  assert.equal(out.first_error_step, 'Em chưa trình bày bước giải nào');
  assert.match(out.hint_level_1, /ab/);
});

test('Phát hiện kiến thức lớp cao hơn (đang chọn Lớp 6, hỏi căn bậc ba / lập phương Toán 9) và giữ cách cũ cho lớp dưới', () => {
  const res9 = detectRequiredGradeAndTopic({
    text: 'Đề 3: x = ∛(3+2√2) + ∛(3−2√2), dùng hằng đẳng thức lập phương tính P = x³ − 3x − 2026',
    selectedGrade: 'Toán 6',
  });
  assert.equal(res9.requiredGrade, 9);
  assert.equal(res9.isHigher, true);
  assert.match(res9.firstSentence, /^Bài này dùng kiến thức Toán 9 \(.*\), em đang chọn Lớp 6\. Em có muốn chuyển sang Lớp 9 không\?$/);

  const payload = buildChatPromptPayload({
    message: 'x = ∛(3+2√2) + ∛(3−2√2)',
    grade: 'Toán 6',
    mode: 'tutor',
    tutorHintCount: 1,
  });
  assert.equal(payload.gradeCheck.isHigher, true);
  assert.match(payload.systemInstructionText, /Em có muốn chuyển sang Lớp 9 không\?/);
  assert.match(payload.systemInstructionText, /MỨC 1/);

  const resLower = detectRequiredGradeAndTopic({
    text: 'Tìm ƯCLN(24, 36)',
    selectedGrade: 'Toán 9',
  });
  assert.equal(resLower.requiredGrade, 6);
  assert.equal(resLower.isHigher, false);
  assert.equal(resLower.isLower, true);
});

test('Bảng nhận diện KNTT: Lớp 8 (a+b)³ không nhắc; Lớp 7 √16 không nhắc; Lớp 7 √(x²) nhắc Toán 9; Lớp 6 Đề 3 căn bậc ba nhắc Toán 9; không chắc thì không nhắc', () => {
  const g8Cube = detectRequiredGradeAndTopic({ text: 'Khai triển (a+b)³', selectedGrade: 'Toán 8' });
  assert.equal(g8Cube.requiredGrade, 8);
  assert.equal(g8Cube.isHigher, false);

  const g7NumSqrt = detectRequiredGradeAndTopic({ text: 'Tính √16 + √0,25', selectedGrade: 'Toán 7' });
  assert.equal(g7NumSqrt.requiredGrade, 7);
  assert.equal(g7NumSqrt.isHigher, false);

  const g7VarSqrt = detectRequiredGradeAndTopic({ text: 'Rút gọn √(x²)', selectedGrade: 'Toán 7' });
  assert.equal(g7VarSqrt.requiredGrade, 9);
  assert.equal(g7VarSqrt.isHigher, true);

  const g6CubeRoot = detectRequiredGradeAndTopic({ text: 'Đề 3: x = ∛(3+2√2) + ∛(3−2√2)', selectedGrade: 'Toán 6' });
  assert.equal(g6CubeRoot.requiredGrade, 9);
  assert.equal(g6CubeRoot.isHigher, true);

  const unknownTopic = detectRequiredGradeAndTopic({ text: 'Tính tổng 15 + 27', selectedGrade: 'Toán 6' });
  assert.equal(unknownTopic.isHigher, false);
});

test('Thống kê số lượng đăng nhập vào hỏi đáp AI và lượt học theo lớp (getClassActivityStats)', async () => {
  const uniq = `HS Thống Kê ${Date.now()}`;
  const reg = await registerStudent({ fullName: uniq, className: '7/3', password: 'pw123456', approved: true });
  assert.equal(reg.ok, true);
  const uid = reg.profile.id;

  const loginRes = await loginStudent({ fullName: uniq, className: '7/3', password: 'pw123456' });
  assert.equal(loginRes.ok, true);
  await syncUserCloudData(uid, { newActivity: { event_type: 'chat_question', summary: 'Hỏi bài Toán 7' } });
  await syncUserCloudData(uid, { newActivity: { event_type: 'quiz_attempt', summary: 'Làm đề ôn 7' } });

  const stats = await getClassActivityStats();
  assert.equal(stats.ok, true);
  const cls73 = stats.classes.find((c) => c.className === '7/3');
  assert.ok(cls73);
  assert.ok(cls73.loginCount >= 1);
  assert.ok(cls73.chatCount >= 1);
  assert.ok(cls73.practiceCount >= 1);
  assert.ok(cls73.totalTurns >= 2);

  await adminDeleteStudent(uid);
});

test('index.html main script parses cleanly without syntax errors', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scripts = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
  assert.ok(scripts.length > 0, 'Expected inline <script> in index.html');
  const mainJs = scripts[scripts.length - 1].replace(/^<script>|<\/script>$/g, '');
  assert.doesNotThrow(() => new Function(mainJs));
});

test('17. buildChatPromptPayload places buildScopeInstruction first and adds official terms in bilingual/en mode', () => {
  const { systemInstructionText } = buildChatPromptPayload({
    message: 'Tìm nghiệm của phương trình x^2 - 5x + 6 = 0',
    grade: 'Toán 9',
    lang: 'bilingual',
    mode: 'tutor',
  });
  assert.ok(systemInstructionText.startsWith('PHẠM VI KIẾN THỨC (bắt buộc): Học sinh đang học Toán lớp 9'));
  assert.match(systemInstructionText, /Use these official terms:/);
  assert.match(systemInstructionText, /equation/i);
});

test('18. parseGradeFromClassName & SCHOOL_GRADES / MAX_CLASS_NUMBER (1..17)', () => {
  assert.deepEqual(SCHOOL_GRADES, [6, 7, 8, 9]);
  assert.equal(MAX_CLASS_NUMBER, 17);
  assert.equal(parseGradeFromClassName('6/12'), 6);
  assert.equal(parseGradeFromClassName('7/17'), 7);
  assert.equal(parseGradeFromClassName('8/14'), 8);
  assert.equal(parseGradeFromClassName('9/16'), 9);
  assert.equal(parseGradeFromClassName('6/17'), 6);
  assert.equal(isValidSchoolClass('6/12'), true);
  assert.equal(isValidSchoolClass('7/17'), true);
  assert.equal(isValidSchoolClass('8/14'), true);
  assert.equal(isValidSchoolClass('9/16'), true);
  assert.equal(isValidSchoolClass('6/17'), true);
});

test('19. Invalid classes (6/18, 6/0, 9/0, 10/1, 9A) are rejected on registration', async () => {
  const invalidClasses = ['6/18', '6/0', '9/0', '10/1', '9A'];
  for (const cls of invalidClasses) {
    assert.equal(isValidSchoolClass(cls), false, `Expected ${cls} to be invalid`);
    const res = await registerStudent({
      fullName: 'Nguyễn Văn Kiểm Tra',
      className: cls,
      password: 'password123',
      approved: true,
    });
    assert.equal(res.ok, false, `Expected registerStudent to reject ${cls}`);
    assert.equal(res.status, 400);
  }
});

test('20. Student 8/4 login resolves grade 8 for AI (getEffectiveStudentGrade & buildChatPromptPayload)', async () => {
  const uniqueName = `Lê Minh Lớp Tám ${Date.now()}`;
  const reg = await registerStudent({
    fullName: uniqueName,
    className: '8/4',
    password: 'password123',
    approved: true,
  });
  assert.equal(reg.ok, true);
  const login = await loginStudent({
    fullName: uniqueName,
    className: '8/4',
    password: 'password123',
  });
  assert.equal(login.ok, true);
  assert.equal(parseGradeFromClassName(login.profile.class_name), 8);

  const aiGrade = parseGradeFromClassName(login.profile.class_name);
  const { systemInstructionText } = buildChatPromptPayload({
    message: 'Phân tích đa thức x^2 - 4 thành nhân tử',
    grade: `Toán ${aiGrade}`,
    mode: 'tutor',
  });
  assert.ok(systemInstructionText.startsWith('PHẠM VI KIẾN THỨC (bắt buộc): Học sinh đang học Toán lớp 8'));

  if (reg.profile?.id) await adminDeleteStudent(reg.profile.id);
});

test('21. getEffectiveStudentGrade() in index.html & legacy account login ("9A", "lớp 8")', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const fnMatch = html.match(
    /const SCHOOL_GRADES = \[6, 7, 8, 9\];[\s\S]*?function getEffectiveStudentGrade\(\) \{[\s\S]*?\n    \}/
  );
  assert.ok(fnMatch, 'Expected getEffectiveStudentGrade definition in index.html');

  const makeRunner = (profile, uiGrade) => {
    const fn = new Function(
      'getAuthProfile',
      'selectedGrade',
      `${fnMatch[0]}\nreturn { getEffectiveStudentGrade, parseGradeFromClassName };`
    );
    return fn(() => profile, uiGrade);
  };

  // "6/12" -> 6 even when UI is on grade 9
  assert.equal(makeRunner({ role: 'student', class_name: '6/12' }, 9).getEffectiveStudentGrade(), 6);
  // "8/4" -> 8 even when UI is on grade 6
  assert.equal(makeRunner({ role: 'student', class_name: '8/4' }, 6).getEffectiveStudentGrade(), 8);
  // Legacy invalid class ("9A", "lớp 8") -> falls back to UI selectedGrade
  assert.equal(makeRunner({ role: 'student', class_name: '9A' }, 7).getEffectiveStudentGrade(), 7);
  assert.equal(makeRunner({ role: 'student', class_name: 'lớp 8' }, 6).getEffectiveStudentGrade(), 6);
  assert.match(html, /Em hãy cập nhật lại lớp trong hồ sơ/);

  // Legacy account in store ("9A", "lớp 8") can still log in without error
  const cloudPath = path.join(ROOT, 'data', 'cloud_store.json');
  const hadFile = fs.existsSync(cloudPath);
  const prevRaw = hadFile ? fs.readFileSync(cloudPath, 'utf8') : null;
  try {
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import fs from 'node:fs';
        import { registerStudent, loginStudent } from './authStore.js';
        const reg = await registerStudent({ fullName: 'Học Sinh Cũ Test', className: '8/4', password: 'password123', approved: true });
        const store = JSON.parse(fs.readFileSync('./data/cloud_store.json', 'utf8'));
        const target = store.profiles.find(p => p.id === reg.profile.id);
        target.class_name = '9A';
        fs.writeFileSync('./data/cloud_store.json', JSON.stringify(store, null, 2));
        `,
      ],
      { cwd: ROOT, encoding: 'utf8' }
    );
    const loginOut = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import { loginStudent } from './authStore.js';
        const res = await loginStudent({ fullName: 'Học Sinh Cũ Test', className: '9A', password: 'password123' });
        console.log(JSON.stringify({ ok: res.ok, class_name: res.profile?.class_name }));
        `,
      ],
      { cwd: ROOT, encoding: 'utf8' }
    );
    const parsed = JSON.parse(loginOut.trim());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.class_name, '9A');
  } finally {
    if (prevRaw !== null) fs.writeFileSync(cloudPath, prevRaw);
    else if (fs.existsSync(cloudPath)) fs.unlinkSync(cloudPath);
  }
});

test('22. Exam mode: strips answers, keeps seed & time on reload, locks /api/chat & /api/grade until submit, enforces singleAttempt', async () => {
  const created = await createExam({
    title: 'Đề kiểm tra 15 phút Toán 8',
    grade: 8,
    durationMinutes: 15,
    singleAttempt: true,
    questions: [
      { id: 'q1', prompt: '2 + 3 = ?', options: ['4', '5', '6', '7'], correctIndex: 1 },
      { id: 'q2', prompt: '3 * 4 = ?', options: ['10', '11', '12', '13'], correctIndex: 2 },
      { id: 'q3', prompt: '10 - 4 = ?', options: ['5', '6', '7', '8'], correctIndex: 1 },
    ],
  });
  assert.equal(created.ok, true);
  const examId = created.exam.id;
  const sid = `hs_exam_test_${Date.now()}`;

  try {
    const t0 = Date.now();
    const start1 = await startExamAttempt({ examId, studentId: sid, studentName: 'Nguyễn An', className: '8/4', nowMs: t0 });
    assert.equal(start1.ok, true);
    assert.equal(start1.resumed, false);
    // Không lộ đáp án xuống trình duyệt
    for (const q of start1.attempt.questions) {
      assert.equal('correctIndex' in q, false);
      assert.equal('explanation' in q, false);
      for (const o of q.options) assert.equal('correct' in o, false);
    }

    // Tải lại trang sau 30 giây: giữ nguyên seed và expiresAt, không cộng thêm giờ
    const startReload = await startExamAttempt({ examId, studentId: sid, studentName: 'Nguyễn An', className: '8/4', nowMs: t0 + 30_000 });
    assert.equal(startReload.resumed, true);
    assert.equal(startReload.attempt.seed, start1.attempt.seed);
    assert.equal(startReload.attempt.expiresAt, start1.attempt.expiresAt);

    // Khóa /api/chat và /api/grade ở máy chủ khi đang làm bài
    const reg22 = await registerStudent({ fullName: `HS Khoa AI ${Date.now()}`, className: '9/1', password: 'pw123456', approved: true });
    const login22 = await loginStudent({ fullName: reg22.profile.full_name, className: '9/1', password: 'pw123456' });
    const start22 = await startExamAttempt({ examId: created.exam.id, studentId: reg22.profile.id, studentName: reg22.profile.full_name, className: '9/1' });
    assert.ok(await getActiveExamAttemptForStudent(reg22.profile.id));
    const mockRes = () => {
      const out = { status: 0, body: '' };
      return {
        writeHead(code) { out.status = code; },
        end(chunk) { out.body = String(chunk || ''); },
        out,
      };
    };
    const { Readable } = await import('node:stream');
    const makeReq = (urlPath, payload) => {
      const r = Readable.from([JSON.stringify(payload)]);
      r.method = 'POST';
      r.url = urlPath;
      r.headers = { 'content-type': 'application/json', authorization: `Bearer ${login22.token}` };
      return r;
    };

    const resChat = mockRes();
    await handleRequest(makeReq('/api/chat', { message: 'Giải giúp em bài này' }), resChat);
    assert.equal(resChat.out.status, 403);
    assert.equal(JSON.parse(resChat.out.body).error, 'EXAM_IN_PROGRESS');

    const resGrade = mockRes();
    await handleRequest(makeReq('/api/grade', { image: 'abc' }), resGrade);
    assert.equal(resGrade.out.status, 403);
    assert.equal(JSON.parse(resGrade.out.body).error, 'EXAM_IN_PROGRESS');
    await submitExamAttempt({ attemptId: start22.attempt.attemptId, studentId: reg22.profile.id, answers: {} });
    await adminDeleteStudent(reg22.profile.id);

    // Ghi nhận rời trang nhẹ nhàng, không đánh rớt
    const lv1 = await recordExamLeave({ attemptId: start1.attempt.attemptId, studentId: sid });
    assert.equal(lv1.ok, true);
    assert.equal(lv1.leaveCount, 1);

    // Nộp bài với đáp án đúng từ view đã đảo -> máy chủ chấm đúng 3/3 và mở khóa AI
    const answerMap = {};
    const expectedLabels = { q1: '5', q2: '12', q3: '6' };
    for (const q of start1.attempt.questions) {
      const matchOpt = q.options.find((o) => o.label === expectedLabels[q.qId]);
      answerMap[q.qId] = matchOpt.displayOptionIndex;
    }
    const sub = await submitExamAttempt({
      attemptId: start1.attempt.attemptId,
      studentId: sid,
      answers: answerMap,
      nowMs: t0 + 60_000,
    });
    assert.equal(sub.ok, true);
    assert.equal(sub.result.score, 3);
    assert.equal(sub.result.total, 3);
    assert.equal(await getActiveExamAttemptForStudent(sid), null);

    // Chỉ làm 1 lần -> từ chối lượt 2
    const retryStart = await startExamAttempt({ examId, studentId: sid, studentName: 'Nguyễn An', className: '8/4' });
    assert.equal(retryStart.ok, false);
    assert.equal(retryStart.status, 409);
  } finally {
    await deleteExamById(examId);
  }
});

test('23. Exam mode: admin report flags "Cần xem lại" for too-fast, >=3 leaves, and identical wrong answers', async () => {
  const created = await createExam({
    title: 'Đề kiểm tra giám sát',
    grade: 9,
    durationMinutes: 10,
    singleAttempt: false,
    maxLeaveCount: 0,
    questions: [
      { id: 'q1', prompt: '1+1=?', options: ['1', '2', '3', '4'], correctIndex: 1 },
      { id: 'q2', prompt: '2+2=?', options: ['3', '4', '5', '6'], correctIndex: 1 },
      { id: 'q3', prompt: '3+3=?', options: ['5', '6', '7', '8'], correctIndex: 1 },
    ],
  });
  const examId = created.exam.id;
  const sidA = `hs_flag_a_${Date.now()}`;
  const sidB = `hs_flag_b_${Date.now()}`;
  const t0 = Date.now();

  try {
    // Học sinh A: làm quá nhanh (5s) + rời trang 3 lần + chọn sai giống B
    const aStart = await startExamAttempt({ examId, studentId: sidA, studentName: 'Học sinh A', className: '9/1', nowMs: t0 });
    await recordExamLeave({ attemptId: aStart.attempt.attemptId, studentId: sidA });
    await recordExamLeave({ attemptId: aStart.attempt.attemptId, studentId: sidA });
    await recordExamLeave({ attemptId: aStart.attempt.attemptId, studentId: sidA });
    const aWrong = {};
    for (const q of aStart.attempt.questions) {
      aWrong[q.qId] = q.options.find((o) => o.label === (q.qId === 'q1' ? '1' : q.qId === 'q2' ? '3' : '5')).displayOptionIndex;
    }
    await submitExamAttempt({ attemptId: aStart.attempt.attemptId, studentId: sidA, answers: aWrong, nowMs: t0 + 5_000 });

    // Học sinh B: làm bình thường (60s), 0 lần rời trang, nhưng chọn chuỗi đáp án sai giống hệt A
    const bStart = await startExamAttempt({ examId, studentId: sidB, studentName: 'Học sinh B', className: '9/2', nowMs: t0 });
    const bWrong = {};
    for (const q of bStart.attempt.questions) {
      bWrong[q.qId] = q.options.find((o) => o.label === (q.qId === 'q1' ? '1' : q.qId === 'q2' ? '3' : '5')).displayOptionIndex;
    }
    await submitExamAttempt({ attemptId: bStart.attempt.attemptId, studentId: sidB, answers: bWrong, nowMs: t0 + 60_000 });

    const report = await getAdminExamAttemptsReport();
    const rowA = report.find((r) => r.studentId === sidA);
    const rowB = report.find((r) => r.studentId === sidB);
    assert.ok(rowA && rowA.needsReview);
    assert.ok(rowA.reviewReasons.some((s) => /quá nhanh/i.test(s)));
    assert.ok(rowA.reviewReasons.some((s) => /Rời trang 3/i.test(s)));
    assert.ok(rowA.reviewReasons.some((s) => /giống hệt/i.test(s)));
    assert.ok(rowB && rowB.needsReview);
    assert.ok(rowB.reviewReasons.some((s) => /giống hệt/i.test(s)));
  } finally {
    await deleteExamById(examId);
  }
});

test('24. Grade isolation: student 8/4 only receives Grade 8 & gets 403 on Grade 9; guest and admin can access all grades 6-9', async () => {
  const { Readable } = await import('node:stream');
  const callApi = async (method, urlPath, token = '', body = null) => {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.method = method;
    req.url = urlPath;
    req.headers = { 'content-type': 'application/json' };
    if (token) req.headers.authorization = `Bearer ${token}`;
    const out = { status: 0, body: '' };
    const res = {
      writeHead(code) { out.status = code; },
      end(chunk) { out.body = String(chunk || ''); },
    };
    await handleRequest(req, res);
    return { status: out.status, data: JSON.parse(out.body || '{}') };
  };

  const lec8 = await createLecture({ title: 'Bài giảng Lớp 8 test', grade: '8', content: 'Nội dung lớp 8' });
  const lec9 = await createLecture({ title: 'Bài giảng Lớp 9 test', grade: '9', content: 'Nội dung lớp 9' });
  const ex8 = await createExam({ title: 'Đề Lớp 8 test', grade: 8, durationMinutes: 10, questions: [{ prompt: '1+1=?', options: ['1', '2'], correctIndex: 1 }] });
  const ex9 = await createExam({ title: 'Đề Lớp 9 test', grade: 9, durationMinutes: 10, questions: [{ prompt: '2+2=?', options: ['3', '4'], correctIndex: 1 }] });

  const reg = await registerStudent({
    fullName: `Học Sinh Tám Bốn ${Date.now()}`,
    className: '8/4',
    password: 'password123',
    approved: true,
  });
  assert.equal(reg.ok, true);
  const stuLogin = await loginStudent({ fullName: reg.profile.full_name, className: '8/4', password: 'password123' });
  assert.equal(stuLogin.ok, true);
  const stuToken = stuLogin.token;

  const prevAdminPw = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_PASSWORD = 'test_admin_pw_123';
  const admLogin = await loginAdmin({ email: 'admin', password: 'test_admin_pw_123' });
  assert.equal(admLogin.ok, true);
  const admToken = admLogin.token;

  try {
    // 1) Học sinh 8/4 chỉ nhận bài giảng & đề lớp 8
    const stuLecs = await callApi('GET', '/api/lectures', stuToken);
    assert.equal(stuLecs.status, 200);
    assert.ok(stuLecs.data.lectures.some((l) => l.id === lec8.lecture.id));
    assert.equal(stuLecs.data.lectures.some((l) => l.id === lec9.lecture.id), false);

    const stuExams = await callApi('GET', '/api/exams', stuToken);
    assert.equal(stuExams.status, 200);
    assert.ok(stuExams.data.exams.some((e) => e.id === ex8.exam.id));
    assert.equal(stuExams.data.exams.some((e) => e.id === ex9.exam.id), false);

    // 2) Học sinh 8/4 gọi API lấy bài/đề lớp 9 -> bị từ chối 403
    const stuGet9 = await callApi('GET', '/api/exams?grade=9', stuToken);
    assert.equal(stuGet9.status, 403);
    assert.match(stuGet9.data.message, /không thuộc khối lớp của em/i);

    const stuStart9 = await callApi('POST', '/api/exams/start', stuToken, { exam_id: ex9.exam.id });
    assert.equal(stuStart9.status, 403);
    assert.match(stuStart9.data.message, /không thuộc khối lớp của em/i);

    // 3) Khách chưa đăng nhập vẫn xem được bài giảng lớp 6–9, nhưng /api/exams yêu cầu đăng nhập (401)
    const guestLec8 = await callApi('GET', '/api/lectures?grade=8');
    const guestLec9 = await callApi('GET', '/api/lectures?grade=9');
    assert.equal(guestLec8.status, 200);
    assert.equal(guestLec9.status, 200);
    const guestEx = await callApi('GET', '/api/exams?grade=8');
    assert.equal(guestEx.status, 401);

    // 4) Tài khoản quản trị xem được mọi khối
    const admAll = await callApi('GET', '/api/exams', admToken);
    assert.equal(admAll.status, 200);
    assert.ok(admAll.data.exams.some((e) => e.id === ex8.exam.id));
    assert.ok(admAll.data.exams.some((e) => e.id === ex9.exam.id));
  } finally {
    await deleteLecture(lec8.lecture.id);
    await deleteLecture(lec9.lecture.id);
    await deleteExamById(ex8.exam.id);
    await deleteExamById(ex9.exam.id);
    if (reg.profile?.id) await adminDeleteStudent(reg.profile.id);
    if (prevAdminPw === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevAdminPw;
  }
});

test('25. Exam mode: overdue attempt auto-submits on next check and immediately unlocks AI (/api/chat)', async () => {
  const created = await createExam({
    title: 'Đề hết giờ tự nộp',
    grade: 7,
    durationMinutes: 1,
    singleAttempt: false,
    questions: [{ id: 'q1', prompt: '5+5=?', options: ['9', '10'], correctIndex: 1 }],
  });
  const examId = created.exam.id;
  const sid = `hs_timeout_${Date.now()}`;
  const pastStart = Date.now() - 120_000; // Bắt đầu cách đây 2 phút (đã quá hạn 1 phút)

  try {
    const started = await startExamAttempt({
      examId,
      studentId: sid,
      studentName: 'Học sinh Quá Giờ',
      className: '7/1',
      nowMs: pastStart,
    });
    assert.equal(started.ok, true);

    // Yêu cầu tiếp theo kiểm tra trạng thái -> tự động nộp & mở khóa AI (trả về null)
    const activeAfterTimeout = await getActiveExamAttemptForStudent(sid);
    assert.equal(activeAfterTimeout, null);

    // Đã tự nộp -> báo cáo admin ghi nhận autoSubmitted = true
    const report = await getAdminExamAttemptsReport();
    const row = report.find((r) => r.studentId === sid);
    assert.ok(row);
    assert.equal(row.autoSubmitted, true);

    // AI không còn trả 403 EXAM_IN_PROGRESS
    const { Readable } = await import('node:stream');
    const req = Readable.from([JSON.stringify({ student_id: sid, message: 'Hỏi bài sau khi hết giờ' })]);
    req.method = 'POST';
    req.url = '/api/chat';
    req.headers = { 'content-type': 'application/json' };
    let status = 0;
    await handleRequest(req, { writeHead(c) { status = c; }, end() {} });
    assert.notEqual(status, 403);
  } finally {
    await deleteExamById(examId);
  }
});

test('26. Batch export: PDF & Word page count equals selected student count and filenames match template', async () => {
  const {
    formatScopeFileToken,
    formatDateDDMMYYYY,
    buildBatchPdfDocument,
    buildBatchWordDocument,
  } = await import('../src/exportReports.js');
  const { Packer } = await import('docx');

  const dateStr = formatDateDDMMYYYY(new Date(2026, 11, 2)); // 02-12-2026
  assert.equal(dateStr, '02-12-2026');
  assert.equal(formatScopeFileToken('8', '8/4'), '8-4');
  assert.equal(formatScopeFileToken('8', ''), 'Khoi-8');

  const students = [
    { profile: { full_name: 'Nguyễn An', class_name: '8/1' }, qCount: 2, imgCount: 1, qzCount: 3, avgScore: 8.5, examScores: [{ title: 'Đề 1', score: 8, total: 10 }], autoComment: 'Tốt' },
    { profile: { full_name: 'Trần Bình', class_name: '8/4' }, qCount: 1, imgCount: 0, qzCount: 2, avgScore: 7.0, examScores: [{ title: 'Đề 1', score: 7, total: 10 }], autoComment: 'Khá' },
    { profile: { full_name: 'Lê Chi', class_name: '8/4' }, qCount: 4, imgCount: 2, qzCount: 5, avgScore: 9.0, examScores: [{ title: 'Đề 1', score: 9, total: 10 }], autoComment: 'Giỏi' },
  ];

  // 1) PDF: 3 học sinh -> đúng 3 trang A4, tên file Phieu_ket_qua_8-4_02-12-2026.pdf
  const tinyPng1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const fakeCanvas = { width: 100, height: 140, toDataURL: () => tinyPng1x1 };
  const { pdf, filename: pdfName } = await buildBatchPdfDocument(students, '8-4', dateStr, async () => fakeCanvas);
  assert.equal(pdfName, 'Phieu_ket_qua_8-4_02-12-2026.pdf');
  assert.equal(pdf.getNumberOfPages(), students.length);

  // 2) Word (.docx): 3 học sinh -> 2 dấu ngắt trang (3 trang), tên file Phieu_ket_qua_Khoi-8_02-12-2026.docx
  const { doc, filename: docxName } = buildBatchWordDocument(students, 'Khoi-8', dateStr);
  assert.equal(docxName, 'Phieu_ket_qua_Khoi-8_02-12-2026.docx');
  const buf = await Packer.toBuffer(doc);
  assert.ok(buf.length > 0);
  // Đọc trực tiếp word/document.xml từ buffer .docx (PKZIP) bằng zlib có sẵn của Node
  const zlib = await import('node:zlib');
  let docXml = '';
  let off = 0;
  while (off + 30 < buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const compMethod = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const fname = buf.toString('utf8', off + 30, off + 30 + nameLen);
    const dataStart = off + 30 + nameLen + extraLen;
    if (fname === 'word/document.xml') {
      const slice = buf.subarray(dataStart, dataStart + compSize);
      docXml = (compMethod === 8 ? zlib.inflateRawSync(slice) : slice).toString('utf8');
      break;
    }
    off = dataStart + compSize;
  }
  const pageBreaks = (docXml.match(/<w:pageBreakBefore\/>/g) || []).length;
  assert.equal(pageBreaks, students.length - 1);
});

test('27. Admin class filter: exact "9/8" excludes "9/18", grade change resets class to "", filenames use "9-8"', async () => {
  const { formatScopeFileToken, formatDateDDMMYYYY } = await import('../src/exportReports.js');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  // Kiểm tra hàm initTwoStepClassSelect không reset khi đã khởi tạo (giữ lựa chọn khi bấm Làm mới)
  assert.match(html, /const alreadyInit = gSel\.options\.length > 0/);

  // Trích logic lọc từ getFilteredAdminStudentsSorted trong index.html
  const fnMatch = html.match(/function getFilteredAdminStudentsSorted\(\) \{[\s\S]*?\n    \}/);
  assert.ok(fnMatch, 'Expected getFilteredAdminStudentsSorted in index.html');
  const parseMatch = html.match(/const SCHOOL_GRADES = \[6, 7, 8, 9\];[\s\S]*?function parseGradeFromClassName\(className\) \{[\s\S]*?\n    \}/);
  assert.ok(parseMatch, 'Expected parseGradeFromClassName in index.html');

  const runFilter = (students, gVal, cVal) => {
    const fakeDoc = {
      getElementById: (id) => {
        if (id === 'admin-filter-grade') return { value: gVal };
        if (id === 'admin-filter-class') return { value: cVal };
        return null;
      },
    };
    const fn = new Function('document', 'cachedCloudStudents', `${parseMatch[0]}\n${fnMatch[0]}\nreturn getFilteredAdminStudentsSorted();`);
    return fn(fakeDoc, students);
  };

  const sample = [
    { id: '1', full_name: 'Nguyễn An', class_name: '9/8' },
    { id: '2', full_name: 'Trần Bình', class_name: '9/18' },
    { id: '3', full_name: 'Lê Chi', class_name: '9/1' },
    { id: '4', full_name: 'Phạm Dũng', class_name: '8/8' },
  ];

  // Lọc chính xác "9/8" không lẫn "9/18"
  const res98 = runFilter(sample, '9', '9/8');
  assert.deepEqual(res98.list.map((s) => s.id), ['1']);

  // Khi đổi khối -> ô lớp về "" ("Tất cả lớp") và lọc cả khối 9 (không lẫn khối 8)
  const resGrade9 = runFilter(sample, '9', '');
  assert.deepEqual(resGrade9.list.map((s) => s.id), ['3', '1', '2']);

  // Tên file đúng lớp đã chọn
  const dateStr = formatDateDDMMYYYY(new Date(2026, 11, 2));
  const tok98 = formatScopeFileToken('9', '9/8');
  assert.equal(`Phieu_ket_qua_${tok98}_${dateStr}.pdf`, 'Phieu_ket_qua_9-8_02-12-2026.pdf');
  assert.equal(`Phieu_ket_qua_${tok98}_${dateStr}.docx`, 'Phieu_ket_qua_9-8_02-12-2026.docx');
  assert.equal(`Tong_hop_${tok98}_${dateStr}.xlsx`, 'Tong_hop_9-8_02-12-2026.xlsx');
});

test('28. Presentation mode: strips pedagogical notes, enforces >=32px/48px clamp, A+/A- persistence, F5/Arrow/Esc controls', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="presentation-overlay"/);
  assert.match(html, /id="theory-present-btn"[^>]*>📽️ Trình chiếu \(F5\)/);
  assert.match(html, /font-size:\s*clamp\(48px,/);
  assert.match(html, /font-size:\s*clamp\(32px,/);
  assert.match(html, /#presentation-overlay \.pres-body \.katex/);
  assert.match(html, /id="pres-font-dec"[^>]*>A−/);
  assert.match(html, /id="pres-font-inc"[^>]*>A\+/);
  assert.match(html, /trogiang_pres_font_scale_v1/);
  assert.match(html, /id="pres-activity-timer"/);
  assert.match(html, /id="pres-slide-counter"/);
  assert.match(html, /e\.key === 'F5'/);
  assert.match(html, /e\.key === 'ArrowRight' \|\| e\.key === ' '/);
  assert.match(html, /e\.key === 'ArrowLeft'/);
  assert.match(html, /e\.key === 'Escape'/);

  // Trích và chạy stripPedagogicalNotes
  const fnMatch = html.match(/function stripPedagogicalNotes\(raw\) \{[\s\S]*?\n    \}/);
  assert.ok(fnMatch, 'Expected stripPedagogicalNotes in index.html');
  const stripFn = new Function(`${fnMatch[0]}\nreturn stripPedagogicalNotes;`)();
  const inputHtml = '<h2>Định lí</h2><div class="teacher-note">Gợi ý riêng cho GV</div><p>Nội dung chính: $a^2+b^2=c^2$</p>\nGhi chú sư phạm: Nhắc HS vẽ hình cẩn thận';
  const cleaned = stripFn(inputHtml);
  assert.equal(cleaned.includes('Gợi ý riêng cho GV'), false);
  assert.equal(cleaned.includes('Ghi chú sư phạm'), false);
  assert.equal(cleaned.includes('Nội dung chính'), true);
});

test('29. Presentation mode for uploaded HTML lecture (Bài 14): hides sidebar/header/CSV/GV notes, scales >=32px/48px, bridges Slide tiếp theo & keys', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="pres-iframe-stage"/);
  assert.match(html, /id="pres-html-iframe"/);

  const fnMatch = html.match(/function buildHtmlLecturePresentationSrcdoc\(rawHtml, initialScale = 1\) \{[\s\S]*?return out;\r?\n    \}/);
  assert.ok(fnMatch, 'Expected buildHtmlLecturePresentationSrcdoc in index.html');
  const buildFn = new Function(`${fnMatch[0]}\nreturn buildHtmlLecturePresentationSrcdoc;`)();

  const bai14Sample = `<!DOCTYPE html><html><head><title>Bài 14. Cung và dây của một đường tròn</title></head><body>
    <header class="topbar"><button>Chế độ</button><button>Xuất CSV</button></header>
    <aside class="sidebar">HĐ 1 ... Slide 1 ... Slide 25</aside>
    <main class="slide-stage">
      <div class="slide active">
        <h1>Bài 14. Cung và dây của một đường tròn</h1>
        <p>Định lí: Trong một đường tròn, hai cung bị chắn bởi hai dây song song thì bằng nhau.</p>
        <div class="teacher-note">Ghi chú sư phạm: GV cho HS đo trên hình</div>
      </div>
      <button id="next-btn">Slide tiếp theo</button>
    </main>
  </body></html>`;

  const srcdoc = buildFn(bai14Sample, 1.2);
  assert.match(srcdoc, /id="pres-injected-style"/);
  assert.match(srcdoc, /id="pres-injected-bridge"/);
  assert.match(srcdoc, /--pres-scale:\s*1\.2/);
  assert.match(srcdoc, /style\.transform\s*=\s*'scale\('/);
  assert.match(srcdoc, /font-size:\s*42px\s*!important/);
  assert.match(srcdoc, /font-size:\s*28px\s*!important/);
  assert.match(srcdoc, /\.teacher-note/);
  assert.match(srcdoc, /chạy giờ/);
  assert.match(srcdoc, /slide tiếp theo/);
  assert.match(srcdoc, /pres-exit/);
  assert.match(srcdoc, /pres-next/);
  assert.match(srcdoc, /pres-prev/);

  // Kiểm tra trên 1920x1080 và 1366x768: cỡ chữ hiển thị tương đương >= 40px (nội dung) và >= 60px (tiêu đề)
  const fitMatch = html.match(/function computeProjectorFitScale\(vw, vh, sw, sh, userScale = 1\) \{[\s\S]*?\n    \}/);
  assert.ok(fitMatch, 'Expected computeProjectorFitScale in index.html');
  const fitFn = new Function(`${fitMatch[0]}\nreturn computeProjectorFitScale;`)();
  const ratio1080 = fitFn(1920, 1080, 820, 460, 1);
  const ratio768 = fitFn(1366, 768, 820, 460, 1);
  assert.ok(28 * ratio1080 >= 40, `1920x1080 body=${28 * ratio1080}`);
  assert.ok(42 * ratio1080 >= 60, `1920x1080 title=${42 * ratio1080}`);
  assert.ok(28 * ratio768 >= 40, `1366x768 body=${28 * ratio768}`);
  assert.ok(42 * ratio768 >= 60, `1366x768 title=${42 * ratio768}`);
});

test('30. Anti-cheat upgrade: parameterized questions, watermark, closesAt answer lock, one-by-one noBacktrack', async () => {
  const { materializeQuestion } = await import('../examMode.js');
  const now = Date.now();
  const closesAt = now + 3600_000; // Đóng đề sau 1 giờ

  const created = await createExam({
    title: 'Đề tham số & từng câu',
    grade: 9,
    durationMinutes: 15,
    singleAttempt: true,
    oneByOne: true,
    perQuestionSeconds: 60,
    noBacktrack: true,
    closesAt,
    questions: [
      { id: 'q1', type: 'param_quadratic', promptTemplate: 'Giải phương trình x^2 - {s}x + {p} = 0', minRoot: -6, maxRoot: 6 },
      { id: 'q2', type: 'param_quadratic', promptTemplate: 'Tìm nghiệm của x^2 - {s}x + {p} = 0', minRoot: 1, maxRoot: 9 },
    ],
  });
  assert.equal(created.ok, true);
  const examId = created.exam.id;
  const sid1 = `hs_p1_${now}`;
  const sid2 = `hs_p2_${now}`;

  try {
    // 1) Hai học sinh có bộ số khác nhau và oneByOne chỉ trả 1 câu mỗi lần
    const s1 = await startExamAttempt({ examId, studentId: sid1, studentName: 'Nguyễn Minh', className: '9/1', nowMs: now });
    const s2 = await startExamAttempt({ examId, studentId: sid2, studentName: 'Trần Hoa', className: '9/2', nowMs: now });
    assert.equal(s1.attempt.questions.length, 1);
    assert.equal(s2.attempt.questions.length, 1);
    assert.notEqual(s1.attempt.seed, s2.attempt.seed);

    // Kiểm tra 2 bộ số khác nhau theo seed
    const m1 = materializeQuestion({ type: 'param_quadratic', promptTemplate: 'Giải phương trình x^2 - {s}x + {p} = 0', minRoot: -6, maxRoot: 6 }, s1.attempt.seed, 0);
    const m2 = materializeQuestion({ type: 'param_quadratic', promptTemplate: 'Giải phương trình x^2 - {s}x + {p} = 0', minRoot: -6, maxRoot: 6 }, s2.attempt.seed, 0);
    assert.notEqual(m1.prompt, m2.prompt);

    // 2) Không quay lại câu trước khi bật noBacktrack
    const q1 = s1.attempt.questions[0];
    const advNext = await advanceExamQuestion({
      attemptId: s1.attempt.attemptId,
      studentId: sid1,
      questionId: q1.qId,
      chosenOptionIndex: 0,
      direction: 'next',
      nowMs: now + 5000,
    });
    assert.equal(advNext.ok, true);
    assert.equal(advNext.attempt.currentQuestionIndex, 1);

    const advPrev = await advanceExamQuestion({
      attemptId: s1.attempt.attemptId,
      studentId: sid1,
      direction: 'prev',
      nowMs: now + 6000,
    });
    assert.equal(advPrev.ok, false);
    assert.equal(advPrev.status, 403);

    // 3) Nộp bài trước closesAt -> đáp án/lời giải KHÔNG trả về
    const sub1 = await submitExamAttempt({
      attemptId: s1.attempt.attemptId,
      studentId: sid1,
      answers: {},
      nowMs: now + 10_000,
    });
    assert.equal(sub1.ok, true);
    assert.equal(sub1.result.reviewLocked, true);
    assert.equal(sub1.result.review, null);

    const revBefore = await getExamReviewAfterClose({ attemptId: s1.attempt.attemptId, studentId: sid1, nowMs: now + 20_000 });
    assert.equal(revBefore.ok, false);
    assert.equal(revBefore.status, 403);

    // Sau giờ đóng đề -> mở đáp án
    const revAfter = await getExamReviewAfterClose({ attemptId: s1.attempt.attemptId, studentId: sid1, nowMs: closesAt + 1000 });
    assert.equal(revAfter.ok, true);
    assert.equal(revAfter.review.length, 2);

    // 4) Hình mờ chứa họ tên học sinh, lớp, giờ:phút; vùng đề chặn bôi đen/sao chép
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const wmMatch = html.match(/function buildExamWatermarkText\(profile, now = new Date\(\)\) \{[\s\S]*?\n    \}/);
    assert.ok(wmMatch);
    const wmFn = new Function(`${wmMatch[0]}\nreturn buildExamWatermarkText;`)();
    const wmText = wmFn({ full_name: 'Nguyễn Minh', class_name: '9/1' }, new Date(2026, 11, 3, 19, 50));
    assert.equal(wmText, 'Nguyễn Minh – 9/1 – 19:50');
    assert.match(html, /id="exam-watermark-layer"/);
    assert.match(html, /fill-opacity="0\.10"/);
    assert.match(html, /oncopy="return false;"/);
    assert.equal(/chống chụp/i.test(html), false);
  } finally {
    await deleteExamById(examId);
  }
});

test('31. Exam import (Word .docx, Excel .xlsx, text): 4 question types, * answer, 2,5 == 2.5 grading, missing answer error', async () => {
  const { Document, Packer, Paragraph } = await import('docx');
  const {
    SAMPLE_EXAM_TEXT,
    extractTextFromDocxBuffer,
    parseExamText,
    parseExamExcelArrayBuffer,
    buildSampleExcelArrayBuffer,
  } = await import('../examParser.js');

  // 1) Tạo file Word (.docx) thật từ mẫu 4 dạng câu -> trích xuất -> phân tích
  const doc = new Document({
    sections: [{
      children: SAMPLE_EXAM_TEXT.split('\n').map((line) => new Paragraph(line)),
    }],
  });
  const docxBuf = await Packer.toBuffer(doc);
  const extracted = extractTextFromDocxBuffer(docxBuf);
  const parsed = parseExamText(extracted);

  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.questions.length, 4);
  assert.equal(parsed.questions[0].type, 'static');
  assert.equal(parsed.questions[0].correctIndex, 2); // *C. là đáp án đúng
  assert.equal(parsed.questions[1].type, 'true_false');
  assert.deepEqual(parsed.questions[1].correctBooleans, [true, false, true, false]);
  assert.equal(parsed.questions[2].type, 'short_answer');
  assert.equal(parsed.questions[2].correctAnswer, '2,5');
  assert.equal(parsed.questions[3].type, 'param_quadratic');
  assert.equal(parsed.questions[3].minRoot, -5);
  assert.equal(parsed.questions[3].maxRoot, 5);

  // 2) File Excel mẫu cũng ra đủ 4 câu, 0 lỗi
  const excelParsed = parseExamExcelArrayBuffer(buildSampleExcelArrayBuffer());
  assert.equal(excelParsed.errors.length, 0);
  assert.equal(excelParsed.questions.length, 4);

  // 3) Báo lỗi đúng câu khi thiếu đáp án
  const brokenText = `Câu 1. Phương trình $x=1$ có nghiệm là:\nA. 1\nB. 2\nC. 3\nD. 4\n\nCâu 2 (Trả lời ngắn). Tính $1+1$`;
  const broken = parseExamText(brokenText);
  assert.equal(broken.questions.length, 2);
  assert.ok(broken.errors.some((e) => e.questionNumber === 1 && /Thiếu đáp án đúng/i.test(e.message)));
  assert.ok(broken.errors.some((e) => e.questionNumber === 2 && /Thiếu đáp án/i.test(e.message)));

  // 4) Chấm "2,5" và "2.5" đều đúng cho câu trả lời ngắn + Đúng/Sai
  const created = await createExam({
    title: 'Đề 4 dạng câu',
    grade: 9,
    durationMinutes: 20,
    questions: parsed.questions,
  });
  assert.equal(created.ok, true);
  const examId = created.exam.id;
  const now = Date.now();
  try {
    const sA = await startExamAttempt({ examId, studentId: `hs_dot_${now}`, studentName: 'HS A', className: '9/1', nowMs: now });
    const sB = await startExamAttempt({ examId, studentId: `hs_comma_${now}`, studentName: 'HS B', className: '9/1', nowMs: now });
    // Đáp án không rò rỉ xuống trình duyệt
    assert.equal('correctAnswer' in (sA.attempt.questions.find((q) => q.qId === 'q_3') || {}), false);
    assert.equal('correctBooleans' in (sA.attempt.questions.find((q) => q.qId === 'q_2') || {}), false);

    const subDot = await submitExamAttempt({
      attemptId: sA.attempt.attemptId,
      studentId: `hs_dot_${now}`,
      answers: { q_2: ['Đ', 'S', 'Đ', 'S'], q_3: '2.5' },
      nowMs: now + 30_000,
    });
    const subComma = await submitExamAttempt({
      attemptId: sB.attempt.attemptId,
      studentId: `hs_comma_${now}`,
      answers: { q_2: ['Đ', 'S', 'Đ', 'S'], q_3: '2,5' },
      nowMs: now + 30_000,
    });
    assert.equal(subDot.result.review.find((r) => r.qId === 'q_3').isCorrect, true);
    assert.equal(subDot.result.review.find((r) => r.qId === 'q_2').isCorrect, true);
    assert.equal(subComma.result.review.find((r) => r.qId === 'q_3').isCorrect, true);
  } finally {
    await deleteExamById(examId);
  }
});

test('32. Docx embedded images (6 questions) + student view image + SVG sanitization', async () => {
  const { Document, Packer, Paragraph, ImageRun } = await import('docx');
  const { parseExamDocxBuffer, parseExamText, sanitizeSvg } = await import('../examParser.js');

  // 1x1 PNG buffers với byte khác nhau ở cuối để phân biệt từng câu
  const basePng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  const children = [];
  const expectedB64 = [];
  for (let i = 1; i <= 6; i++) {
    const imgBuf = Buffer.concat([basePng, Buffer.from(`q${i}`)]);
    expectedB64.push(`data:image/png;base64,${imgBuf.toString('base64')}`);
    children.push(new Paragraph(`Câu ${i}. Quan sát hình vẽ câu ${i}:`));
    children.push(new Paragraph({
      children: [new ImageRun({ data: imgBuf, transformation: { width: 100, height: 100 }, type: 'png' })],
    }));
    children.push(new Paragraph('*A. Đáp án A'));
    children.push(new Paragraph('B. Đáp án B'));
    children.push(new Paragraph('C. Đáp án C'));
    children.push(new Paragraph('D. Đáp án D'));
  }

  const doc = new Document({ sections: [{ children }] });
  const docxBuf = await Packer.toBuffer(doc);
  const parsed = parseExamDocxBuffer(docxBuf);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.questions.length, 6);
  for (let i = 0; i < 6; i++) {
    assert.equal(parsed.questions[i].image, expectedB64[i], `Câu ${i + 1} phải gắn đúng hình thứ ${i + 1}`);
  }

  // Học sinh mở đề -> thấy trường image trên từng câu hỏi
  const created = await createExam({
    title: 'Đề có 6 hình vẽ',
    grade: 9,
    durationMinutes: 20,
    questions: parsed.questions,
  });
  assert.equal(created.ok, true);
  const examId = created.exam.id;
  try {
    const started = await startExamAttempt({
      examId,
      studentId: `hs_img_${Date.now()}`,
      studentName: 'Lê Minh',
      className: '9/2',
    });
    assert.equal(started.ok, true);
    assert.equal(started.attempt.questions.length, 6);
    assert.ok(started.attempt.questions.every((q) => typeof q.image === 'string' && q.image.startsWith('data:image/png;base64,')));
  } finally {
    await deleteExamById(examId);
  }

  // Làm sạch SVG: bỏ <script>, on*, liên kết ngoài
  const dirtySvgText = `Câu 1. Hình sau là gì?\nHình: <svg width="100" height="100" onload="alert(1)"><script>alert(2)</script><a href="https://evil.com"><circle cx="50" cy="50" r="20" onclick="steal()" /></a></svg>\n*A. Hình tròn\nB. Hình vuông\nC. Tam giác\nD. Hình thoi`;
  const svgParsed = parseExamText(dirtySvgText);
  assert.equal(svgParsed.errors.length, 0);
  assert.ok(svgParsed.questions[0].image.startsWith('<svg'));
  assert.equal(/<script/i.test(svgParsed.questions[0].image), false);
  assert.equal(/\bonload\s*=/i.test(svgParsed.questions[0].image), false);
  assert.equal(/\bonclick\s*=/i.test(svgParsed.questions[0].image), false);
  assert.equal(/https:\/\/evil\.com/i.test(svgParsed.questions[0].image), false);
  assert.equal(/<script/i.test(sanitizeSvg('<svg><script>x()</script><rect width="10" height="10"/></svg>')), false);
});

test('33. Exam class score report: filters exact 9/3, 10-point scale, per-question rate, not-attempted, editable teacher comment, 403 for student, PDF page count = 1 + N', async () => {
  const { buildExamClassReport, saveExamTeacherComment } = await import('../examMode.js');
  const { jsPDF } = await import('jspdf');
  const { buildExamScoreWordDocument, buildExamReportFilename } = await import('../src/exportReports.js');

  const now = Date.now();
  const created = await createExam({
    title: 'Kiểm tra 15 phút Chương I',
    grade: 9,
    durationMinutes: 15,
    questions: [
      { id: 'q_1', type: 'short_answer', prompt: 'Tính 2 + 3', correctAnswer: '5' },
      { id: 'q_2', type: 'short_answer', prompt: 'Tính 10 / 4', correctAnswer: '2,5' },
      { id: 'q_3', type: 'short_answer', prompt: 'Tính 3 * 3', correctAnswer: '9' },
      { id: 'q_4', type: 'short_answer', prompt: 'Tính 7 - 2', correctAnswer: '5' },
    ],
  });
  assert.equal(created.ok, true);
  const examId = created.exam.id;

  const students = [
    { id: `st_an_${now}`, full_name: 'Nguyễn Văn An', class_name: '9/3' },
    { id: `st_binh_${now}`, full_name: 'Trần Bình', class_name: '9/3' },
    { id: `st_chi_${now}`, full_name: 'Lê Thị Chi', class_name: '9/3' },
    { id: `st_other_${now}`, full_name: 'Phạm Khác Lớp', class_name: '9/13' },
  ];

  try {
    // An làm đúng 3/4 câu (= 7.5 điểm thang 10); Bình làm đúng 2/4 câu (= 5.0); Chi chưa làm
    const attAn = await startExamAttempt({ examId, studentId: students[0].id, studentName: students[0].full_name, className: '9/3', nowMs: now });
    await submitExamAttempt({
      attemptId: attAn.attempt.attemptId,
      studentId: students[0].id,
      answers: { q_1: '5', q_2: '2.5', q_3: '9', q_4: '0' },
      nowMs: now + 60_000,
    });

    const attBinh = await startExamAttempt({ examId, studentId: students[1].id, studentName: students[1].full_name, className: '9/3', nowMs: now });
    await submitExamAttempt({
      attemptId: attBinh.attempt.attemptId,
      studentId: students[1].id,
      answers: { q_1: '5', q_2: '99', q_3: '9', q_4: '0' },
      nowMs: now + 60_000,
    });

    // Lưu nhận xét giáo viên cho An
    const saveCmt = await saveExamTeacherComment({
      examId,
      studentId: students[0].id,
      comment: 'Em An làm tốt câu 1, 2, 3; cần chú ý phép trừ ở câu 4.',
    });
    assert.equal(saveCmt.ok, true);

    const report = await buildExamClassReport({ examId, className: '9/3', students, nowMs: now + 120_000 });
    assert.equal(report.ok, true);

    // 1) Lọc đúng lớp 9/3 (không lẫn 9/13), sắp xếp theo tên tiếng Việt
    assert.equal(report.studentReports.length, 3);
    assert.equal(report.studentReports.some((s) => s.className === '9/13'), false);
    assert.deepEqual(report.studentReports.map((s) => s.fullName), ['Nguyễn Văn An', 'Trần Bình', 'Lê Thị Chi']);

    // 2) Thang điểm 10, tổng hợp lớp, em chưa làm
    assert.equal(report.summary.totalStudents, 3);
    assert.equal(report.summary.attemptedCount, 2);
    assert.equal(report.summary.notAttemptedCount, 1);
    assert.deepEqual(report.summary.notAttemptedNames, ['Lê Thị Chi']);
    assert.equal(report.summary.avgScore10, 6.3); // (7.5 + 5) / 2 = 6.25 -> 6.3
    assert.equal(report.summary.maxScore10, 7.5);
    assert.equal(report.summary.minScore10, 5);
    assert.equal(report.summary.levels.kha, 1);
    assert.equal(report.summary.levels.tb, 1);

    const repChi = report.studentReports.find((s) => s.studentId === students[2].id);
    const repAn = report.studentReports.find((s) => s.studentId === students[0].id);
    assert.equal(repChi.attempted, false);
    assert.equal(repAn.score10, 7.5);
    assert.equal(repAn.teacherComment, 'Em An làm tốt câu 1, 2, 3; cần chú ý phép trừ ở câu 4.');

    // 3) Tỉ lệ đúng từng câu: q1=100%, q2=50%, q3=100%, q4=0%
    assert.equal(report.questionStats[0].correctRate, 100);
    assert.equal(report.questionStats[1].correctRate, 50);
    assert.equal(report.questionStats[3].correctRate, 0);
    assert.equal(report.questionStats[3].isTopWrong, true);

    // 4) Tạo Word & PDF giả lập -> số trang = 1 + số học sinh; tên file đúng mẫu
    const wordOut = buildExamScoreWordDocument(report);
    assert.match(wordOut.filename, /^Phieu_diem_.*_9-3_\d{2}-\d{2}-\d{4}\.docx$/);
    assert.match(buildExamReportFilename(report.exam.title, '9/3', 9, 'pdf'), /^Phieu_diem_.*_9-3_\d{2}-\d{2}-\d{4}\.pdf$/);

    const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
    const totalPages = 1 + report.studentReports.length;
    for (let i = 1; i < totalPages; i++) pdf.addPage();
    assert.equal(pdf.getNumberOfPages(), 1 + 3);

    // 5) Học sinh gọi API quản trị phiếu điểm bị trả 403
    const reg33 = await registerStudent({ fullName: `HS Test ${now}`, className: '9/3', password: 'pw123456', approved: true });
    const studentLogin = await loginStudent({ fullName: reg33.profile.full_name, className: '9/3', password: 'pw123456' });
    const callEndpoint = async (method, urlPath, bodyObj) => {
      let status = 200;
      const bodyStr = bodyObj ? JSON.stringify(bodyObj) : '';
      const req = {
        method,
        url: urlPath,
        headers: { authorization: `Bearer ${studentLogin.token}`, 'content-type': 'application/json' },
        [Symbol.asyncIterator]: async function* () {
          if (bodyStr) yield Buffer.from(bodyStr);
        },
      };
      await handleRequest(req, { writeHead(c) { status = c; }, end() {} });
      return status;
    };
    assert.equal(await callEndpoint('GET', `/api/admin/exams/class-report?exam_id=${encodeURIComponent(examId)}&class_name=9/3`), 403);
    assert.equal(await callEndpoint('POST', '/api/admin/exams/save-comment', { exam_id: examId, student_id: students[0].id, comment: 'hack' }), 403);
    assert.equal(await callEndpoint('POST', '/api/admin/exams/generate-comment', { exam_id: examId, student_id: students[0].id }), 403);
  } finally {
    await deleteExamById(examId);
  }
});

test('34. Bài 14 fixes: maxLeaveCount auto-submit & reopen, 7-question grading (shuffled MCQ + partial TF + 275°/4 cm), concurrent start lock, >=3 shared wrong answers', async () => {
  const { reopenExamAttempt, regradeExamAttempts, getAdminExamAttemptsReport } = await import('../examMode.js');
  const now = Date.now();

  // Đề Bài 14 thật: 4 trắc nghiệm + 1 Đúng/Sai 4 ý + 2 trả lời ngắn (275 và 4)
  const created = await createExam({
    title: 'Bài 14: Cung và dây cung',
    grade: 9,
    durationMinutes: 20,
    singleAttempt: true,
    maxLeaveCount: 2,
    questions: [
      { id: 'q_1', type: 'static', prompt: 'Câu 1 TN', options: ['Sai 1', 'Đúng 1', 'Sai 2', 'Sai 3'], correctIndex: 1 },
      { id: 'q_2', type: 'static', prompt: 'Câu 2 TN', options: ['Đúng 2', 'Sai A', 'Sai B', 'Sai C'], correctIndex: 0 },
      { id: 'q_3', type: 'static', prompt: 'Câu 3 TN', options: ['Sai X', 'Sai Y', 'Đúng 3', 'Sai Z'], correctIndex: 2 },
      { id: 'q_4', type: 'static', prompt: 'Câu 4 TN', options: ['Sai P', 'Sai Q', 'Sai R', 'Đúng 4'], correctIndex: 3 },
      { id: 'q_5', type: 'true_false', prompt: 'Câu 5 Đ/S', options: ['Ý a', 'Ý b', 'Ý c', 'Ý d'], correctBooleans: [true, false, true, false] },
      { id: 'q_6', type: 'short_answer', prompt: 'Số đo cung lớn (độ)', correctAnswer: '275' },
      { id: 'q_7', type: 'short_answer', prompt: 'Độ dài dây (cm)', correctAnswer: '4' },
    ],
  });
  assert.equal(created.ok, true);
  const examId = created.exam.id;

  try {
    // 1) Chống bấm "Bắt đầu" 2 lần cùng lúc -> chỉ tạo đúng 1 lượt thi
    const sidRace = `hs_linh_${now}`;
    const [rA, rB] = await Promise.all([
      startExamAttempt({ examId, studentId: sidRace, studentName: 'Nguyễn Phan Trúc Linh', className: '9/16', nowMs: now }),
      startExamAttempt({ examId, studentId: sidRace, studentName: 'Nguyễn Phan Trúc Linh', className: '9/16', nowMs: now }),
    ]);
    assert.equal(rA.attempt.attemptId, rB.attempt.attemptId);

    // 2) Rời trang lần 1 -> cảnh báo; lần 2 (đạt maxLeaveCount=2) -> tự động nộp bài
    const l1 = await recordExamLeave({ attemptId: rA.attempt.attemptId, studentId: sidRace, nowMs: now + 10_000 });
    assert.equal(l1.ok, true);
    assert.equal(l1.autoSubmitted, false);
    assert.equal(l1.leaveCount, 1);

    const l2 = await recordExamLeave({ attemptId: rA.attempt.attemptId, studentId: sidRace, nowMs: now + 20_000 });
    assert.equal(l2.ok, true);
    assert.equal(l2.autoSubmitted, true);
    assert.equal(l2.submitReason, 'Thu bài do rời trang quá số lần cho phép');

    // Giáo viên bấm "Cho làm tiếp"
    const reopened = await reopenExamAttempt({ attemptId: rA.attempt.attemptId, nowMs: now + 30_000 });
    assert.equal(reopened.ok, true);

    // Làm đúng hết 7/7 (kể cả đảo phương án MCQ + "275°" + "4 cm")
    const resumed = await startExamAttempt({ examId, studentId: sidRace, studentName: 'Nguyễn Phan Trúc Linh', className: '9/16', nowMs: now + 31_000 });
    assert.equal(resumed.resumed, true);
    const findDispOpt = (qId, expectedLabel) => resumed.attempt.questions.find((q) => q.qId === qId).options.find((o) => o.label === expectedLabel).displayOptionIndex;
    const ansFull = {
      q_1: findDispOpt('q_1', 'Đúng 1'),
      q_2: findDispOpt('q_2', 'Đúng 2'),
      q_3: findDispOpt('q_3', 'Đúng 3'),
      q_4: findDispOpt('q_4', 'Đúng 4'),
      q_5: ['Đ', 'S', 'Đ', 'S'],
      q_6: '275°',
      q_7: '4 cm',
    };
    const subFull = await submitExamAttempt({ attemptId: rA.attempt.attemptId, studentId: sidRace, answers: ansFull, nowMs: now + 90_000 });
    assert.equal(subFull.result.score, 7);
    assert.equal(subFull.result.total, 7);

    // 3) Chấm từng ý Đúng/Sai (2/4 ý = 0.5đ) + " 275 " và "4,0" đều đúng
    const sidPartial = `hs_part_${now}`;
    const sPart = await startExamAttempt({ examId, studentId: sidPartial, studentName: 'HS Partial', className: '9/16', nowMs: now });
    const subPart = await submitExamAttempt({
      attemptId: sPart.attempt.attemptId,
      studentId: sidPartial,
      answers: { q_5: ['Đ', 'S', 'S', 'Đ'], q_6: ' 275 ', q_7: '4,0' },
      nowMs: now + 60_000,
    });
    assert.equal(subPart.result.score, 2.5); // 0.5 (TF 2/4 ý) + 1 (q_6) + 1 (q_7)

    // 4) Cờ "Chuỗi đáp án sai giống hệt": 3 câu sai giống nhau (không tính bỏ trống) + hiện tên bài trùng
    const sidC1 = `hs_c1_${now}`;
    const sidC2 = `hs_c2_${now}`;
    const sC1 = await startExamAttempt({ examId, studentId: sidC1, studentName: 'Trần A', className: '9/1', nowMs: now });
    const sC2 = await startExamAttempt({ examId, studentId: sidC2, studentName: 'Lê B', className: '9/1', nowMs: now });
    const wrongOf = (sObj, qId, wrongLabel) => sObj.attempt.questions.find((q) => q.qId === qId).options.find((o) => o.label === wrongLabel).displayOptionIndex;
    await submitExamAttempt({
      attemptId: sC1.attempt.attemptId,
      studentId: sidC1,
      answers: { q_1: wrongOf(sC1, 'q_1', 'Sai 1'), q_2: wrongOf(sC1, 'q_2', 'Sai A'), q_3: wrongOf(sC1, 'q_3', 'Sai X') },
      nowMs: now + 60_000,
    });
    await submitExamAttempt({
      attemptId: sC2.attempt.attemptId,
      studentId: sidC2,
      answers: { q_1: wrongOf(sC2, 'q_1', 'Sai 1'), q_2: wrongOf(sC2, 'q_2', 'Sai A'), q_3: wrongOf(sC2, 'q_3', 'Sai X') },
      nowMs: now + 60_000,
    });

    const rep = await getAdminExamAttemptsReport();
    const repC1 = rep.find((r) => r.studentId === sidC1);
    assert.equal(repC1.needsReview, true);
    assert.ok(repC1.reviewReasons.some((msg) => msg.includes('Lê B (9/1, 3 câu)')));

    const regraded = await regradeExamAttempts(examId);
    assert.equal(regraded.ok, true);
    assert.ok(regraded.count >= 4);
  } finally {
    await deleteExamById(examId);
  }
});

test('35. Per-class exam assignment & schedules: exact 9/3 vs 9/13 & 9/1 (403), opensAt lock, per-class closesAt, legacy exam fallback', async () => {
  const { listExamsForClient } = await import('../examMode.js');
  const now = Date.now();

  // Không cho phép tạo đề mới khi assignedClasses là mảng rỗng []
  const emptyAssign = await createExam({
    title: 'Đề rỗng lớp',
    grade: 9,
    assignedClasses: [],
    questions: [{ id: 'q1', prompt: '1+1=?', options: ['1', '2', '3', '4'], correctIndex: 1 }],
  });
  assert.equal(emptyAssign.ok, false);
  assert.equal(emptyAssign.status, 400);

  const created = await createExam({
    title: 'Đề giao lớp 9/3 và 9/8',
    grade: 9,
    durationMinutes: 15,
    assignedClasses: ['9/3', '9/8'],
    classSchedules: {
      '9/3': { opensAt: now - 60_000, closesAt: now + 600_000 },
      '9/8': { opensAt: now + 300_000, closesAt: now + 900_000 },
    },
    questions: [{ id: 'q1', prompt: '2+2=?', options: ['3', '4', '5', '6'], correctIndex: 1 }],
  });
  assert.equal(created.ok, true);
  const examId = created.exam.id;

  const legacy = await createExam({
    title: 'Đề cũ cả khối 9',
    grade: 9,
    durationMinutes: 15,
    questions: [{ id: 'q1', prompt: '3+3=?', options: ['5', '6', '7', '8'], correctIndex: 1 }],
  });
  assert.equal(legacy.ok, true);

  try {
    // 1) Học sinh 9/3 thấy và làm được; 9/13 và 9/1 không thấy và bị 403
    const list93 = await listExamsForClient(9, '9/3', now);
    const list913 = await listExamsForClient(9, '9/13', now);
    const list91 = await listExamsForClient(9, '9/1', now);
    assert.ok(list93.some((e) => e.id === examId));
    assert.equal(list913.some((e) => e.id === examId), false);
    assert.equal(list91.some((e) => e.id === examId), false);

    // Đề cũ vẫn hiện cho mọi lớp khối 9 (9/13, 9/1, 9/3)
    assert.ok(list913.some((e) => e.id === legacy.exam.id));
    assert.ok(list91.some((e) => e.id === legacy.exam.id));

    const start913 = await startExamAttempt({ examId, studentId: `hs913_${now}`, studentName: 'HS 9/13', className: '9/13', nowMs: now });
    assert.equal(start913.ok, false);
    assert.equal(start913.status, 403);
    assert.match(start913.message, /không giao cho lớp của em/i);

    const start91 = await startExamAttempt({ examId, studentId: `hs91_${now}`, studentName: 'HS 9/1', className: '9/1', nowMs: now });
    assert.equal(start91.ok, false);
    assert.equal(start91.status, 403);

    // 2) Học sinh 9/8 trước giờ mở thấy "notOpenedYet: true" và chưa bắt đầu được (403)
    const list98 = await listExamsForClient(9, '9/8', now);
    const meta98 = list98.find((e) => e.id === examId);
    assert.ok(meta98 && meta98.notOpenedYet === true);
    const start98Early = await startExamAttempt({ examId, studentId: `hs98_${now}`, studentName: 'HS 9/8', className: '9/8', nowMs: now });
    assert.equal(start98Early.ok, false);
    assert.equal(start98Early.status, 403);

    // 3) Học sinh 9/3 bắt đầu & nộp bài -> sau giờ đóng của 9/3 (now + 601s) thì 9/3 mở đáp án, trong khi 9/8 chưa đóng!
    const start93 = await startExamAttempt({ examId, studentId: `hs93_${now}`, studentName: 'HS 9/3', className: '9/3', nowMs: now });
    assert.equal(start93.ok, true);
    await submitExamAttempt({ attemptId: start93.attempt.attemptId, studentId: `hs93_${now}`, answers: {}, nowMs: now + 30_000 });

    const revLocked93 = await getExamReviewAfterClose({ attemptId: start93.attempt.attemptId, studentId: `hs93_${now}`, nowMs: now + 100_000 });
    assert.equal(revLocked93.ok, false);
    assert.equal(revLocked93.status, 403);

    const revOpen93 = await getExamReviewAfterClose({ attemptId: start93.attempt.attemptId, studentId: `hs93_${now}`, nowMs: now + 605_000 });
    assert.equal(revOpen93.ok, true);

    // Sau giờ đóng của 9/3 -> học sinh 9/3 khác không bắt đầu được nữa
    const start93Late = await startExamAttempt({ examId, studentId: `hs93b_${now}`, studentName: 'HS 9/3 B', className: '9/3', nowMs: now + 605_000 });
    assert.equal(start93Late.ok, false);
    assert.equal(start93Late.status, 403);
  } finally {
    await deleteExamById(examId);
    await deleteExamById(legacy.exam.id);
  }
});

test('36. Schema-check reports exact missing columns & Vietnamese SQL, draft restores after reload, save error preserves form', async () => {
  const { checkExamDatabaseSchema, REQUIRED_EXAM_SCHEMA } = await import('../examMode.js');

  // 1) Thiếu cột -> schema-check báo đúng tên cột, thông báo tiếng Việt, và SQL kèm notify pgrst
  const examsWithoutNew = Object.keys(REQUIRED_EXAM_SCHEMA.exams).filter(
    (c) => c !== 'teacher_comments' && c !== 'assigned_classes'
  );
  const attemptsWithoutNew = Object.keys(REQUIRED_EXAM_SCHEMA.exam_attempts).filter(
    (c) => c !== 'submit_reason'
  );
  const check = await checkExamDatabaseSchema(async () => ({
    exams: examsWithoutNew,
    exam_attempts: attemptsWithoutNew,
  }));
  assert.equal(check.ready, false);
  assert.deepEqual(check.missing.exams, ['assigned_classes', 'teacher_comments']);
  assert.deepEqual(check.missing.exam_attempts, ['submit_reason']);
  assert.match(check.messageVi, /Cơ sở dữ liệu thiếu cột/);
  assert.match(check.sql, /alter table public\.exams add column if not exists teacher_comments/i);
  assert.match(check.sql, /alter table public\.exams add column if not exists assigned_classes/i);
  assert.match(check.sql, /alter table public\.exam_attempts add column if not exists submit_reason/i);
  assert.ok(check.sql.trim().endsWith("notify pgrst, 'reload schema';"));

  // /api/admin/schema-check trả 401 khi chưa đăng nhập
  let status = 200;
  const req = { method: 'GET', url: '/api/admin/schema-check', headers: {}, [Symbol.asyncIterator]: async function* () {} };
  await handleRequest(req, { writeHead(c) { status = c; }, end() {} });
  assert.equal(status, 401);

  // 2) Nháp được khôi phục sau khi tải lại & 3) Lưu đề lỗi không mất dữ liệu form
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="adm-exam-schema-alert"/);
  assert.match(html, /id="adm-exam-draft-banner"/);
  assert.match(html, /indexedDB\.open\('trogiang_exam_drafts'/);

  const restoreMatch = html.match(/function restoreExamDraftPayload\(draft\) \{[\s\S]*?\n    \}/);
  assert.ok(restoreMatch);
  let restoredExamArg = null;
  const restoreFn = new Function('populateAdminExamForm', `${restoreMatch[0]}\nreturn restoreExamDraftPayload;`)((ex) => {
    restoredExamArg = ex;
  });
  const savedDraft = {
    title: 'Đề nháp Bài 14',
    grade: 9,
    durationMinutes: 20,
    assignedClasses: ['9/3'],
    classSchedules: { '9/3': { opensAt: 1000, closesAt: 2000 } },
    questions: [{ id: 'q_1', type: 'static', prompt: 'Câu 1', image: 'data:image/png;base64,AAA', options: ['A', 'B', 'C', 'D'], correctIndex: 0 }],
  };
  restoreFn(savedDraft);
  assert.equal(restoredExamArg.title, 'Đề nháp Bài 14');
  assert.equal(restoredExamArg.questions[0].image, 'data:image/png;base64,AAA');
  assert.deepEqual(restoredExamArg.assignedClasses, ['9/3']);

  // Kiểm tra saveAdminExam không xóa dữ liệu form khi API báo lỗi (!res.ok || !data.ok)
  const saveMatch = html.match(/async function saveAdminExam\(\) \{[\s\S]*?\n    \}/);
  assert.ok(saveMatch);
  let cancelCalled = false;
  let clearedDraft = false;
  let alertShown = false;
  const fakeDoc = {
    getElementById: (id) => {
      if (id === 'adm-exam-title') return { value: 'Đề lỗi SQL' };
      if (id === 'adm-exam-grade') return { value: '9' };
      if (id === 'adm-exam-duration') return { value: '20' };
      if (id === 'adm-exam-max-leave') return { value: '2' };
      return { value: '', checked: false };
    },
  };
  const saveFn = new Function(
    'document', 'window', 'adminDraftQuestions', 'editingAdminExamId',
    'collectAdminExamAssignments', 'validateAdminClassSchedules', 'fetch', 'getAuthHeaders',
    'showAdminExamSchemaAlert', 'hideAdminExamSchemaAlert',
    'clearExamDraftFromIndexedDb', 'cancelEditAdminExam', 'showToast', 'loadExamsList',
    `${saveMatch[0]}\nreturn saveAdminExam;`
  )(
    fakeDoc,
    { ExamImportTools: { validateParsedQuestions: () => [] } },
    savedDraft.questions,
    null,
    () => ({ assignedClasses: ['9/3'], classSchedules: { '9/3': { opensAt: 1000, closesAt: 2000, answersOpenAt: 2000 } } }),
    () => '',
    async () => ({ ok: false, status: 500, text: async () => JSON.stringify({ ok: false, message: 'Thiếu cột teacher_comments', sql: 'alter table ...' }) }),
    (h) => h,
    () => { alertShown = true; },
    () => {},
    async () => { clearedDraft = true; },
    () => { cancelCalled = true; },
    () => {},
    () => {}
  );
  await saveFn();
  assert.equal(alertShown, true);
  assert.equal(cancelCalled, false);
  assert.equal(clearedDraft, false);
});

test('37. Part 3 Assessment card & view: 3-column layout, English label, guest login gate, admin redirect, Part 2 separated, my-attempts summary', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /grid-cols-1 sm:grid-cols-3/);
  assert.match(html, /id="section-btn-assessment"/);
  assert.match(html, /PHẦN 3: KIỂM TRA ĐÁNH GIÁ/);
  assert.match(html, /PART 3: ASSESSMENT/);
  assert.match(html, /id="section-assessment-count"/);
  assert.match(html, /id="view-assessment"/);
  assert.match(html, /id="assessment-guest-gate"/);
  assert.match(html, /Em cần đăng nhập để làm bài kiểm tra/);
  assert.match(html, /id="assessment-upcoming-list"/);
  assert.match(html, /id="assessment-submitted-list"/);

  // Phần 2 (#practice-list-wrapper) không còn chứa #anti-cheat-exams-section hoặc #exam-runner-panel
  const part2Start = html.indexOf('id="practice-list-wrapper"');
  const part3Start = html.indexOf('id="view-assessment"');
  assert.ok(part2Start > 0 && part3Start > part2Start);
  const part2Slice = html.slice(part2Start, part3Start);
  assert.equal(part2Slice.includes('id="anti-cheat-exams-section"'), false);
  assert.equal(part2Slice.includes('id="exam-runner-panel"'), false);

  // Giáo viên bấm Phần 3 chuyển tới trang quản trị (#admin-exams-section)
  const swMatch = html.match(/function switchAppSection\(section\) \{[\s\S]*?\n    \}/);
  assert.ok(swMatch);
  let switchedTab = null;
  const swFn = new Function('getAuthProfile', 'switchMainTab', 'loadExamsList', 'document', 'window', `${swMatch[0]}\nreturn switchAppSection;`);
  const runSw = swFn(
    () => ({ role: 'admin' }),
    (t) => { switchedTab = t; },
    () => {},
    { getElementById: () => ({ scrollIntoView: () => {} }) },
    { scrollTo: () => {} }
  );
  runSw('assessment');
  assert.equal(switchedTab, 'admin');

  // Khách gọi /api/exams/my-attempts bị 401
  let guestStatus = 200;
  await handleRequest(
    { method: 'GET', url: '/api/exams/my-attempts', headers: {}, [Symbol.asyncIterator]: async function* () {} },
    { writeHead(c) { guestStatus = c; }, end() {} }
  );
  assert.equal(guestStatus, 401);

  // Học sinh 9/3 thấy đúng đề của 9/3 & điểm/nhận xét của riêng mình trong getStudentSubmittedExamsSummary
  const { getStudentSubmittedExamsSummary, saveExamTeacherComment } = await import('../examMode.js');
  const now = Date.now();
  const ex = await createExam({
    title: 'Đề Phần 3 lớp 9/3',
    grade: 9,
    durationMinutes: 15,
    assignedClasses: ['9/3'],
    questions: [{ id: 'q1', type: 'short_answer', prompt: '2+2=?', correctAnswer: '4' }],
  });
  const sid = `hs_p3_${now}`;
  try {
    const st = await startExamAttempt({ examId: ex.exam.id, studentId: sid, studentName: 'HS P3', className: '9/3', nowMs: now });
    await submitExamAttempt({ attemptId: st.attempt.attemptId, studentId: sid, answers: { q1: '4' }, nowMs: now + 20_000 });
    await saveExamTeacherComment({ examId: ex.exam.id, studentId: sid, comment: 'Làm tốt lắm!' });

    const summary = await getStudentSubmittedExamsSummary(sid, now + 30_000);
    const mine = summary.find((s) => s.examId === ex.exam.id);
    assert.ok(mine);
    assert.equal(mine.score10, 10);
    assert.equal(mine.teacherComment, 'Làm tốt lắm!');
  } finally {
    await deleteExamById(ex.exam.id);
  }
});

test('38. Part 3 rules: skip & jump back to unanswered, confirmed answer locked (403), timeout submittedAt, separate answersOpenAt (403 before / detailed + whyWrong after)', async () => {
  const { confirmExamAnswer, getActiveExamAttemptForStudent, getStudentSubmittedExamsSummary } = await import('../examMode.js');
  const now = Date.now();
  const closesAt = now + 180_000;
  const answersOpenAt = now + 360_000; // Mở đáp án muộn hơn giờ đóng đề

  const created = await createExam({
    title: 'Đề luật mới Phần 3',
    grade: 9,
    durationMinutes: 1, // 60s
    oneByOne: true,
    assignedClasses: ['9/3'],
    classSchedules: {
      '9/3': { opensAt: now - 60_000, closesAt, answersOpenAt },
    },
    questions: [
      { id: 'q_1', type: 'short_answer', prompt: '1+1=?', correctAnswer: '2', explanation: '1 cộng 1 bằng 2' },
      { id: 'q_2', type: 'short_answer', prompt: '2+3=?', correctAnswer: '5', explanation: '2 cộng 3 bằng 5' },
      { id: 'q_3', type: 'short_answer', prompt: '3+4=?', correctAnswer: '7', explanation: '3 cộng 4 bằng 7' },
    ],
  });
  assert.equal(created.ok, true);
  const examId = created.exam.id;
  const sid1 = `hs_lock_${now}`;
  const sidTimeout = `hs_to_${now}`;

  try {
    // 1) Bỏ qua câu 2 -> nhảy sang câu 3 -> quay lại câu 2 làm được
    const s1 = await startExamAttempt({ examId, studentId: sid1, studentName: 'HS Lock', className: '9/3', nowMs: now });
    const q1Id = s1.attempt.questions[0].qId;

    // Xác nhận câu 1 -> nhảy sang câu 2 (index 1)
    const c1 = await confirmExamAnswer({ attemptId: s1.attempt.attemptId, studentId: sid1, questionId: q1Id, answer: '2', targetIndex: 1, nowMs: now + 2000 });
    assert.equal(c1.ok, true);
    assert.ok(c1.attempt.lockedQuestions.includes(q1Id));
    const q2Id = c1.attempt.questions[0].qId;

    // Cố tình sửa lại câu 1 đã khóa -> 403 ANSWER_LOCKED
    const overwriteQ1 = await confirmExamAnswer({ attemptId: s1.attempt.attemptId, studentId: sid1, questionId: q1Id, answer: '99', nowMs: now + 3000 });
    assert.equal(overwriteQ1.ok, false);
    assert.equal(overwriteQ1.status, 403);
    assert.equal(overwriteQ1.code, 'ANSWER_LOCKED');

    // Bỏ qua câu 2 (không gửi đáp án), nhảy sang câu 3 (index 2)
    const skipQ2 = await confirmExamAnswer({ attemptId: s1.attempt.attemptId, studentId: sid1, questionId: q2Id, answer: undefined, targetIndex: 2, nowMs: now + 4000 });
    assert.equal(skipQ2.ok, true);
    assert.equal(skipQ2.attempt.lockedQuestions.includes(q2Id), false);

    // Quay lại câu 2 (index 1) và xác nhận đáp án SAI ('999') để lát kiểm tra "Vì sao sai"
    const backToQ2 = await confirmExamAnswer({ attemptId: s1.attempt.attemptId, studentId: sid1, questionId: undefined, answer: undefined, targetIndex: 1, nowMs: now + 5000 });
    assert.equal(backToQ2.attempt.questions[0].qId, q2Id);
    const lockQ2 = await confirmExamAnswer({ attemptId: s1.attempt.attemptId, studentId: sid1, questionId: q2Id, answer: '999', nowMs: now + 6000 });
    assert.ok(lockQ2.attempt.lockedQuestions.includes(q2Id));

    // 2) Nộp bài trước answersOpenAt -> thấy điểm, KHÔNG thấy đáp án
    const sub1 = await submitExamAttempt({ attemptId: s1.attempt.attemptId, studentId: sid1, answers: {}, nowMs: now + 10_000 });
    assert.equal(sub1.ok, true);
    assert.equal(sub1.result.reviewLocked, true);
    assert.equal(sub1.result.review, null);
    assert.equal(sub1.result.reviewLockedUntil, answersOpenAt);

    // 3) Sau giờ đóng đề (closesAt + 1s) nhưng TRƯỚC giờ mở đáp án (answersOpenAt - 1s) -> API review vẫn 403
    const revBeforeAnsOpen = await getExamReviewAfterClose({ attemptId: s1.attempt.attemptId, studentId: sid1, nowMs: closesAt + 1000 });
    assert.equal(revBeforeAnsOpen.ok, false);
    assert.equal(revBeforeAnsOpen.status, 403);

    // 4) Sau answersOpenAt -> thấy chi tiết đúng/sai + gọi endpoint /api/exams/review sinh "Vì sao sai"
    const revAfter = await getExamReviewAfterClose({ attemptId: s1.attempt.attemptId, studentId: sid1, nowMs: answersOpenAt + 1000 });
    assert.equal(revAfter.ok, true);
    assert.equal(revAfter.review.length, 3);
    assert.ok(revAfter.review.some((r) => r.qId === q2Id && r.isCorrect === false && r.chosenOption === '999'));

    // 5) Hết giờ -> tự nộp đúng submittedAt === expiresAt, lý do "Tự nộp khi hết thời gian"
    const sTo = await startExamAttempt({ examId, studentId: sidTimeout, studentName: 'HS Timeout', className: '9/3', nowMs: now });
    const exactExpiresAt = sTo.attempt.expiresAt;
    const activeAfterTimeout = await getActiveExamAttemptForStudent(sidTimeout, exactExpiresAt + 10_000);
    assert.equal(activeAfterTimeout, null);
    const toSum = (await getStudentSubmittedExamsSummary(sidTimeout, exactExpiresAt + 10_000)).find((x) => x.examId === examId);
    assert.ok(toSum);
    assert.equal(toSum.submittedAt, exactExpiresAt);
    assert.equal(toSum.submitReason, 'Tự nộp khi hết thời gian');
  } finally {
    await deleteExamById(examId);
  }
});

test('39. Per-class schedule UI: default opensAt/closesAt/answersOpenAt, missing closesAt error, answersOpenAt < closesAt error, edit loads saved schedule', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.equal(html.includes('id="adm-exam-closes-at"'), false, 'Old global closesAt input should be removed');

  const defMatch = html.match(/function getDefaultClassSchedule\(nowMs = Date\.now\(\)\) \{[\s\S]*?\n    \}/);
  const valMatch = html.match(/function validateAdminClassSchedules\(assignedClasses, classSchedules, examMode = 'official'\) \{[\s\S]*?\n    \}/);
  assert.ok(defMatch && valMatch);

  const defFn = new Function('document', `${defMatch[0]}\nreturn getDefaultClassSchedule;`)({
    getElementById: (id) => (id === 'adm-exam-duration' ? { value: '20' } : null),
  });
  const valFn = new Function(`${valMatch[0]}\nreturn validateAdminClassSchedules;`)();

  // 1) Đánh dấu 9/3 -> mặc định Giờ mở = now, Giờ đóng = mở + 20 + 5 phút, Giờ mở đáp án = Giờ đóng
  const now = 1700000000000;
  const def = defFn(now);
  assert.equal(def.opensAt, now);
  assert.equal(def.closesAt, now + 25 * 60 * 1000);
  assert.equal(def.answersOpenAt, def.closesAt);
  assert.equal(valFn(['9/3'], { '9/3': def }), '');

  // 2) Giờ đóng <= giờ mở báo lỗi chỉ rõ lớp 9/3
  const errCloseBeforeOpen = valFn(['9/3'], { '9/3': { opensAt: now + 1000, closesAt: now, answersOpenAt: null } });
  assert.match(errCloseBeforeOpen, /Lớp 9\/3.*sau giờ mở đề/i);

  // 3) Giờ mở đáp án sớm hơn giờ đóng báo lỗi chỉ rõ lớp 9/3
  const errEarlyAns = valFn(['9/3'], { '9/3': { opensAt: now, closesAt: now + 1800_000, answersOpenAt: now + 900_000 } });
  assert.match(errEarlyAns, /Lớp 9\/3.*không được sớm hơn giờ đóng đề/i);

  // 4) Sửa đề hiện đúng lịch đã lưu
  const { getAdminExamDetail } = await import('../examMode.js');
  const created = await createExam({
    title: 'Đề kiểm tra lịch sửa',
    grade: 9,
    durationMinutes: 20,
    assignedClasses: ['9/3'],
    classSchedules: { '9/3': { opensAt: now, closesAt: now + 1500_000, answersOpenAt: now + 3600_000 } },
    questions: [{ id: 'q1', prompt: '1+1=?', options: ['1', '2', '3', '4'], correctIndex: 1 }],
  });
  try {
    const detail = await getAdminExamDetail(created.exam.id);
    assert.deepEqual(detail.assignedClasses, ['9/3']);
    assert.equal(detail.classSchedules['9/3'].opensAt, now);
    assert.equal(detail.classSchedules['9/3'].closesAt, now + 1500_000);
    assert.equal(detail.classSchedules['9/3'].answersOpenAt, now + 3600_000);
  } finally {
    await deleteExamById(created.exam.id);
  }
});

test('40. Practice vs Official examMode, optional common schedule for 17 classes, quick actions, and validation', async () => {
  const { quickExamScheduleAction, getExamReviewAfterClose } = await import('../examMode.js');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('adm-mode-btn-practice') && html.includes('adm-mode-btn-official'));
  assert.ok(html.includes('adm-common-open-cb') && html.includes('adm-common-close-cb') && html.includes('adm-common-ans-cb'));
  assert.ok(html.includes('Đặt giờ riêng cho từng lớp'));

  const valMatch = html.match(/function validateAdminClassSchedules\(assignedClasses, classSchedules, examMode = 'official'\) \{[\s\S]*?\n    \}/);
  const valFn = new Function(`${valMatch[0]}\nreturn validateAdminClassSchedules;`)();
  const now = 1700000000000;

  // 1) answersOpenAt < closesAt bị từ chối chỉ rõ lớp 9/1
  const err91 = valFn(['9/1'], { '9/1': { opensAt: now, closesAt: now + 3600_000, answersOpenAt: now + 1800_000 } }, 'official');
  assert.match(err91, /Lớp 9\/1.*không được sớm hơn giờ đóng đề/i);

  // 2) Đề Làm thử lưu không cần lịch, cho làm 2 lần, nộp xong xem đáp án ngay
  const practiceRes = await createExam({
    title: 'Đề làm thử chương 1',
    grade: 9,
    examMode: 'practice',
    durationMinutes: 15,
    singleAttempt: true,
    assignedClasses: ['9/1'],
    questions: [{ id: 'pq1', prompt: '2+2=?', options: ['3', '4', '5', '6'], correctIndex: 1 }],
  });
  assert.equal(practiceRes.ok, true);
  assert.equal(practiceRes.exam.examMode, 'practice');
  assert.equal(practiceRes.exam.singleAttempt, false);

  // 3) Đề Kiểm tra chính thức với 17 lớp, không đặt giờ -> mở ngay, đóng đề ngay sẽ mở đáp án
  const all17 = Array.from({ length: 17 }, (_, i) => `9/${i + 1}`);
  const commonSched = {};
  for (const c of all17) commonSched[c] = { opensAt: null, closesAt: null, answersOpenAt: null };
  assert.equal(valFn(all17, commonSched, 'official'), '');
  const officialRes = await createExam({
    title: 'Đề kiểm tra 17 lớp không đặt giờ',
    grade: 9,
    examMode: 'official',
    durationMinutes: 20,
    singleAttempt: true,
    assignedClasses: all17,
    classSchedules: commonSched,
    questions: [{ id: 'oq1', prompt: '3+3=?', options: ['5', '6', '7', '8'], correctIndex: 1 }],
  });
  assert.equal(officialRes.ok, true);
  assert.equal(officialRes.exam.assignedClasses.length, 17);

  try {
    // Làm thử lần 1 và lần 2
    const pAtt1 = await startExamAttempt({ examId: practiceRes.exam.id, studentId: 'stu_p40', studentName: 'HS Thu', className: '9/1', nowMs: now });
    assert.equal(pAtt1.ok, true);
    const pSub1 = await submitExamAttempt({ attemptId: pAtt1.attempt.attemptId, studentId: 'stu_p40', answers: { pq1: 1 }, nowMs: now + 10_000 });
    assert.equal(pSub1.ok, true);
    assert.equal(pSub1.result.reviewLocked, false);
    assert.ok(Array.isArray(pSub1.result.review));

    const pAtt2 = await startExamAttempt({ examId: practiceRes.exam.id, studentId: 'stu_p40', studentName: 'HS Thu', className: '9/1', nowMs: now + 20_000 });
    assert.equal(pAtt2.ok, true, 'Practice exam must allow second attempt');

    // Kiểm tra chính thức: mở ngay khi lưu, nộp bài, rồi Đóng đề ngay -> mở đáp án
    const oAtt = await startExamAttempt({ examId: officialRes.exam.id, studentId: 'stu_o40', studentName: 'HS Chinh', className: '9/17', nowMs: now });
    assert.equal(oAtt.ok, true);
    const oSub = await submitExamAttempt({ attemptId: oAtt.attempt.attemptId, studentId: 'stu_o40', answers: { oq1: 1 }, nowMs: now + 10_000 });
    assert.equal(oSub.ok, true);

    const closeAction = await quickExamScheduleAction({ examId: officialRes.exam.id, action: 'close_now', nowMs: now + 30_000 });
    assert.equal(closeAction.ok, true);
    const rev = await getExamReviewAfterClose({ attemptId: oAtt.attempt.attemptId, studentId: 'stu_o40', nowMs: now + 31_000 });
    assert.equal(rev.ok, true);
    assert.ok(Array.isArray(rev.review));
  } finally {
    await deleteExamById(practiceRes.exam.id);
    await deleteExamById(officialRes.exam.id);
  }
});

test('41. Score report: no CURRICULUM_DATA in browser, ai-comment endpoint, no glossary in report, Vietnamese sort & duplicate merge/hide', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

  // 1) Browser has no CURRICULUM_DATA reference and calls /api/admin/exams/ai-comment
  assert.equal(html.includes('CURRICULUM_DATA'), false, 'index.html must not reference CURRICULUM_DATA');
  assert.ok(html.includes('/api/admin/exams/ai-comment'));
  assert.ok(html.includes('exam-ai-bulk-progress-wrap'));
  assert.ok(srv.includes("curriculum_data.js"));
  assert.ok(srv.includes("pathname === '/api/admin/exams/ai-comment'"));

  // 2) Glossary annotation skips score report containers
  assert.ok(html.includes('#exam-score-report-modal, #exam-score-print-root, #exam-score-preview-container, .exam-score-page'));

  // 3) Vietnamese sort, deduplication, and hidden_from_roster exclusion in buildExamClassReport
  const { buildExamClassReport, mergeStudentExamAttempts } = await import('../examMode.js');
  const { findDuplicateStudentGroups } = await import('../authStore.js');
  const created = await createExam({
    title: 'Đề kiểm tra phiếu điểm',
    grade: 9,
    durationMinutes: 15,
    assignedClasses: ['9/2'],
    questions: [{ id: 'q1', prompt: '1+1=?', options: ['1', '2', '3', '4'], correctIndex: 1 }],
  });
  try {
    const att = await startExamAttempt({ examId: created.exam.id, studentId: 's_binh', studentName: 'Nguyễn Bình', className: '9/2' });
    await submitExamAttempt({ attemptId: att.attempt.attemptId, studentId: 's_binh', answers: { q1: 1 } });

    const students = [
      { id: 's_binh', full_name: 'Nguyễn Bình', class_name: '9/2', hidden_from_roster: false },
      { id: 's_binh', full_name: 'Nguyễn Bình', class_name: '9/2', hidden_from_roster: false },
      { id: 's_an', full_name: 'Trần An', class_name: '9/2', hidden_from_roster: false },
      { id: 's_hidden', full_name: 'Lê Ẩn', class_name: '9/2', hidden_from_roster: true },
    ];
    const report = await buildExamClassReport({ examId: created.exam.id, className: '9/2', students });
    assert.equal(report.ok, true);
    assert.equal(report.summary.totalStudents, 2);
    assert.deepEqual(report.studentReports.map(s => s.studentId), ['s_an', 's_binh']);
    assert.deepEqual(report.summary.notAttemptedNames, ['Trần An']);

    // 4) Duplicate detection & merge
    const dupGroups = findDuplicateStudentGroups([
      { id: 'u1', full_name: 'Đỗ Xuân', class_name: '9/2' },
      { id: 'u2', full_name: 'Đỗ Xuânn', class_name: '9/2' },
      { id: 'u3', full_name: 'Nguyễn Minh Thiện', class_name: '9/2' },
      { id: 'u4', full_name: 'Nguyễn Minh Thiện 2', class_name: '9/2' },
      { id: 'u5', full_name: 'Trần An', class_name: '9/2' },
    ], { u1: 2, u2: 1, u3: 3, u4: 0, u5: 1 });
    assert.equal(dupGroups.length, 2);

    const mergeRes = await mergeStudentExamAttempts({ sourceId: 's_binh', targetId: 's_an', targetName: 'Trần An', targetClass: '9/2' });
    assert.equal(mergeRes.ok, true);
    assert.equal(mergeRes.movedAttempts, 1);
  } finally {
    await deleteExamById(created.exam.id);
  }
});

test('42. Scoring structure presets (periodic_90, regular_15), essay parsing & confirmation, and structure mismatch validation', async () => {
  const { parseExamText, validateParsedQuestions } = await import('../examParser.js');
  const {
    SCORING_STRUCTURE_PRESETS,
    validateExamAgainstStructure,
    confirmEssayGrade,
    regradeExamAttempts,
    getExamReviewAfterClose,
  } = await import('../examMode.js');

  // 1) Parse essay question with Điểm and Hướng dẫn chấm
  const { questions: parsed } = parseExamText(`Câu 1 (Tự luận). Giải phương trình $x^2 - 4 = 0$.
Điểm: 1
Hướng dẫn chấm:
Bước 1: Chuyển vế $x^2 = 4$ (0,5đ)
Bước 2: Kết luận $x = \\pm 2$ (0,5đ)`);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].type, 'essay');
  assert.equal(parsed[0].maxScore, 1);
  assert.match(parsed[0].gradingGuide, /Bước 1/);
  assert.equal(validateParsedQuestions(parsed).length, 0);

  // 2) Mismatch validation: 10 MCQ instead of 12
  const tenMcq = Array.from({ length: 10 }, (_, i) => ({
    id: `m${i + 1}`,
    type: 'static',
    prompt: `MCQ ${i + 1}`,
    options: ['A', 'B', 'C', 'D'],
    correctIndex: 0,
  }));
  const mismatchRes = validateExamAgainstStructure(tenMcq, SCORING_STRUCTURE_PRESETS.periodic_90);
  assert.ok(mismatchRes.mismatches.some((m) => /Cấu trúc cần 12 câu trắc nghiệm, đề có 10/.test(m)));
  assert.ok(mismatchRes.totalWarning);

  // 3) Periodic 90 min exam: 12 MCQ + 2 TF + 4 Short + 3 Essay = 10 pts
  const periodicQs = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `pm${i + 1}`, type: 'static', prompt: `M${i + 1}`, options: ['A', 'B', 'C', 'D'], correctIndex: 0 })),
    { id: 'ptf1', type: 'true_false', prompt: 'TF1', options: ['a', 'b', 'c', 'd'], correctBooleans: [true, false, true, false] },
    { id: 'ptf2', type: 'true_false', prompt: 'TF2', options: ['a', 'b', 'c', 'd'], correctBooleans: [true, true, false, false] },
    ...Array.from({ length: 4 }, (_, i) => ({ id: `ps${i + 1}`, type: 'short_answer', prompt: `S${i + 1}`, correctAnswer: '5' })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: `pe${i + 1}`, type: 'essay', prompt: `E${i + 1}`, maxScore: 1, gradingGuide: 'Step 1' })),
  ];
  const pCheck = validateExamAgainstStructure(periodicQs, SCORING_STRUCTURE_PRESETS.periodic_90);
  assert.equal(pCheck.mismatches.length, 0);
  assert.equal(pCheck.totalPoints, 10);

  const periodicCreated = await createExam({
    title: 'Đề định kì 90 phút',
    grade: 9,
    durationMinutes: 90,
    assignedClasses: ['9/1'],
    scoringStructure: SCORING_STRUCTURE_PRESETS.periodic_90,
    questions: periodicQs,
  });

  // Regular 15 min exam: 6 MCQ*0.5 + 2 TF*(1.5 max) + 2 Short*2 = 10 pts
  const regularQs = [
    ...Array.from({ length: 6 }, (_, i) => ({ id: `rm${i + 1}`, type: 'static', prompt: `RM${i + 1}`, options: ['A', 'B', 'C', 'D'], correctIndex: 0 })),
    { id: 'rtf1', type: 'true_false', prompt: 'RTF1', options: ['a', 'b', 'c', 'd'], correctBooleans: [true, false, true, false] },
    { id: 'rtf2', type: 'true_false', prompt: 'RTF2', options: ['a', 'b', 'c', 'd'], correctBooleans: [true, true, false, false] },
    { id: 'rs1', type: 'short_answer', prompt: 'RS1', correctAnswer: '10' },
    { id: 'rs2', type: 'short_answer', prompt: 'RS2', correctAnswer: '20' },
  ];
  const regularCreated = await createExam({
    title: 'Đề thường xuyên 15 phút',
    grade: 9,
    durationMinutes: 15,
    assignedClasses: ['9/1'],
    scoringStructure: SCORING_STRUCTURE_PRESETS.regular_15,
    questions: regularQs,
  });

  try {
    // Periodic: test grading + unconfirmed essay + confirmed 0.75
    const pAtt = await startExamAttempt({ examId: periodicCreated.exam.id, studentId: 'stu_p42', studentName: 'HS Dinh Ki', className: '9/1' });
    assert.equal(pAtt.ok, true);
    // Ensure gradingGuide is NOT sent to student
    const essayClientQ = pAtt.attempt.questions.find((q) => q.type === 'essay');
    assert.ok(essayClientQ);
    assert.equal(essayClientQ.gradingGuide, undefined);

    // Build answers map using display option index matching orig correctIndex 0
    const pAns = {};
    for (const q of pAtt.attempt.questions) {
      if (q.type === 'mcq') {
        const idx0 = q.options.find((o) => o.label === 'A')?.displayOptionIndex ?? 0;
        pAns[q.qId] = idx0;
      } else if (q.qId === 'ptf1') {
        pAns[q.qId] = ['Đ', 'S', 'Đ', 'Đ']; // 3/4 correct -> 0.5
      } else if (q.qId === 'ptf2') {
        pAns[q.qId] = ['Đ', 'S', 'Đ', 'Đ']; // 1/4 correct -> 0.1
      } else if (q.qId === 'ps1') {
        pAns[q.qId] = '999'; // wrong -> 0
      } else if (q.type === 'short_answer') {
        pAns[q.qId] = '5'; // 3*0.5 = 1.5
      } else if (q.type === 'essay') {
        pAns[q.qId] = { images: ['data:image/png;base64,AAAA'] };
      }
    }
    const pSub = await submitExamAttempt({ attemptId: pAtt.attempt.attemptId, studentId: 'stu_p42', answers: pAns });
    assert.equal(pSub.ok, true);
    // 12*0.25 (3.0) + 0.5 + 0.1 + 1.5 = 5.1 (essays unconfirmed = 0)
    assert.equal(pSub.result.score, 5.1);
    assert.equal(pSub.result.essayPending, true);

    // Confirm essay pe1 = 0.75 -> total becomes 5.85
    const conf = await confirmEssayGrade({ attemptId: pAtt.attempt.attemptId, qId: 'pe1', confirmedScore: 0.75, confirmedComment: 'Tốt' });
    assert.equal(conf.ok, true);
    assert.equal(conf.score, 5.85);

    // Confirm remaining essays 1.0 + 1.0 -> total becomes 7.85 and essayPending = false
    await confirmEssayGrade({ attemptId: pAtt.attempt.attemptId, qId: 'pe2', confirmedScore: 1 });
    const conf3 = await confirmEssayGrade({ attemptId: pAtt.attempt.attemptId, qId: 'pe3', confirmedScore: 1 });
    assert.equal(conf3.score, 7.85);
    assert.equal(conf3.essayPending, false);

    // Periodic all-correct -> 10
    const pAttFull = await startExamAttempt({ examId: periodicCreated.exam.id, studentId: 'stu_p42_full', studentName: 'HS Full', className: '9/1' });
    const pAnsFull = {};
    for (const q of pAttFull.attempt.questions) {
      if (q.type === 'mcq') pAnsFull[q.qId] = q.options.find((o) => o.label === 'A')?.displayOptionIndex ?? 0;
      else if (q.qId === 'ptf1') pAnsFull[q.qId] = ['Đ', 'S', 'Đ', 'S'];
      else if (q.qId === 'ptf2') pAnsFull[q.qId] = ['Đ', 'Đ', 'S', 'S'];
      else if (q.type === 'short_answer') pAnsFull[q.qId] = '5';
    }
    await submitExamAttempt({ attemptId: pAttFull.attempt.attemptId, studentId: 'stu_p42_full', answers: pAnsFull });
    await confirmEssayGrade({ attemptId: pAttFull.attempt.attemptId, qId: 'pe1', confirmedScore: 1 });
    await confirmEssayGrade({ attemptId: pAttFull.attempt.attemptId, qId: 'pe2', confirmedScore: 1 });
    const pFullFinal = await confirmEssayGrade({ attemptId: pAttFull.attempt.attemptId, qId: 'pe3', confirmedScore: 1 });
    assert.equal(pFullFinal.score, 10);

    // Regular 15 min: 2/4 TF -> 0.5, 4/4 TF -> 1.5, all correct -> 10
    const rAtt = await startExamAttempt({ examId: regularCreated.exam.id, studentId: 'stu_r42', studentName: 'HS TX', className: '9/1' });
    const rAns = {};
    for (const q of rAtt.attempt.questions) {
      if (q.type === 'mcq') rAns[q.qId] = q.options.find((o) => o.label === 'A')?.displayOptionIndex ?? 0;
      else if (q.qId === 'rtf1') rAns[q.qId] = ['Đ', 'S', 'S', 'Đ']; // 2/4 -> 0.5
      else if (q.qId === 'rtf2') rAns[q.qId] = ['Đ', 'Đ', 'S', 'S']; // 4/4 -> 1.5
      else if (q.qId === 'rs1') rAns[q.qId] = '10';
      else if (q.qId === 'rs2') rAns[q.qId] = '20';
    }
    const rSub = await submitExamAttempt({ attemptId: rAtt.attempt.attemptId, studentId: 'stu_r42', answers: rAns });
    assert.equal(rSub.result.score, 9); // 6*0.5 (3) + 0.5 + 1.5 + 2 + 2 = 9

    const rAttFull = await startExamAttempt({ examId: regularCreated.exam.id, studentId: 'stu_r42_full', studentName: 'HS TX Full', className: '9/1' });
    const rAnsFull = {};
    for (const q of rAttFull.attempt.questions) {
      if (q.type === 'mcq') rAnsFull[q.qId] = q.options.find((o) => o.label === 'A')?.displayOptionIndex ?? 0;
      else if (q.qId === 'rtf1') rAnsFull[q.qId] = ['Đ', 'S', 'Đ', 'S'];
      else if (q.qId === 'rtf2') rAnsFull[q.qId] = ['Đ', 'Đ', 'S', 'S'];
      else if (q.qId === 'rs1') rAnsFull[q.qId] = '10';
      else if (q.qId === 'rs2') rAnsFull[q.qId] = '20';
    }
    const rSubFull = await submitExamAttempt({ attemptId: rAttFull.attempt.attemptId, studentId: 'stu_r42_full', answers: rAnsFull });
    assert.equal(rSubFull.result.score, 10);

    // Regrade preserves confirmed scores
    const rg = await regradeExamAttempts(periodicCreated.exam.id);
    assert.equal(rg.ok, true);
    const rev = await getExamReviewAfterClose({ attemptId: pAtt.attemptId || pAtt.attempt.attemptId, studentId: 'stu_p42' });
    assert.equal(rev.score, 7.85);
  } finally {
    await deleteExamById(periodicCreated.exam.id);
    await deleteExamById(regularCreated.exam.id);
  }
});

test('43. Exam runner with images (Bài 15 10q): <=360x300 image bounds, A/B/C/D prefixes, confirm UX, auto-advance, no glossary', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const { confirmExamAnswer } = await import('../examMode.js');

  // 1) Image bounds max-w-[360px] max-h-[300px] for both SVG and img
  assert.ok(html.includes('max-w-[360px]') && html.includes('max-h-[300px]'));
  assert.ok(html.includes('object-contain'));

  // 2) A, B, C, D prefix rendering and confirm button hint/error handling
  assert.ok(html.includes("const optLetters = ['A', 'B', 'C', 'D']"));
  assert.ok(html.includes('Em hãy chọn một đáp án'));
  assert.ok(html.includes('exam-confirm-err-'));
  assert.ok(html.includes("rootEl.closest('#exam-runner-panel, #exam-questions-container')"));

  // 3) Bài 15 with 10 questions each having an SVG/image -> all 4 options present, confirm locks & jumps to next unanswered
  const bai15Qs = Array.from({ length: 10 }, (_, i) => ({
    id: `b15_q${i + 1}`,
    type: 'static',
    prompt: `Bài 15 Câu ${i + 1}: Tính góc ở tâm?`,
    image: `<svg width="800" height="600" viewBox="0 0 800 600"><circle cx="400" cy="300" r="200"/></svg>`,
    options: ['30°', '45°', '60°', '90°'],
    correctIndex: 2,
  }));
  const created = await createExam({
    title: 'Bài 15 (10 câu có hình)',
    grade: 9,
    oneByOne: true,
    durationMinutes: 20,
    assignedClasses: ['9/1'],
    questions: bai15Qs,
  });
  try {
    const started = await startExamAttempt({ examId: created.exam.id, studentId: 'stu_b15', studentName: 'HS B15', className: '9/1' });
    assert.equal(started.ok, true);
    assert.equal(started.attempt.totalQuestions, 10);
    assert.equal(started.attempt.questions[0].options.length, 4);
    assert.ok(started.attempt.questions[0].image);

    const firstQId = started.attempt.questions[0].qId;
    const confirmed = await confirmExamAnswer({
      attemptId: started.attempt.attemptId,
      studentId: 'stu_b15',
      questionId: firstQId,
      answer: 0,
    });
    assert.equal(confirmed.ok, true);
    assert.ok(confirmed.attempt.lockedQuestions.includes(firstQId));
    assert.equal(confirmed.attempt.currentQuestionIndex, 1);
  } finally {
    await deleteExamById(created.exam.id);
  }
});

test('44. Reliable mobile exam submission: APP_VERSION, retry 3x, IndexedDB pending queue, specific Vietnamese errors, API error logs, <3s confirm', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const { APP_VERSION, recordExamApiLog, getExamApiLogs } = await import('../server.js');
  const { confirmExamAnswer } = await import('../examMode.js');

  // 1) Server version in /api/health & API error log buffer
  assert.ok(APP_VERSION && typeof APP_VERSION === 'string');
  assert.ok(srv.includes('version: APP_VERSION'));
  assert.ok(srv.includes("pathname === '/api/admin/exams/api-logs'"));
  recordExamApiLog({ endpoint: '/api/exams/confirm-answer', studentId: 's_log', statusCode: 503, durationMs: 120, message: 'Test 503' });
  const logs = getExamApiLogs();
  assert.ok(logs.some((l) => l.endpoint === '/api/exams/confirm-answer' && l.statusCode === 503));

  // 2) UI elements: update banner, IndexedDB queue, flush before submit, error messages
  assert.ok(html.includes('id="app-update-banner"'));
  assert.ok(html.includes('trogiang_exam_pending_answers'));
  assert.ok(html.includes('await flushPendingExamAnswers(attemptId)'));
  assert.ok(html.includes('Đang chờ mạng – đáp án đã được giữ lại'));

  // 3) Test classifyExamRequestError & fetchConfirmAnswerWithRetry (3 retries -> 4th attempt succeeds)
  const clsMatch = html.match(/function classifyExamRequestError\(res, data, err\) \{[\s\S]*?\n    \}/);
  const retMatch = html.match(/async function fetchConfirmAnswerWithRetry\(payload, retryDelays = \[1000, 3000, 6000\]\) \{[\s\S]*?\n    \}/);
  assert.ok(clsMatch && retMatch);

  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls += 1;
    if (fetchCalls <= 3) return { ok: false, status: 503, json: async () => ({ ok: false }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, attempt: { lockedQuestions: ['q1'] } }) };
  };
  const helpersFn = new Function('navigator', 'fetch', 'getAuthHeaders', `
    ${clsMatch[0]}
    ${retMatch[0]}
    return { classifyExamRequestError, fetchConfirmAnswerWithRetry };
  `);
  const { classifyExamRequestError, fetchConfirmAnswerWithRetry } = helpersFn(
    { onLine: true },
    mockFetch,
    (h) => h
  );

  const err401 = classifyExamRequestError({ status: 401 }, {}, null);
  assert.equal(err401.needsRelogin, true);
  assert.match(err401.message, /Phiên đăng nhập đã hết hạn/);

  const err503 = classifyExamRequestError({ status: 503 }, {}, null);
  assert.equal(err503.retryable, true);
  assert.match(err503.message, /quá tải|cập nhật/);

  const retryRes = await fetchConfirmAnswerWithRetry({ attempt_id: 'a1', question_id: 'q1', answer: 0 }, [1, 1, 1]);
  assert.equal(retryRes.ok, true);
  assert.equal(fetchCalls, 4);

  // 4) confirmExamAnswer latency < 3000ms
  const created = await createExam({
    title: 'Đề kiểm tra tốc độ',
    grade: 9,
    durationMinutes: 15,
    assignedClasses: ['9/1'],
    questions: [{ id: 'q1', type: 'static', prompt: '1+1=?', options: ['1', '2', '3', '4'], correctIndex: 1 }],
  });
  try {
    const started = await startExamAttempt({ examId: created.exam.id, studentId: 'stu_fast', studentName: 'HS Fast', className: '9/1' });
    const t0 = Date.now();
    const conf = await confirmExamAnswer({ attemptId: started.attempt.attemptId, studentId: 'stu_fast', questionId: 'q1', answer: 0 });
    const elapsed = Date.now() - t0;
    assert.equal(conf.ok, true);
    assert.ok(elapsed < 3000, `confirmExamAnswer took ${elapsed}ms (>= 3000ms)`);
  } finally {
    await deleteExamById(created.exam.id);
  }
});

test('45. QA P0 Security & Functional fixes: 401/403 auth gates, IDOR block, iframe sandbox, lockout, AI-01/02, FUNC-01/03', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const http = await import('http');
  const { server, GRADING_RESPONSE_SCHEMA, getClientIp } = await import('../server.js');
  const { registerStudent, loginStudent, changeUserPassword, checkAndIncrementRateLimit } = await import('../authStore.js');
  const { confirmExamAnswer, getExamReviewAfterClose, getAdminExamAttemptsReport } = await import('../examMode.js');

  // 1) SEC-02 & FUNC-03 checks in index.html
  assert.equal(html.includes('allow-same-origin'), false, 'No iframe may have allow-same-origin in sandbox');
  assert.ok(html.includes("ev.source !== fsFrame.contentWindow") && html.includes("ev.source !== presFrame.contentWindow"));
  assert.ok(html.includes("onclick=\"switchMainTab('assessment')\"") && html.includes('Quay lại bài thi'));

  // 2) AI-01 & AI-02 checks in server.js
  assert.equal(srv.includes("messages: [{ role: 'user', content: prompt }]"), false, 'callGeminiChat must receive message: prompt, not messages');
  const schemaKeys = Object.keys(GRADING_RESPONSE_SCHEMA.properties);
  assert.ok(schemaKeys.indexOf('full_solution') < schemaKeys.indexOf('first_error_step'));
  assert.ok(schemaKeys.indexOf('full_solution') < schemaKeys.indexOf('error_reason'));
  assert.ok(schemaKeys.indexOf('full_solution') < schemaKeys.indexOf('good_points'));

  // 3) getClientIp uses x-forwarded-for first IP
  assert.equal(getClientIp({ headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }, socket: { remoteAddress: '127.0.0.1' } }), '203.0.113.9');

  // 4) Rate limit blocks after 20 requests
  const rlKey = `test_rl_${Date.now()}`;
  for (let i = 0; i < 20; i++) {
    const r = await checkAndIncrementRateLimit(rlKey, 20, 60_000);
    assert.equal(r.allowed, true);
  }
  const rlOver = await checkAndIncrementRateLimit(rlKey, 20, 60_000);
  assert.equal(rlOver.allowed, false);

  // 5) HTTP 401/403 tests + IDOR + message length > 2000
  const srvListen = await new Promise((resolve) => {
    const s = server.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = srvListen.address().port;
  const reqJson = (method, p, body = null, token = '') => new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = http.request({ hostname: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data) }); } catch { resolve({ status: res.statusCode, data }); }
      });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });

  try {
    // Unauthenticated -> 401
    for (const [m, p] of [
      ['POST', '/api/lectures'],
      ['POST', '/api/lectures/delete'],
      ['POST', '/api/practices'],
      ['POST', '/api/practices/delete'],
      ['GET', '/api/students'],
      ['GET', '/api/admin/exams/attempts'],
      ['POST', '/api/exams/start'],
      ['POST', '/api/exams/confirm-answer'],
      ['GET', '/api/exams/review?attempt_id=x'],
      ['POST', '/api/exams/submit'],
    ]) {
      const res = await reqJson(m, p, m === 'POST' ? {} : null);
      assert.equal(res.status, 401, `${m} ${p} without auth must return 401, got ${res.status}`);
    }

    // Student login -> 403 on admin routes, and cannot change password without oldPassword
    const stuName = `QA Student ${Date.now()}`;
    await registerStudent({ fullName: stuName, className: '9/1', password: 'pw123456', approved: true });
    const stuLogin = await loginStudent({ fullName: stuName, className: '9/1', password: 'pw123456' });
    assert.equal(stuLogin.ok, true);
    const stuToken = stuLogin.token;

    const admTry = await reqJson('POST', '/api/lectures', { title: 'Hack' }, stuToken);
    assert.equal(admTry.status, 403);
    const stuListTry = await reqJson('GET', '/api/students', null, stuToken);
    assert.equal(stuListTry.status, 403);

    const badPwChange = await changeUserPassword(stuLogin.profile.id, 'newpw123', 'wrongold');
    assert.equal(badPwChange.ok, false);

    // Message > 2000 chars -> 400
    const longMsg = await reqJson('POST', '/api/chat', { message: 'a'.repeat(2005) }, stuToken);
    assert.equal(longMsg.status, 400);

    // IDOR: Student B cannot confirm or review Student A's attempt; normal submit not flagged
    const ex = await createExam({
      title: 'QA IDOR & Flag Test',
      grade: 9,
      durationMinutes: 15,
      assignedClasses: ['9/1'],
      questions: [{ id: 'q1', type: 'static', prompt: '1+1=?', options: ['1', '2', '3', '4'], correctIndex: 1 }],
    });
    try {
      const attA = await startExamAttempt({ examId: ex.exam.id, studentId: 'stu_A_qa', studentName: 'HS A', className: '9/1', nowMs: 1000 });
      const idorConfirm = await confirmExamAnswer({ attemptId: attA.attempt.attemptId, studentId: '', questionId: 'q1', answer: 0 });
      assert.equal(idorConfirm.ok, false);
      const idorConfirmB = await confirmExamAnswer({ attemptId: attA.attempt.attemptId, studentId: 'stu_B_qa', questionId: 'q1', answer: 0 });
      assert.equal(idorConfirmB.ok, false);

      await submitExamAttempt({ attemptId: attA.attempt.attemptId, studentId: 'stu_A_qa', answers: { q1: 1 }, submitReason: 'Tự nộp bài', nowMs: 60_000 });
      const idorRev = await getExamReviewAfterClose({ attemptId: attA.attempt.attemptId, studentId: 'stu_B_qa', nowMs: 70_000 });
      assert.equal(idorRev.ok, false);

      const rep = await getAdminExamAttemptsReport();
      const row = rep.find((r) => r.attemptId === attA.attempt.attemptId);
      assert.ok(row);
      assert.equal(row.needsReview, false, 'Normal submit must not be flagged as needsReview');
    } finally {
      await deleteExamById(ex.exam.id);
    }
  } finally {
    await new Promise((resolve) => srvListen.close(resolve));
  }
});

test('46. HTML lecture iframe language propagation: ?lang=vi|en|bi on src, postMessage on load & language switch, sandbox unchanged', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const http = await import('http');
  const { server } = await import('../server.js');

  // 1) Sandbox unchanged (no allow-same-origin)
  assert.equal(html.includes('allow-same-origin'), false);
  assert.ok(html.includes('id="pres-html-iframe" sandbox="allow-scripts allow-forms"'));
  assert.ok(html.includes('id="fs-runner-iframe" sandbox="allow-scripts allow-forms"'));

  // 2) Extract & test getIframeLangCode, buildLectureIframeSrc, broadcastLangToLectureIframes
  const langFnMatch = html.match(/function getIframeLangCode\(lang = currentLang\) \{[\s\S]*?\n    \}/);
  const srcFnMatch = html.match(/function buildLectureIframeSrc\(baseUrl, langCode = getIframeLangCode\(\)\) \{[\s\S]*?\n    \}/);
  const bcFnMatch = html.match(/function broadcastLangToLectureIframes\(langCode = getIframeLangCode\(\)\) \{[\s\S]*?\n    \}/);
  assert.ok(langFnMatch && srcFnMatch && bcFnMatch);

  const postedFs = [];
  const postedPres = [];
  const mockDoc = {
    getElementById: (id) => {
      if (id === 'fs-runner-iframe') return { contentWindow: { postMessage: (msg, target) => postedFs.push({ msg, target }) } };
      if (id === 'pres-html-iframe') return { contentWindow: { postMessage: (msg, target) => postedPres.push({ msg, target }) } };
      return null;
    },
  };
  const helpers = new Function('document', 'currentLang', 'fsActiveKind', 'presActive', 'presIsHtmlIframe', `
    ${langFnMatch[0]}
    ${srcFnMatch[0]}
    ${bcFnMatch[0]}
    return { getIframeLangCode, buildLectureIframeSrc, broadcastLangToLectureIframes };
  `)(mockDoc, 'bilingual', 'lecture', true, true);

  assert.equal(helpers.getIframeLangCode('vi'), 'vi');
  assert.equal(helpers.getIframeLangCode('en'), 'en');
  assert.equal(helpers.getIframeLangCode('bilingual'), 'bi');
  assert.equal(helpers.buildLectureIframeSrc('/api/lectures/html/lec_1', 'bi'), '/api/lectures/html/lec_1?lang=bi');
  assert.equal(helpers.buildLectureIframeSrc('/api/lectures/pres/lec_1?foo=1&lang=vi', 'en'), '/api/lectures/pres/lec_1?foo=1&lang=en');

  helpers.broadcastLangToLectureIframes('bi');
  assert.deepEqual(postedFs, [{ msg: { type: 'lang', lang: 'bi' }, target: '*' }]);
  assert.deepEqual(postedPres, [{ msg: { type: 'lang', lang: 'bi' }, target: '*' }]);

  // 3) Verify onload postMessage & setLanguageMode broadcast in index.html
  assert.ok(html.includes("broadcastLangToLectureIframes(getIframeLangCode(currentLang))"));
  assert.ok(html.includes("iframe.contentWindow?.postMessage({ type: 'lang', lang: getIframeLangCode() }, '*')"));
  assert.ok(html.includes("iframeEl.contentWindow?.postMessage({ type: 'lang', lang: getIframeLangCode() }, '*')"));

  // 4) Verify HTTP endpoints /api/lectures/html/:id?lang=bi and /api/lectures/pres/:id?lang=en
  const lec = await createLecture({
    title: 'Bài giảng HTML Song ngữ',
    grade: 9,
    htmlContent: '<!DOCTYPE html><html><head><title>B1</title></head><body><h1>Slide 1</h1></body></html>',
  });
  const srvListen = await new Promise((resolve) => {
    const s = server.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = srvListen.address().port;
  const fetchText = (p) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: p }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
    }).on('error', reject);
  });
  try {
    const rHtml = await fetchText(`/api/lectures/html/${encodeURIComponent(lec.lecture.id)}?lang=bi`);
    assert.equal(rHtml.status, 200);
    assert.match(rHtml.type, /text\/html/);
    assert.match(rHtml.body, /<h1>Slide 1<\/h1>/);

    const rPres = await fetchText(`/api/lectures/pres/${encodeURIComponent(lec.lecture.id)}?lang=en`);
    assert.equal(rPres.status, 200);
    assert.match(rPres.body, /id="pres-injected-bridge"/);
    assert.match(rPres.body, /<h1>Slide 1<\/h1>/);
  } finally {
    await deleteLecture(lec.lecture.id);
    await new Promise((resolve) => srvListen.close(resolve));
  }
});

test('47. Admin login & lecture upload in EN/Bilingual modes work end-to-end under Supabase (JWT, refresh & admin_root fallback) while preserving SEC-03', async () => {
  const http = (await import('node:http')).default;
  const crypto = (await import('node:crypto')).default;
  const server = (await import('../server.js')).default;

  // 1) Verify both inline scripts in index.html parse cleanly & contain authFetch + preserveLocalLang fixes
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const i18nScriptMatch = html.match(/<script id="ui-i18n-layer">([\s\S]*?)<\/script>/);
  assert.ok(i18nScriptMatch, 'Expected #ui-i18n-layer script in index.html');
  assert.doesNotThrow(() => new Function(i18nScriptMatch[1]));
  assert.ok(html.includes('async function authFetch('));
  assert.ok(html.includes("applyAuthenticatedSession(data, { preserveLocalLang: true })"));
  assert.ok(html.includes('else if (res.status === 401 || res.status === 403)'));
  assert.ok(html.includes('"Vui lòng đăng nhập để tiếp tục.": "Please log in to continue."'));

  // 2) Mock Supabase environment + HTTP server to test real /api/auth/admin/login -> /api/lectures -> /api/account/sync -> /api/auth/refresh
  const origEnv = {
    NODE_ENV: process.env.NODE_ENV,
    VERCEL: process.env.VERCEL,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
    AUTH_TOKEN_SECRET: process.env.AUTH_TOKEN_SECRET,
  };
  const origFetch = globalThis.fetch;

  const srv = await new Promise((resolve) => {
    const s = server.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = srv.address().port;

  const apiCall = (method, urlPath, bodyObj = null, headers = {}) =>
    new Promise((resolve, reject) => {
      const payload = bodyObj ? JSON.stringify(bodyObj) : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: urlPath,
          method,
          headers: {
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
            ...headers,
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let data = null;
            try { data = raw ? JSON.parse(raw) : null; } catch { data = { raw }; }
            resolve({ status: res.statusCode, data });
          });
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  let allowGoTrueToken = true;
  const adminUuid = '00000000-0000-4000-8000-000000000999';
  const validSupaJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDA5OTkifQ.sig1';
  const refreshedSupaJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDA5OTkiLCJyZWZyZXNoZWQiOnRydWV9.sig2';
  const mockLecturesDb = [];
  const mockAppConfig = {};

  try {
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';
    process.env.SUPABASE_URL = 'https://mock-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'mock-anon-key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
    process.env.ADMIN_PASSWORD = 'TestAdminStrongPw_2026!';
    process.env.AUTH_TOKEN_SECRET = crypto.randomBytes(32).toString('hex');

    globalThis.fetch = async (input, init = {}) => {
      const urlStr = typeof input === 'string' ? input : input.url;
      if (!urlStr.startsWith('https://mock-project.supabase.co')) {
        return origFetch(input, init);
      }
      const u = new URL(urlStr);
      const method = (init.method || 'GET').toUpperCase();
      const body = init.body ? JSON.parse(init.body) : null;
      const jsonResp = (status, obj) =>
        new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

      if (u.pathname === '/rest/v1/security_counters') {
        return jsonResp(200, []);
      }
      if (u.pathname === '/auth/v1/token') {
        const grant = u.searchParams.get('grant_type');
        if (grant === 'refresh_token') {
          if (body?.refresh_token === 'valid_refresh_tok_1') {
            return jsonResp(200, {
              access_token: refreshedSupaJwt,
              refresh_token: 'valid_refresh_tok_2',
              user: { id: adminUuid, email: 'admin@hiepphuoc.edu.vn', user_metadata: { role: 'admin' } },
            });
          }
          return jsonResp(400, { error: 'invalid_grant' });
        }
        if (!allowGoTrueToken) {
          return jsonResp(400, { error: 'invalid_grant', error_description: 'Email domain rejected' });
        }
        if (body?.email === 'admin@hiepphuoc.edu.vn' && body?.password === process.env.ADMIN_PASSWORD) {
          return jsonResp(200, {
            access_token: validSupaJwt,
            refresh_token: 'valid_refresh_tok_1',
            user: { id: adminUuid, email: 'admin@hiepphuoc.edu.vn', user_metadata: { role: 'admin' } },
          });
        }
        return jsonResp(400, { error: 'invalid_grant' });
      }
      if (u.pathname === '/rest/v1/profiles') {
        if (method === 'GET') {
          return jsonResp(200, [
            {
              id: adminUuid,
              role: 'admin',
              full_name: 'Giáo viên Quản trị',
              class_name: 'ADMIN',
              auth_email: 'admin@hiepphuoc.edu.vn',
              approved: true,
              locked: false,
            },
          ]);
        }
        return jsonResp(200, [body]);
      }
      if (u.pathname.startsWith('/auth/v1/admin/users')) {
        if (method === 'GET' && u.pathname.endsWith(adminUuid)) {
          return jsonResp(200, { id: adminUuid, email: 'admin@hiepphuoc.local', user_metadata: { role: 'admin' } });
        }
        if (method === 'PUT') {
          return jsonResp(200, { id: adminUuid, email: body?.email || 'admin@hiepphuoc.edu.vn' });
        }
        return jsonResp(200, { users: [{ id: adminUuid, email: 'admin@hiepphuoc.local' }] });
      }
      if (u.pathname === '/auth/v1/user') {
        const authHdr = init.headers?.Authorization || init.headers?.authorization || '';
        if (authHdr === `Bearer ${validSupaJwt}` || authHdr === `Bearer ${refreshedSupaJwt}`) {
          return jsonResp(200, { id: adminUuid, email: 'admin@hiepphuoc.edu.vn', user_metadata: { role: 'admin' } });
        }
        return jsonResp(401, { msg: 'Invalid JWT' });
      }
      if (u.pathname === '/rest/v1/settings' || u.pathname === '/rest/v1/messages' || u.pathname === '/rest/v1/practice_results' || u.pathname === '/rest/v1/activity_log') {
        if (method === 'GET') return jsonResp(200, []);
        return jsonResp(201, [body]);
      }
      if (u.pathname === '/rest/v1/app_config') {
        if (method === 'GET') {
          const k = (u.searchParams.get('key') || '').replace(/^eq\./, '');
          return jsonResp(200, mockAppConfig[k] ? [{ key: k, value: mockAppConfig[k] }] : []);
        }
        if (body?.key) mockAppConfig[body.key] = body.value;
        return jsonResp(201, [body]);
      }
      if (u.pathname === '/rest/v1/lectures') {
        if (method === 'POST') {
          mockLecturesDb.unshift(body);
          return jsonResp(201, [body]);
        }
        if (method === 'GET') return jsonResp(200, mockLecturesDb);
        if (method === 'DELETE') return jsonResp(200, []);
      }
      return jsonResp(200, []);
    };

    // Case A: Admin logs in -> legacy .local account migrated to .edu.vn & password synced -> Supabase JWT + refresh_token returned
    const loginA = await apiCall('POST', '/api/auth/admin/login', { email: 'admin', password: process.env.ADMIN_PASSWORD });
    assert.equal(loginA.status, 200);
    assert.equal(loginA.data.ok, true);
    assert.equal(loginA.data.token, validSupaJwt);
    assert.equal(loginA.data.refresh_token, 'valid_refresh_tok_1');

    // Upload lecture in English mode -> 200 OK
    const uploadEn = await apiCall(
      'POST',
      '/api/lectures',
      { title: 'Lesson 1: Square Roots', grade: '9', htmlContent: '<!DOCTYPE html><html><body><h1>EN</h1></body></html>', fileName: 'lesson1_en.html' },
      { Authorization: `Bearer ${loginA.data.token}` }
    );
    assert.equal(uploadEn.status, 200);
    assert.equal(uploadEn.data.ok, true);

    // Refresh expired JWT via POST /api/auth/refresh -> 200 OK & upload in Bilingual mode with refreshed token
    const refreshed = await apiCall('POST', '/api/auth/refresh', { refresh_token: loginA.data.refresh_token });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.data.ok, true);
    assert.equal(refreshed.data.token, refreshedSupaJwt);

    const uploadBiJwt = await apiCall(
      'POST',
      '/api/lectures',
      { title: 'Lesson 2 · Bài 2: Căn thức', grade: '9', htmlContent: '<!DOCTYPE html><html><body><h1>BI</h1></body></html>', fileName: 'lesson2_bi.html' },
      { Authorization: `Bearer ${refreshed.data.token}` }
    );
    assert.equal(uploadBiJwt.status, 200);
    assert.equal(uploadBiJwt.data.ok, true);

    // Case B: Supabase GoTrue /auth/v1/token fails -> loginAdmin falls back to admin_root HMAC token -> MUST STILL work for POST /api/lectures, GET /api/account/me, POST /api/account/sync!
    allowGoTrueToken = false;
    const loginB = await apiCall('POST', '/api/auth/admin/login', { email: 'admin', password: process.env.ADMIN_PASSWORD });
    assert.equal(loginB.status, 200);
    assert.equal(loginB.data.ok, true);
    assert.equal(loginB.data.profile.id, 'admin_root');
    assert.equal(loginB.data.token.split('.').length, 2);

    const syncBi = await apiCall(
      'POST',
      '/api/account/sync',
      { settings: { lang_mode: 'bilingual', selected_grade: 9 } },
      { Authorization: `Bearer ${loginB.data.token}` }
    );
    assert.equal(syncBi.status, 200);

    const meB = await apiCall('GET', '/api/account/me', null, { Authorization: `Bearer ${loginB.data.token}` });
    assert.equal(meB.status, 200);
    assert.equal(meB.data.profile.role, 'admin');
    assert.equal(meB.data.settings?.lang_mode, 'bilingual');

    const uploadFallback = await apiCall(
      'POST',
      '/api/lectures',
      { title: 'Fallback Admin Lecture EN/BI', grade: '9', content: 'Square root $\\sqrt{a^2} = |a|$' },
      { Authorization: `Bearer ${loginB.data.token}` }
    );
    assert.equal(uploadFallback.status, 200);
    assert.equal(uploadFallback.data.ok, true);

    // Case C: SEC-03 preserved — local student HMAC token MUST still be rejected when Supabase is configured, and forged token MUST return 401
    const studentPayloadB64 = Buffer.from(JSON.stringify({ userId: 'hs_fake_1', role: 'student', exp: Date.now() + 60000 })).toString('base64url');
    const studentSig = crypto.createHmac('sha256', process.env.AUTH_TOKEN_SECRET).update(studentPayloadB64).digest('base64url');
    const localStudentTok = `${studentPayloadB64}.${studentSig}`;
    const forgedStudentAuth = await authenticateRequest({ headers: { authorization: `Bearer ${localStudentTok}` } });
    assert.equal(forgedStudentAuth, null, 'Student local HMAC token must never be accepted when Supabase is configured (SEC-03)');

    const noSecretEnv = process.env.AUTH_TOKEN_SECRET;
    delete process.env.AUTH_TOKEN_SECRET;
    const rejectedWhenNoSecret = await authenticateRequest({ headers: { authorization: `Bearer ${loginB.data.token}` } });
    assert.equal(rejectedWhenNoSecret, null, 'Admin local token must be rejected if AUTH_TOKEN_SECRET is missing');
    process.env.AUTH_TOKEN_SECRET = noSecretEnv;
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('48. Human-in-the-loop AI wrong-answer reports: valid submit (no raw image), missing reason rejected (400), >10/hour rate limit (429), student blocked from admin APIs (401/403), teacher conclusion & next-login notification', async () => {
  const http = (await import('node:http')).default;
  const server = (await import('../server.js')).default;

  // 1) Verify UI modal (no alert/confirm), i18n dictionary D entries, KaTeX queue & SQL schema
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'supabase_schema.sql'), 'utf8');
  assert.match(schemaSql, /create table if not exists public\.ai_reports/i);
  assert.match(schemaSql, /idx_ai_reports_status_created/i);

  assert.ok(html.includes('id="ai-report-modal"'));
  assert.ok(html.includes('id="admin-ai-reports-section"'));
  assert.ok(html.includes('🛟 Hàng chờ kiểm duyệt câu trả lời AI'));
  assert.ok(html.includes('"⚠️ Báo AI sai": "⚠️ Report a wrong answer"'));
  assert.ok(html.includes('"AI sai – đã giải thích lại cho học sinh": "AI wrong – re-explained to student"'));
  assert.ok(html.includes('"AI đúng – học sinh hiểu nhầm": "AI right – student misunderstood"'));
  assert.ok(html.includes('"Đã sửa quy tắc cho AI": "Updated AI rules"'));
  assert.ok(html.includes('exportAdminAiReportsCsv()'));

  const modalFnsMatch = html.match(/function openAiReportModal[\s\S]*?function getAiReportConclusionLabel/);
  assert.ok(modalFnsMatch, 'Expected openAiReportModal..submitAiReportModal in index.html');
  assert.equal(/\b(alert|confirm|prompt)\s*\(/.test(modalFnsMatch[0]), false, 'Report modal must not use browser alert/confirm/prompt');

  const i18nScriptMatch = html.match(/<script id="ui-i18n-layer">([\s\S]*?)<\/script>/);
  assert.ok(i18nScriptMatch);
  assert.doesNotThrow(() => new Function(i18nScriptMatch[1]));

  // Snapshot local ai_reports.json so test leaves existing data untouched
  const reportsFilePath = path.join(ROOT, 'data', 'ai_reports.json');
  const hadReportsFile = fs.existsSync(reportsFilePath);
  const origReportsJson = hadReportsFile ? fs.readFileSync(reportsFilePath, 'utf8') : null;

  const uniqName = `Trần Kiểm Duyệt ${Date.now().toString().slice(-5)}`;
  const reg = await registerStudent({ fullName: uniqName, className: '9/4', password: 'pw123456', approved: true });
  assert.equal(reg.ok, true);
  const studentUid = reg.profile.id;
  const stuLogin = await loginStudent({ fullName: uniqName, className: '9/4', password: 'pw123456' });
  assert.equal(stuLogin.ok, true);
  const studentToken = stuLogin.token;

  const admLogin = await loginAdmin({
    email: 'admin',
    password: process.env.ADMIN_PASSWORD || 'hiepphuoc2026',
  });
  assert.equal(admLogin.ok, true);
  const adminToken = admLogin.token;

  const srv = await new Promise((resolve) => {
    const s = server.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = srv.address().port;

  const apiCall = (method, urlPath, bodyObj = null, headers = {}) =>
    new Promise((resolve, reject) => {
      const payload = bodyObj ? JSON.stringify(bodyObj) : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: urlPath,
          method,
          headers: {
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
            ...headers,
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let data = null;
            try { data = raw ? JSON.parse(raw) : null; } catch { data = { raw }; }
            resolve({ status: res.statusCode, data });
          });
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  try {
    // 2) Báo cáo thiếu lý do bị từ chối (400) & ghi chú > 300 ký tự bị từ chối (400)
    const missingReason = await apiCall(
      'POST',
      '/api/ai-reports',
      { question_text: 'Giải $2x - 4 = 0$', ai_answer: '$x = -2$', reason: '', note: 'Sai dấu' },
      { Authorization: `Bearer ${studentToken}` }
    );
    assert.equal(missingReason.status, 400);
    assert.equal(missingReason.data.ok, false);

    const tooLongNote = await apiCall(
      'POST',
      '/api/ai-reports',
      { question_text: 'Giải $2x - 4 = 0$', ai_answer: '$x = -2$', reason: 'Giải sai / đáp số sai', note: 'a'.repeat(301) },
      { Authorization: `Bearer ${studentToken}` }
    );
    assert.equal(tooLongNote.status, 400);
    assert.equal(tooLongNote.data.ok, false);

    // 3) Gửi báo cáo hợp lệ (đăng nhập + có ảnh -> KHÔNG lưu ảnh gốc, chỉ ghi "có ảnh")
    const validSub = await apiCall(
      'POST',
      '/api/ai-reports',
      {
        question_text: 'Cô xem bước 2 giúp em data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA',
        ai_answer: 'Ta có $2x - 4 = 0 \\Rightarrow 2x = -4 \\Rightarrow x = -2$.',
        has_image: true,
        grade: '9',
        lang: 'bilingual',
        mode: 'tutor',
        reason: 'Giải sai / đáp số sai',
        note: 'Chuyển -4 sang vế phải phải là +4 ạ.',
      },
      { Authorization: `Bearer ${studentToken}` }
    );
    assert.equal(validSub.status, 200);
    assert.equal(validSub.data.ok, true);
    assert.equal(validSub.data.message, 'Cảm ơn em! Thầy cô sẽ kiểm tra lại câu trả lời này.');
    const createdReport = validSub.data.report;
    assert.ok(createdReport.id.startsWith('air_'));
    assert.equal(createdReport.student_id, studentUid);
    assert.equal(createdReport.class_name, '9/4');
    assert.equal(createdReport.status, 'moi');
    assert.equal(createdReport.question_text.includes('data:image/'), false, 'Raw base64 image must never be stored');
    assert.match(createdReport.question_text, /có ảnh/i);

    // Khách (chưa đăng nhập) gửi báo cáo -> student_id để trống dù body cố gửi giả
    const guestIp = `10.99.88.${Math.floor(Math.random() * 200) + 10}`;
    const guestSub = await apiCall(
      'POST',
      '/api/ai-reports',
      {
        student_id: 'spoofed_id',
        question_text: '',
        ai_answer: 'Áp dụng đạo hàm $f\'(x) = 2x$',
        has_image: true,
        grade: '8',
        lang: 'vi',
        mode: 'quick',
        reason: 'Dùng kiến thức chưa học',
        note: 'Lớp 8 chưa học đạo hàm',
      },
      { 'x-forwarded-for': guestIp }
    );
    assert.equal(guestSub.status, 200);
    assert.equal(guestSub.data.report.student_id, '');
    assert.equal(guestSub.data.report.question_text, 'có ảnh');

    // 4) Vượt 10 lần/giờ bị chặn (429) trên cùng học sinh / IP
    const spamIp = `10.77.66.${Math.floor(Math.random() * 200) + 10}`;
    for (let i = 1; i <= 10; i++) {
      const r = await apiCall(
        'POST',
        '/api/ai-reports',
        {
          question_text: `Câu hỏi thử giới hạn #${i}`,
          ai_answer: `Trả lời AI #${i}`,
          grade: '9',
          lang: 'vi',
          mode: 'tutor',
          reason: 'Khó hiểu',
        },
        { 'x-forwarded-for': spamIp }
      );
      assert.equal(r.status, 200, `Expected report #${i} to succeed`);
    }
    const eleventh = await apiCall(
      'POST',
      '/api/ai-reports',
      {
        question_text: 'Câu hỏi thứ 11 vượt ngưỡng',
        ai_answer: 'Trả lời AI #11',
        grade: '9',
        lang: 'vi',
        mode: 'tutor',
        reason: 'Khó hiểu',
      },
      { 'x-forwarded-for': spamIp }
    );
    assert.equal(eleventh.status, 429);
    assert.equal(eleventh.data.ok, false);

    // 5) Học sinh & khách KHÔNG xem/sửa được API quản trị (401 / 403)
    const unauthAdminGet = await apiCall('GET', '/api/admin/ai-reports?status=moi');
    assert.equal(unauthAdminGet.status, 401);

    const studentAdminGet = await apiCall('GET', '/api/admin/ai-reports?status=moi', null, {
      Authorization: `Bearer ${studentToken}`,
    });
    assert.equal(studentAdminGet.status, 403);

    const studentAdminPatch = await apiCall(
      'PATCH',
      `/api/admin/ai-reports/${encodeURIComponent(createdReport.id)}`,
      { status: 'ai_dung', teacher_note: 'Hack' },
      { Authorization: `Bearer ${studentToken}` }
    );
    assert.equal(studentAdminPatch.status, 403);

    // 6) Giáo viên xem hàng chờ, lọc theo lớp/lý do & đổi trạng thái thành công -> học sinh nhận thông báo ở lần đăng nhập sau
    const adminListNew = await apiCall('GET', '/api/admin/ai-reports?status=moi&class_name=9%2F4', null, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(adminListNew.status, 200);
    assert.equal(adminListNew.data.ok, true);
    assert.ok(adminListNew.data.counts.new_count >= 1);
    assert.ok(adminListNew.data.reports.some((r) => r.id === createdReport.id));

    const patchRes = await apiCall(
      'PATCH',
      `/api/admin/ai-reports/${encodeURIComponent(createdReport.id)}`,
      {
        status: 'dung_ai_sai',
        teacher_note: 'Em phát hiện rất tốt! Chuyển $-4$ sang vế phải được $2x = 4 \\Rightarrow x = 2$.',
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.ok, true);
    assert.equal(patchRes.data.report.status, 'dung_ai_sai');
    assert.ok(patchRes.data.report.resolved_at);
    assert.ok(patchRes.data.report.resolved_by);

    const adminListResolved = await apiCall('GET', '/api/admin/ai-reports?status=da_xu_ly&class_name=9%2F4', null, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(adminListResolved.status, 200);
    assert.ok(adminListResolved.data.reports.some((r) => r.id === createdReport.id));

    // Học sinh đăng nhập lần sau -> nhận thông báo kết luận của giáo viên, sau khi ack thì không hiện lặp lại
    const notifRes = await apiCall('GET', '/api/ai-reports/notifications', null, {
      Authorization: `Bearer ${studentToken}`,
    });
    assert.equal(notifRes.status, 200);
    const myNotif = notifRes.data.notifications.find((n) => n.id === createdReport.id);
    assert.ok(myNotif, 'Expected unread notification for resolved AI report');
    assert.equal(myNotif.status, 'dung_ai_sai');
    assert.match(myNotif.teacher_note, /x = 2/);

    const ackRes = await apiCall(
      'POST',
      '/api/ai-reports/notifications/ack',
      { ids: [createdReport.id] },
      { Authorization: `Bearer ${studentToken}` }
    );
    assert.equal(ackRes.status, 200);

    const notifAfterAck = await apiCall('GET', '/api/ai-reports/notifications', null, {
      Authorization: `Bearer ${studentToken}`,
    });
    assert.equal(notifAfterAck.data.notifications.some((n) => n.id === createdReport.id), false);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    await adminDeleteStudent(studentUid);
    try {
      if (hadReportsFile && origReportsJson !== null) {
        fs.writeFileSync(reportsFilePath, origReportsJson, 'utf8');
      } else if (fs.existsSync(reportsFilePath)) {
        fs.unlinkSync(reportsFilePath);
      }
    } catch {}
  }
});

test('49. Personalized mastery & review engine: Bài/Mức độ parsing + legacy fallback, 3 students (weak/mid/strong) ratings & distinct teacher-only suggestions, privacy 403, class matrix, and UTC+7 midnight study streak', async () => {
  const http = (await import('node:http')).default;
  const server = (await import('../server.js')).default;
  const { parseExamText, parseExamExcelRows } = await import('../examParser.js');
  const {
    normalizeLessonByCurriculum,
    classifyMasteryLevel,
    computeStudyStreakVN,
    buildDailyStudyRecommendations,
  } = await import('../examMode.js');

  // 1) UI & i18n checks (and Test 41 compatibility: no CURRICULUM_DATA in index.html)
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.equal(html.includes('CURRICULUM_DATA'), false);
  assert.ok(html.includes('id="student-daily-recommendations-card"'));
  assert.ok(html.includes('id="student-mastery-lessons-list"'));
  assert.ok(html.includes('id="admin-class-mastery-box"'));
  assert.ok(html.includes('"🎯 Gợi ý cho em hôm nay": "🎯 Today\'s suggestions for you"'));
  assert.ok(html.includes('"Cần củng cố": "Needs reinforcement"'));
  assert.ok(html.includes('"Đang tiến bộ": "Improving"'));
  assert.ok(html.includes('"Vững": "Mastered"'));
  assert.ok(html.includes('"Chưa đủ dữ liệu": "Not enough data"'));

  // 2) Đề mới có dòng "Bài:" & "Mức độ: NB|TH|VD" + Excel có 2 cột "Bài", "Mức độ" + Đề cũ không có dòng "Bài:" vẫn đọc bình thường
  const taggedText = `Câu 1. Khử mẫu của biểu thức lấy căn $\\sqrt{\\frac{1}{2}}$ ta được:
A. $\\sqrt{2}$
*B. $\\frac{\\sqrt{2}}{2}$
C. $2$
D. $\\frac{1}{2}$
Bài: Bài 9. Biến đổi đơn giản và rút gọn biểu thức chứa căn thức bậc hai
Mức độ: NB

Câu 2 (Trả lời ngắn). Rút gọn $\\frac{2}{\\sqrt{3} - 1} - \\sqrt{3}$ ta được kết quả bằng bao nhiêu?
Đáp án: 1
Bài: Bài 9. Biến đổi đơn giản và rút gọn biểu thức chứa căn thức bậc hai
Mức độ: VD`;

  const parsedTagged = parseExamText(taggedText);
  assert.equal(parsedTagged.errors.length, 0);
  assert.equal(parsedTagged.questions.length, 2);
  assert.equal(parsedTagged.questions[0].lesson, 'Bài 9. Biến đổi đơn giản và rút gọn biểu thức chứa căn thức bậc hai');
  assert.equal(parsedTagged.questions[0].level, 'nhan_biet');
  assert.equal(parsedTagged.questions[1].level, 'van_dung');

  const normB9 = normalizeLessonByCurriculum(parsedTagged.questions[0].lesson, 9);
  assert.equal(normB9.lessonKey, '9:bai_9');
  assert.equal(normB9.lessonNo, 9);

  const legacyText = `Câu 1. Tính $\\sqrt{9}$:
A. 2
*B. 3
C. 4
D. 9

Câu 2 (Trả lời ngắn). Tính $\\sqrt{16}$:
Đáp án: 4`;
  const parsedLegacy = parseExamText(legacyText);
  assert.equal(parsedLegacy.errors.length, 0);
  assert.equal(parsedLegacy.questions.length, 2);
  assert.equal(parsedLegacy.questions[0].lesson, undefined);
  assert.equal(parsedLegacy.questions[0].level, 'nhan_biet');
  assert.equal(parsedLegacy.questions[1].level, 'thong_hieu');
  // Khi câu không ghi "Bài:", chuẩn hóa lấy từ tên đề kiểm tra
  const normFromExamTitle = normalizeLessonByCurriculum(parsedLegacy.questions[0].lesson, 9, 'Kiểm tra 15p Bài 7. Căn bậc hai và căn thức bậc hai');
  assert.equal(normFromExamTitle.lessonKey, '9:bai_7');

  const excelParsed = parseExamExcelRows([
    ['Loại câu', 'Nội dung', 'A', 'B', 'C', 'D', 'Đáp án', 'Lời giải', 'Bài', 'Mức độ'],
    ['Trắc nghiệm', 'Căn bậc hai số học của 25 là:', '5', '-5', '25', '625', 'A', '', 'Bài 7. Căn bậc hai và căn thức bậc hai', 'NB'],
    ['Trả lời ngắn', 'Rút gọn $\\sqrt{(2-\\sqrt{5})^2} - \\sqrt{5}$', '', '', '', '', '-2', '', 'Bài 9', 'VD'],
  ]);
  assert.equal(excelParsed.errors.length, 0);
  assert.equal(excelParsed.questions[0].lesson, 'Bài 7. Căn bậc hai và căn thức bậc hai');
  assert.equal(excelParsed.questions[0].level, 'nhan_biet');
  assert.equal(excelParsed.questions[1].lesson, 'Bài 9');
  assert.equal(excelParsed.questions[1].level, 'van_dung');

  // Kiểm tra ngưỡng xếp mức (<5 câu = Chưa đủ dữ liệu)
  assert.equal(classifyMasteryLevel(4, 4).masteryLevel, 'chua_du_du_lieu');
  assert.equal(classifyMasteryLevel(2, 5).masteryLevel, 'can_cung_co');
  assert.equal(classifyMasteryLevel(3, 5).masteryLevel, 'dang_tien_bo');
  assert.equal(classifyMasteryLevel(4, 5).masteryLevel, 'vung');

  // 3) Chuỗi ngày học tính đúng qua nửa đêm giờ Việt Nam (UTC+7)
  // 2026-12-09 23:50:00+07:00 = 2026-12-09T16:50:00Z
  // 2026-12-10 00:10:00+07:00 = 2026-12-09T17:10:00Z (cùng ngày UTC, nhưng đã sang ngày mới ở Việt Nam!)
  const crossMidnightVN = computeStudyStreakVN({
    activityLog: [
      { event_type: 'chat_question', created_at: '2026-12-09T16:50:00.000Z' },
      { event_type: 'quiz_attempt', created_at: '2026-12-09T17:10:00.000Z' },
    ],
    weeklyGoal: 3,
    nowMs: Date.parse('2026-12-09T18:00:00.000Z'), // 01:00 sáng ngày 10/12 giờ VN
  });
  assert.equal(crossMidnightVN.streakDays, 2, 'Phải tính là 2 ngày liên tiếp qua nửa đêm UTC+7');
  assert.equal(crossMidnightVN.studiedToday, true);
  assert.equal(crossMidnightVN.daysThisWeek, 2);

  // Cùng ngày giờ Việt Nam (06:00 sáng = 23:00Z hôm trước và 08:00 sáng = 01:00Z hôm sau) -> chỉ tính 1 ngày!
  const sameDayVN = computeStudyStreakVN({
    activityLog: [
      { event_type: 'chat_question', created_at: '2026-12-09T23:00:00.000Z' }, // 06:00 sáng 10/12 VN
      { event_type: 'grade_image', created_at: '2026-12-10T01:00:00.000Z' },   // 08:00 sáng 10/12 VN
    ],
    weeklyGoal: 2,
    nowMs: Date.parse('2026-12-10T03:00:00.000Z'), // 10:00 sáng 10/12 VN
  });
  assert.equal(sameDayVN.streakDays, 1, 'Khác ngày UTC nhưng cùng ngày Việt Nam phải tính 1 ngày');
  assert.equal(sameDayVN.daysThisWeek, 1);

  // Ôn giãn cách (> 7 ngày chưa ôn lại)
  const nowRef = Date.now();
  const spacedRecs = buildDailyStudyRecommendations({
    lessons: [{
      lessonKey: '9:bai_1',
      grade: 9,
      lessonNo: 1,
      chapterNo: 1,
      titleVi: 'Bài 1. Khái niệm phương trình và hệ hai phương trình bậc nhất hai ẩn',
      titleEn: 'Lesson 1. Linear equations and systems',
      focusHintVi: 'hệ phương trình',
      focusHintEn: 'linear systems',
      totalQuestions: 6,
      correctQuestions: 5,
      accuracyPct: 83,
      masteryLevel: 'vung',
      lastAttemptAtMs: nowRef - 9 * 24 * 3600 * 1000,
    }],
    grade: 9,
    studentClass: '9/5',
    nowMs: nowRef,
  });
  assert.equal(spacedRecs[0].type, 'spaced_review');

  // 4) Tích hợp E2E với 3 học sinh giả lập (Yếu 3/8, Trung bình 5/8, Giỏi 7/8) + Bảo mật 403 + Ma trận lớp của Giáo viên
  const tag = Date.now().toString().slice(-5);
  const cls = '9/5';
  const rWeak = await registerStudent({ fullName: `Lê Yếu ${tag}`, className: cls, password: 'pw123456', approved: true });
  const rMid = await registerStudent({ fullName: `Phạm Trung ${tag}`, className: cls, password: 'pw123456', approved: true });
  const rStrong = await registerStudent({ fullName: `Đặng Giỏi ${tag}`, className: cls, password: 'pw123456', approved: true });
  assert.ok(rWeak.ok && rMid.ok && rStrong.ok);

  const lWeak = await loginStudent({ fullName: `Lê Yếu ${tag}`, className: cls, password: 'pw123456' });
  const lMid = await loginStudent({ fullName: `Phạm Trung ${tag}`, className: cls, password: 'pw123456' });
  const lStrong = await loginStudent({ fullName: `Đặng Giỏi ${tag}`, className: cls, password: 'pw123456' });
  const adm = await loginAdmin({ email: 'admin', password: process.env.ADMIN_PASSWORD || 'hiepphuoc2026' });

  // Giáo viên đăng bài giảng Phần 1 cho Bài 9, Bài 10 và đề Làm thử 8 câu cho Bài 9 (3 NB, 3 TH, 2 VD)
  const lecB9 = await createLecture({
    title: 'Bài 9. Biến đổi đơn giản và rút gọn biểu thức chứa căn thức bậc hai',
    grade: '9',
    content: 'Kiến thức trục căn thức ở mẫu: $\\frac{1}{\\sqrt{a} - \\sqrt{b}}$.',
  });
  const lecB10 = await createLecture({
    title: 'Bài 10. Căn bậc ba và căn thức bậc ba',
    grade: '9',
    content: 'Định nghĩa $\\sqrt[3]{a} = x \\Leftrightarrow x^3 = a$.',
  });

  const eightQs = [
    { id: 'q1', type: 'short_answer', level: 'NB', lesson: 'Bài 9', prompt: 'Q1', correctAnswer: '1' },
    { id: 'q2', type: 'short_answer', level: 'NB', lesson: 'Bài 9', prompt: 'Q2', correctAnswer: '2' },
    { id: 'q3', type: 'short_answer', level: 'NB', lesson: 'Bài 9', prompt: 'Q3', correctAnswer: '3' },
    { id: 'q4', type: 'short_answer', level: 'TH', lesson: 'Bài 9', prompt: 'Q4', correctAnswer: '4' },
    { id: 'q5', type: 'short_answer', level: 'TH', lesson: 'Bài 9', prompt: 'Q5', correctAnswer: '5' },
    { id: 'q6', type: 'short_answer', level: 'TH', lesson: 'Bài 9', prompt: 'Q6', correctAnswer: '6' },
    { id: 'q7', type: 'short_answer', level: 'VD', lesson: 'Bài 9', prompt: 'Q7', correctAnswer: '7' },
    { id: 'q8', type: 'short_answer', level: 'VD', lesson: 'Bài 9', prompt: 'Q8', correctAnswer: '8' },
  ];
  const createdExam = await createExam({
    title: 'Đề Làm thử Bài 9. Rút gọn biểu thức chứa căn',
    grade: 9,
    examMode: 'practice',
    durationMinutes: 20,
    assignedClasses: [cls],
    questions: eightQs,
  });
  assert.equal(createdExam.ok, true);

  const srv = await new Promise((resolve) => {
    const s = server.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = srv.address().port;

  const apiCall = (method, urlPath, bodyObj = null, headers = {}) =>
    new Promise((resolve, reject) => {
      const payload = bodyObj ? JSON.stringify(bodyObj) : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: urlPath,
          method,
          headers: {
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
            ...headers,
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let data = null;
            try { data = raw ? JSON.parse(raw) : null; } catch { data = { raw }; }
            resolve({ status: res.statusCode, data });
          });
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  try {
    // Yếu: đúng 3/8 (38%) -> Cần củng cố
    const aWeak = await startExamAttempt({ examId: createdExam.exam.id, studentId: rWeak.profile.id, studentName: rWeak.profile.full_name, className: cls });
    await submitExamAttempt({
      attemptId: aWeak.attempt.attemptId,
      studentId: rWeak.profile.id,
      answers: { q1: '1', q2: '2', q3: '0', q4: '4', q5: '0', q6: '0', q7: '0', q8: '0' },
    });

    // Trung bình: đúng 5/8 (63%) -> Đang tiến bộ
    const aMid = await startExamAttempt({ examId: createdExam.exam.id, studentId: rMid.profile.id, studentName: rMid.profile.full_name, className: cls });
    await submitExamAttempt({
      attemptId: aMid.attempt.attemptId,
      studentId: rMid.profile.id,
      answers: { q1: '1', q2: '2', q3: '3', q4: '4', q5: '5', q6: '0', q7: '0', q8: '0' },
    });

    // Giỏi: đúng 7/8 (88%) -> Vững
    const aStrong = await startExamAttempt({ examId: createdExam.exam.id, studentId: rStrong.profile.id, studentName: rStrong.profile.full_name, className: cls });
    await submitExamAttempt({
      attemptId: aStrong.attempt.attemptId,
      studentId: rStrong.profile.id,
      answers: { q1: '1', q2: '2', q3: '3', q4: '4', q5: '5', q6: '6', q7: '7', q8: '0' },
    });

    const mWeak = await apiCall('GET', '/api/student/mastery', null, { Authorization: `Bearer ${lWeak.token}` });
    const mMid = await apiCall('GET', '/api/student/mastery', null, { Authorization: `Bearer ${lMid.token}` });
    const mStrong = await apiCall('GET', '/api/student/mastery', null, { Authorization: `Bearer ${lStrong.token}` });

    assert.equal(mWeak.status, 200);
    assert.equal(mMid.status, 200);
    assert.equal(mStrong.status, 200);

    const b9Weak = mWeak.data.lessons.find((l) => l.lessonKey === '9:bai_9');
    const b9Mid = mMid.data.lessons.find((l) => l.lessonKey === '9:bai_9');
    const b9Strong = mStrong.data.lessons.find((l) => l.lessonKey === '9:bai_9');

    assert.equal(b9Weak.correctQuestions, 3);
    assert.equal(b9Weak.totalQuestions, 8);
    assert.equal(b9Weak.accuracyPct, 38);
    assert.equal(b9Weak.masteryLevel, 'can_cung_co');
    assert.equal(b9Weak.byLevel.NB.correct, 2);
    assert.equal(b9Weak.byLevel.TH.correct, 1);
    assert.equal(b9Weak.byLevel.VD.correct, 0);

    assert.equal(b9Mid.correctQuestions, 5);
    assert.equal(b9Mid.accuracyPct, 63);
    assert.equal(b9Mid.masteryLevel, 'dang_tien_bo');

    assert.equal(b9Strong.correctQuestions, 7);
    assert.equal(b9Strong.accuracyPct, 88);
    assert.equal(b9Strong.masteryLevel, 'vung');

    // Gợi ý của 3 em hoàn toàn khác nhau và chỉ dẫn tới tài liệu giáo viên đã đăng
    const recWeak = mWeak.data.recommendations[0];
    const recMid = mMid.data.recommendations[0];
    const recsStrong = mStrong.data.recommendations;

    assert.equal(recWeak.type, 'reinforce');
    assert.equal(recWeak.remindTutorMode, true);
    assert.match(recWeak.reasonVi, /3\/8 câu/);
    assert.ok(recWeak.resources.some((r) => r.kind === 'lecture' && r.id === lecB9.lecture.id));
    assert.ok(recWeak.resources.some((r) => r.kind === 'practice_exam' && r.id === createdExam.exam.id));

    assert.equal(recMid.type, 'improve');
    assert.deepEqual(recMid.targetLevels, ['TH', 'VD']);
    assert.match(recMid.reasonVi, /5\/8 câu/);
    assert.ok(recMid.resources.some((r) => r.id === createdExam.exam.id));

    assert.equal(recsStrong[0].type, 'challenge_vd');
    assert.ok(recsStrong.some((r) => r.type === 'next_lesson' && r.lessonKey === '9:bai_10' && r.resources.some((res) => res.id === lecB10.lecture.id)));

    // Đặt mục tiêu tuần 5 buổi thành công, giá trị sai (4) bị từ chối 400
    const goalOk = await apiCall('POST', '/api/student/weekly-goal', { weekly_goal: 5 }, { Authorization: `Bearer ${lWeak.token}` });
    assert.equal(goalOk.status, 200);
    assert.equal(goalOk.data.weeklyGoal, 5);
    const goalBad = await apiCall('POST', '/api/student/weekly-goal', { weekly_goal: 4 }, { Authorization: `Bearer ${lWeak.token}` });
    assert.equal(goalBad.status, 400);

    // Bảo mật: Học sinh KHÔNG xem được dữ liệu của bạn khác (403) và KHÔNG gọi được API quản trị (403)
    const spyPeer = await apiCall('GET', `/api/student/mastery?student_id=${encodeURIComponent(rStrong.profile.id)}`, null, {
      Authorization: `Bearer ${lWeak.token}`,
    });
    assert.equal(spyPeer.status, 403);

    const spyAdmin = await apiCall('GET', `/api/admin/mastery?class=${encodeURIComponent(cls)}`, null, {
      Authorization: `Bearer ${lWeak.token}`,
    });
    assert.equal(spyAdmin.status, 403);

    // Giáo viên xem ma trận cả lớp 9/5 và lọc nhanh "những em cần hỗ trợ"
    const admMatrix = await apiCall('GET', `/api/admin/mastery?class=${encodeURIComponent(cls)}`, null, {
      Authorization: `Bearer ${adm.token}`,
    });
    assert.equal(admMatrix.status, 200);
    assert.equal(admMatrix.data.ok, true);
    assert.ok(admMatrix.data.lessons.some((l) => l.lessonKey === '9:bai_9'));
    const rowWeak = admMatrix.data.students.find((s) => s.id === rWeak.profile.id);
    const rowMid = admMatrix.data.students.find((s) => s.id === rMid.profile.id);
    const rowStrong = admMatrix.data.students.find((s) => s.id === rStrong.profile.id);
    assert.equal(rowWeak.needsSupport, true);
    assert.equal(rowMid.needsSupport, false);
    assert.equal(rowStrong.needsSupport, false);

    const admSupportOnly = await apiCall('GET', `/api/admin/mastery?class=${encodeURIComponent(cls)}&need_support=1`, null, {
      Authorization: `Bearer ${adm.token}`,
    });
    assert.equal(admSupportOnly.status, 200);
    assert.ok(admSupportOnly.data.students.some((s) => s.id === rWeak.profile.id));
    assert.equal(admSupportOnly.data.students.some((s) => s.id === rStrong.profile.id), false);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    await deleteExamById(createdExam.exam.id);
    await deleteLecture(lecB9.lecture.id);
    await deleteLecture(lecB10.lecture.id);
    await adminDeleteStudent(rWeak.profile.id);
    await adminDeleteStudent(rMid.profile.id);
    await adminDeleteStudent(rStrong.profile.id);
  }
});
