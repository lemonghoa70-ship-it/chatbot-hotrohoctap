import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeVietnameseName,
  getSecurityStatus,
  registerStudent,
  loginStudent,
  syncUserCloudData,
  getClassActivityStats,
  adminUpdateStudent,
  adminDeleteStudent,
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
} from '../server.js';
import {
  GRADE_SCOPE,
  buildGradeScopePrompt,
  checkGradeGuard,
  runWithGradeGuard,
} from '../gradeScope.js';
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

test('17. Grade 6 scope: 3x + 5 = 20 uses arithmetic rule and forbids equations', () => {
  const { systemInstructionText } = buildChatPromptPayload({
    message: 'Tìm x biết 3x + 5 = 20',
    grade: 'Toán 6',
    mode: 'tutor',
  });
  assert.match(systemInstructionText, /Học sinh đang học lớp 6/i);
  assert.match(systemInstructionText, /KHÔNG lập phương trình/i);
  assert.match(systemInstructionText, /Tuyệt đối không dùng:.*phương trình/i);
});

test('18. Grade 6 scope: căn bậc hai của 16 warns Grade 7 and forbids sqrt', () => {
  const { systemInstructionText, gradeCheck } = buildChatPromptPayload({
    message: 'Tính căn bậc hai của 16',
    grade: 'Toán 6',
    mode: 'tutor',
  });
  assert.equal(gradeCheck.isHigher, true);
  assert.equal(gradeCheck.requiredGrade, 7);
  assert.match(systemInstructionText, /Nội dung này em sẽ học ở lớp X, chương Y/i);
  assert.match(systemInstructionText, /căn bậc hai \(Lớp 7/i);
});

test('19. Grade 7 scope: chia tiền 2:3:5 allows tỉ lệ thức & dãy tỉ số bằng nhau, forbids phương trình bậc nhất', () => {
  const prompt = buildGradeScopePrompt({ grade: 7, mode: 'tutor' });
  assert.match(prompt, /tỉ lệ thức, dãy tỉ số bằng nhau/i);
  assert.match(prompt, /KHÔNG lập phương trình kiểu lớp 8/i);
  assert.match(prompt, /Tuyệt đối không dùng:.*phương trình bậc nhất một ẩn \(Lớp 8/i);
});

test('20. Grade 7 scope: cạnh huyền 3, 4 forbids Pythagore (Lớp 8)', () => {
  const prompt = buildGradeScopePrompt({ grade: 'Toán 7', mode: 'tutor' });
  assert.match(prompt, /Tuyệt đối không dùng:.*định lí Pythagore \(Lớp 8/i);
  const guard = checkGradeGuard({
    grade: 7,
    studentQuestion: 'Tam giác vuông có hai cạnh góc vuông 3 và 4, tính cạnh huyền',
    reply: 'Áp dụng định lí Pythagore ta có c² = 3² + 4² = 25 nên c = 5.',
  });
  assert.equal(guard.violated, true);
  assert.ok(guard.violations.some((v) => /Pythagore/i.test(v)));
});

test('21. Grade 8 scope: x² - 5x + 6 = 0 allows nhân tử, forbids Δ and Vi-ét (Lớp 9)', () => {
  const prompt = buildGradeScopePrompt({ grade: 8, mode: 'quick' });
  assert.match(prompt, /phân tích đa thức thành nhân tử/i);
  assert.match(prompt, /Tuyệt đối không dùng:.*công thức nghiệm Δ, hệ thức Vi-ét \(Lớp 9/i);
  const guard = checkGradeGuard({
    grade: 8,
    studentQuestion: 'Giải x² - 5x + 6 = 0',
    reply: 'Tính biệt thức \\Delta = (-5)^2 - 4(1)(6) = 1 > 0 rồi dùng hệ thức Vi-ét.',
  });
  assert.equal(guard.violated, true);
});

test('22. Grade 8 scope: bài toán 2 ẩn forbids hệ hai phương trình (Lớp 9)', () => {
  const prompt = buildGradeScopePrompt({ grade: 'Toán 8', mode: 'tutor' });
  assert.match(prompt, /giải bài toán bằng cách lập phương trình bậc nhất một ẩn \(1 ẩn\)/i);
  assert.match(prompt, /Tuyệt đối không dùng:.*hệ hai phương trình bậc nhất hai ẩn \(Lớp 9/i);
});

test('23. Grade 9 scope: x² - 5x + 6 = 0 allows Δ & Vi-ét, forbids THPT terms', () => {
  const prompt = buildGradeScopePrompt({ grade: 9, mode: 'quick' });
  assert.match(prompt, /công thức nghiệm Δ, hệ thức Vi-ét/i);
  assert.match(prompt, /Tuyệt đối không dùng:.*đạo hàm/i);
  assert.ok(GRADE_SCOPE[9].allowed.some((a) => /Vi-ét/.test(a)));
  const okGuard = checkGradeGuard({
    grade: 9,
    studentQuestion: 'Giải x² - 5x + 6 = 0',
    reply: 'Ta có Δ = 25 - 24 = 1 > 0, phương trình có hai nghiệm x1 = 2, x2 = 3.',
  });
  assert.equal(okGuard.violated, false);
});

test('24. runWithGradeGuard detects Pythagore in Grade 7, retries once, and logs if still violated', async () => {
  let calls = 0;
  const fixedOutcome = await runWithGradeGuard({
    grade: 7,
    studentQuestion: 'Tính cạnh tam giác vuông cạnh 3 và 4',
    generateFn: async (strictReminder) => {
      calls += 1;
      if (!strictReminder) {
        return 'Áp dụng định lí Pythagore ta tính được cạnh huyền bằng 5.';
      }
      return 'Nội dung này em sẽ học ở lớp 8, chương IX (Định lí Pythagore).';
    },
  });
  // Lần 2 vẫn nhắc "Định lí Pythagore" để giải thích chương trình -> kiểm tra case vẫn vi phạm hoặc case sạch:
  assert.equal(calls, 2);
  assert.equal(fixedOutcome.retried, true);

  let logged = null;
  const cleanRetry = await runWithGradeGuard({
    grade: 7,
    studentQuestion: 'Tính cạnh tam giác vuông',
    generateFn: async (strictReminder) =>
      strictReminder
        ? 'Nội dung này em sẽ học ở lớp 8, chương IX nhé.'
        : 'Dùng định lí Pythagore ta có kết quả.',
    onViolationLog: (info) => {
      logged = info;
    },
  });
  assert.equal(cleanRetry.retried, true);
  assert.equal(cleanRetry.violatedAfterRetry, false);
  assert.equal(logged, null);

  let logged2 = null;
  const stillBad = await runWithGradeGuard({
    grade: 7,
    studentQuestion: 'Tính cạnh tam giác vuông',
    generateFn: async () => 'Vẫn dùng định lí Pythagore ở đây.',
    onViolationLog: (info) => {
      logged2 = info;
    },
  });
  assert.equal(stillBad.retried, true);
  assert.equal(stillBad.violatedAfterRetry, true);
  assert.match(stillBad.text, /Cách giải này dùng kiến thức lớp trên/);
  assert.ok(logged2 && logged2.grade === 7);
});
