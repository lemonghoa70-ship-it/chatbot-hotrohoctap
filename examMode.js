/**
 * Chế độ "Làm bài kiểm tra" chống gian lận:
 * - Đáp án chỉ lưu ở máy chủ; máy chủ chấm điểm.
 * - Đảo thứ tự câu hỏi & phương án theo seed lưu cùng bài làm.
 * - Ghi giờ bắt đầu, thời gian làm, tự nộp khi hết giờ, tải lại trang không cộng thêm giờ.
 * - Hỗ trợ "chỉ làm 1 lần" cho từng đề.
 * - Ghi số lần rời trang và gắn cờ "Cần xem lại" (làm quá nhanh, rời >= 3 lần, hoặc 2 bài sai giống hệt nhau).
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let memExamsStore = null;
let memAttemptsStore = null;

function getStorePath(filename) {
  const localDir = path.join(__dirname, 'data');
  try {
    if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
    return path.join(localDir, filename);
  } catch {
    return `/tmp/trogiang_${filename}`;
  }
}

function readExamsStore() {
  if (memExamsStore) return memExamsStore;
  const p = getStorePath('exams_store.json');
  try {
    if (fs.existsSync(p)) {
      memExamsStore = JSON.parse(fs.readFileSync(p, 'utf8'));
      return memExamsStore;
    }
  } catch {}
  memExamsStore = [];
  return memExamsStore;
}

function writeExamsStore(list) {
  memExamsStore = list;
  try {
    fs.writeFileSync(getStorePath('exams_store.json'), JSON.stringify(list, null, 2), 'utf8');
  } catch {}
}

function readAttemptsStore() {
  if (memAttemptsStore) return memAttemptsStore;
  const p = getStorePath('exam_attempts.json');
  try {
    if (fs.existsSync(p)) {
      memAttemptsStore = JSON.parse(fs.readFileSync(p, 'utf8'));
      return memAttemptsStore;
    }
  } catch {}
  memAttemptsStore = [];
  return memAttemptsStore;
}

function writeAttemptsStore(list) {
  memAttemptsStore = list;
  try {
    fs.writeFileSync(getStorePath('exam_attempts.json'), JSON.stringify(list, null, 2), 'utf8');
  } catch {}
}

/**
 * Bộ sinh số giả ngẫu nhiên xác định theo seed (Mulberry32).
 */
