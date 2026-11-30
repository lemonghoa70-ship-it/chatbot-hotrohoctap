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
  adminUpdateStudent,
  adminDeleteStudent,
} from '../authStore.js';
import {
  listLectures,
  createLecture,
  deleteLecture,
  getContentStorageMode,
} from '../server.js';
import {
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

test('index.html main script parses cleanly without syntax errors', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scripts = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
  assert.ok(scripts.length > 0, 'Expected inline <script> in index.html');
  const mainJs = scripts[scripts.length - 1].replace(/^<script>|<\/script>$/g, '');
  assert.doesNotThrow(() => new Function(mainJs));
});