function mulberry32(seedNum) {
  let a = seedNum >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffleIndices(length, seedNum) {
  const arr = Array.from({ length }, (_, i) => i);
  const rand = mulberry32(seedNum);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function buildShuffledMapping(exam, seedNum) {
  const qCount = (exam.questions || []).length;
  const questionOrder = seededShuffleIndices(qCount, seedNum);
  const optionOrders = {};
  for (let qi = 0; qi < qCount; qi++) {
    const optCount = (exam.questions[qi]?.options || []).length;
    optionOrders[qi] = seededShuffleIndices(optCount, (seedNum + (qi + 1) * 7919) >>> 0);
  }
  return { questionOrder, optionOrders };
}

/**
 * Tạo đề kiểm tra mới (đáp án chỉ lưu trên máy chủ).
 */
export function createExam({
  title,
  grade = 9,
  durationMinutes = 15,
  singleAttempt = false,
  questions = [],
}) {
  const cleanTitle = String(title || '').trim();
  const cleanGrade = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : 9;
  const cleanDuration = Math.max(1, Math.min(180, Number(durationMinutes) || 15));
  if (!cleanTitle || !Array.isArray(questions) || questions.length === 0) {
    return { ok: false, status: 400, message: 'Thiếu tiêu đề hoặc danh sách câu hỏi.' };
  }

  const normalizedQuestions = questions.map((q, idx) => ({
    id: String(q.id || `q_${idx + 1}`),
    prompt: String(q.prompt || q.question || '').trim(),
    options: Array.isArray(q.options) ? q.options.map((o) => String(o)) : [],
    correctIndex: Number(q.correctIndex ?? 0),
    explanation: String(q.explanation || ''),
  }));

  const exam = {
    id: 'exam_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
    title: cleanTitle,
    grade: cleanGrade,
    durationMinutes: cleanDuration,
    singleAttempt: Boolean(singleAttempt),
    questions: normalizedQuestions,
    createdAt: new Date().toISOString(),
  };

  const list = readExamsStore();
  list.unshift(exam);
  writeExamsStore(list);
  return { ok: true, exam: sanitizeExamMeta(exam) };
}

export function sanitizeExamMeta(exam) {
  return {
    id: exam.id,
    title: exam.title,
    grade: exam.grade,
    durationMinutes: exam.durationMinutes,
    singleAttempt: Boolean(exam.singleAttempt),
    questionCount: (exam.questions || []).length,
    createdAt: exam.createdAt,
  };
}

export function listExamsForClient(grade = null) {
  const list = readExamsStore();
  const filtered = grade ? list.filter((e) => Number(e.grade) === Number(grade)) : list;
  return filtered.map(sanitizeExamMeta);
}

export function getExamMetaById(examId) {
  const exam = readExamsStore().find((e) => e.id === examId);
  return exam ? sanitizeExamMeta(exam) : null;
}

export function deleteExamById(examId) {
  const list = readExamsStore().filter((e) => e.id !== examId);
  writeExamsStore(list);
  return { ok: true };
}

function buildStudentExamView(exam, attempt) {
  const { questionOrder, optionOrders } = buildShuffledMapping(exam, attempt.seed);
  const questions = questionOrder.map((origQi, displayIdx) => {
    const q = exam.questions[origQi];
    const optOrder = optionOrders[origQi] || [];
    return {
      displayIndex: displayIdx,
      qId: q.id,
      prompt: q.prompt,
      // TUYỆT ĐỐI KHÔNG gửi correctIndex hay explanation xuống trình duyệt
      options: optOrder.map((origOi, displayOi) => ({
        displayOptionIndex: displayOi,
        label: q.options[origOi],
      })),
    };
  });

  const now = Date.now();
  const remainingSeconds = Math.max(0, Math.floor((attempt.expiresAt - now) / 1000));

  return {
    attemptId: attempt.id,
    examId: exam.id,
    examTitle: exam.title,
    grade: exam.grade,
    durationMinutes: exam.durationMinutes,
    singleAttempt: Boolean(exam.singleAttempt),
    startedAt: attempt.startedAt,
    expiresAt: attempt.expiresAt,
    remainingSeconds,
    leaveCount: attempt.leaveCount || 0,
    seed: attempt.seed,
    questions,
  };
}

/**
 * Bắt đầu hoặc khôi phục bài làm đang dở (tải lại trang không cộng thêm giờ).
 */
export function startExamAttempt({ examId, studentId, studentName = '', className = '', nowMs = Date.now() }) {
  const exam = readExamsStore().find((e) => e.id === examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  if (!studentId) return { ok: false, status: 401, message: 'Vui lòng đăng nhập để làm bài kiểm tra.' };

  const attempts = readAttemptsStore();

  // Kiểm tra bài làm đang dở -> khôi phục nguyên giờ cũ & seed cũ
  const active = attempts.find(
    (a) => a.examId === examId && a.studentId === studentId && a.status === 'in_progress'
  );
  if (active) {
    if (nowMs >= active.expiresAt) {
      const graded = submitExamAttempt({
        attemptId: active.id,
        studentId,
        answers: active.answers || {},
        autoSubmitted: true,
        nowMs: active.expiresAt,
      });
      return { ok: true, expiredAndSubmitted: true, result: graded.result };
    }
    return { ok: true, resumed: true, attempt: buildStudentExamView(exam, active) };
  }

  // Kiểm tra "chỉ làm 1 lần"
  if (exam.singleAttempt) {
    const alreadySubmitted = attempts.find(
      (a) => a.examId === examId && a.studentId === studentId && a.status === 'submitted'
    );
    if (alreadySubmitted) {
      return {
        ok: false,
        status: 409,
        code: 'SINGLE_ATTEMPT_USED',
        message: 'Đề kiểm tra này chỉ cho phép làm 1 lần, em đã nộp bài rồi.',
      };
    }
  }

  const seed = crypto.randomInt(1, 0x7fffffff);
  const attempt = {
    id: 'att_' + nowMs + '_' + Math.floor(Math.random() * 10000),
    examId,
    studentId,
    studentName: String(studentName || '').trim(),
    className: String(className || '').trim(),
    seed,
    startedAt: nowMs,
    expiresAt: nowMs + exam.durationMinutes * 60 * 1000,
    submittedAt: null,
    durationSeconds: 0,
    leaveCount: 0,
    answers: {},
    status: 'in_progress',
    score: 0,
    total: exam.questions.length,
    wrongSignature: '',
    autoSubmitted: false,
  };

  attempts.unshift(attempt);
  writeAttemptsStore(attempts);
  return { ok: true, resumed: false, attempt: buildStudentExamView(exam, attempt) };
}

/**
 * Kiểm tra học sinh có đang làm bài kiểm tra chưa nộp hay không (dùng để khóa AI).
 * Nếu bài đã hết giờ, tự động nộp luôn để không khóa oan sau khi hết giờ.
 */
export function getActiveExamAttemptForStudent(studentId, nowMs = Date.now()) {
  if (!studentId) return null;
  const attempts = readAttemptsStore();
  const active = attempts.find((a) => a.studentId === studentId && a.status === 'in_progress');
  if (!active) return null;
  if (nowMs >= active.expiresAt) {
    submitExamAttempt({
      attemptId: active.id,
      studentId,
      answers: active.answers || {},
      autoSubmitted: true,
      nowMs: active.expiresAt,
    });
    return null;
  }
  const exam = readExamsStore().find((e) => e.id === active.examId);
  if (!exam) return null;
  return buildStudentExamView(exam, active);
}

/**
 * Ghi nhận 1 lần rời trang (visibilitychange/blur).
 */
export function recordExamLeave({ attemptId, studentId }) {
  const attempts = readAttemptsStore();
  const attempt = attempts.find((a) => a.id === attemptId && (!studentId || a.studentId === studentId));
  if (!attempt || attempt.status !== 'in_progress') {
    return { ok: false, status: 404, message: 'Không tìm thấy bài làm đang mở.' };
  }
  attempt.leaveCount = (attempt.leaveCount || 0) + 1;
  writeAttemptsStore(attempts);
  return { ok: true, leaveCount: attempt.leaveCount };
}

/**
 * Nộp bài và chấm điểm trên máy chủ.
 */
export function submitExamAttempt({ attemptId, studentId, answers = {}, autoSubmitted = false, nowMs = Date.now() }) {
  const attempts = readAttemptsStore();
  const attempt = attempts.find((a) => a.id === attemptId && (!studentId || a.studentId === studentId));
  if (!attempt) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };

  const exam = readExamsStore().find((e) => e.id === attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };

  if (attempt.status === 'submitted') {
    return {
      ok: true,
      alreadySubmitted: true,
      result: {
        attemptId: attempt.id,
        examId: exam.id,
        examTitle: exam.title,
        score: attempt.score,
        total: attempt.total,
        durationSeconds: attempt.durationSeconds,
        leaveCount: attempt.leaveCount,
        autoSubmitted: attempt.autoSubmitted,
      },
    };
  }

  const maxSec = exam.durationMinutes * 60;
  const effectiveNow = Math.min(nowMs, attempt.expiresAt);
  const durationSeconds = Math.max(1, Math.min(maxSec, Math.round((effectiveNow - attempt.startedAt) / 1000)));
  const isExpired = nowMs >= attempt.expiresAt;

  const { questionOrder, optionOrders } = buildShuffledMapping(exam, attempt.seed);
  let correctCount = 0;
  const wrongPairs = [];
  const review = [];

  for (let displayQi = 0; displayQi < questionOrder.length; displayQi++) {
    const origQi = questionOrder[displayQi];
    const q = exam.questions[origQi];
    const optOrder = optionOrders[origQi] || [];

    const rawChosen = answers[q.id] ?? answers[String(displayQi)];
    const chosenDisplayIdx = rawChosen === undefined || rawChosen === null || rawChosen === '' ? null : Number(rawChosen);
    const chosenOrigIdx =
      chosenDisplayIdx !== null && Number.isInteger(chosenDisplayIdx) && chosenDisplayIdx >= 0 && chosenDisplayIdx < optOrder.length
        ? optOrder[chosenDisplayIdx]
        : null;

    const isCorrect = chosenOrigIdx !== null && chosenOrigIdx === q.correctIndex;
    if (isCorrect) {
      correctCount += 1;
    } else {
      wrongPairs.push(`${q.id}:${chosenOrigIdx === null ? 'none' : chosenOrigIdx}`);
    }

    review.push({
      qId: q.id,
      prompt: q.prompt,
      chosenOption: chosenOrigIdx !== null ? q.options[chosenOrigIdx] : null,
      correctOption: q.options[q.correctIndex],
      isCorrect,
      explanation: q.explanation || '',
    });
  }

  attempt.answers = answers;
  attempt.submittedAt = nowMs;
  attempt.durationSeconds = durationSeconds;
  attempt.score = correctCount;
  attempt.total = exam.questions.length;
  attempt.wrongSignature = wrongPairs.sort().join('|');
  attempt.status = 'submitted';
  attempt.autoSubmitted = Boolean(autoSubmitted || isExpired);

  writeAttemptsStore(attempts);

  return {
    ok: true,
    result: {
      attemptId: attempt.id,
      examId: exam.id,
      examTitle: exam.title,
      score: attempt.score,
      total: attempt.total,
      durationSeconds: attempt.durationSeconds,
      leaveCount: attempt.leaveCount || 0,
      autoSubmitted: attempt.autoSubmitted,
      review,
    },
  };
}

/**
 * Báo cáo bài kiểm tra cho trang quản trị kèm cờ "Cần xem lại":
 * - Làm quá nhanh (< max(15s, số_câu * 5s))
 * - Rời trang >= 3 lần
 * - Hai bài khác học sinh có chuỗi đáp án sai giống hệt nhau
 */
export function getAdminExamAttemptsReport() {
  const exams = readExamsStore();
  const examMap = new Map(exams.map((e) => [e.id, e]));
  const submitted = readAttemptsStore().filter((a) => a.status === 'submitted');

  // Đếm các chữ ký đáp án sai xuất hiện ở >= 2 học sinh khác nhau trong cùng đề
  const sigUsersMap = new Map();
  for (const a of submitted) {
    if (!a.wrongSignature) continue;
    const key = `${a.examId}::${a.wrongSignature}`;
    if (!sigUsersMap.has(key)) sigUsersMap.set(key, new Set());
    sigUsersMap.get(key).add(a.studentId);
  }

  return submitted.map((a) => {
    const exam = examMap.get(a.examId);
    const qCount = exam ? exam.questions.length : (a.total || 1);
    const tooFastThreshold = Math.max(15, qCount * 5);
    const reasons = [];

    if ((a.durationSeconds || 0) < tooFastThreshold) {
      reasons.push(`Làm quá nhanh (${a.durationSeconds}s < ${tooFastThreshold}s)`);
    }
    if ((a.leaveCount || 0) >= 3) {
      reasons.push(`Rời trang ${a.leaveCount} lần`);
    }
    if (a.wrongSignature) {
      const key = `${a.examId}::${a.wrongSignature}`;
      const users = sigUsersMap.get(key);
      if (users && users.size >= 2) {
        reasons.push('Chuỗi đáp án sai giống hệt bài khác');
      }
    }

    return {
      attemptId: a.id,
      examId: a.examId,
      examTitle: exam?.title || a.examId,
      studentId: a.studentId,
      studentName: a.studentName || 'Học sinh',
      className: a.className || '—',
      score: a.score,
      total: a.total,
      durationSeconds: a.durationSeconds,
      leaveCount: a.leaveCount || 0,
      autoSubmitted: Boolean(a.autoSubmitted),
      submittedAt: a.submittedAt,
      needsReview: reasons.length > 0,
      reviewReasons: reasons,
    };
  });
}
