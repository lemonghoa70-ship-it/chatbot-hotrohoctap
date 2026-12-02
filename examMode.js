/**
 * Chế độ "Làm bài kiểm tra" chống gian lận:
 * - Lưu trữ bền vững trên Supabase (bảng exams & exam_attempts) khi có SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
 *   (bắt buộc cho Vercel serverless), fallback sang file JSON cục bộ khi chạy dev/test offline.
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

function isSupabaseExamConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export function getExamStorageMode() {
  return isSupabaseExamConfigured() ? 'supabase' : 'local';
}

async function supaExamFetch(restPath, { method = 'GET', headers = {}, body } = {}) {
  const baseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  const resp = await fetch(`${baseUrl}${restPath}`, {
    method,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!resp.ok) {
    throw new Error(`Supabase exam error (${resp.status}): ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  }
  return data;
}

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

function mapExamRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    grade: Number(row.grade),
    durationMinutes: Number(row.duration_minutes ?? row.durationMinutes ?? 15),
    singleAttempt: Boolean(row.single_attempt ?? row.singleAttempt),
    questions: Array.isArray(row.questions) ? row.questions : [],
    createdAt: row.created_at || row.createdAt,
  };
}

function mapAttemptRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    examId: row.exam_id ?? row.examId,
    studentId: row.student_id ?? row.studentId,
    studentName: row.student_name ?? row.studentName ?? '',
    className: row.class_name ?? row.className ?? '',
    seed: Number(row.seed),
    startedAt: Number(row.started_at ?? row.startedAt),
    expiresAt: Number(row.expires_at ?? row.expiresAt),
    submittedAt: row.submitted_at != null ? Number(row.submitted_at) : (row.submittedAt ?? null),
    durationSeconds: Number(row.duration_seconds ?? row.durationSeconds ?? 0),
    leaveCount: Number(row.leave_count ?? row.leaveCount ?? 0),
    answers: row.answers || {},
    status: row.status,
    score: Number(row.score ?? 0),
    total: Number(row.total ?? 0),
    wrongSignature: row.wrong_signature ?? row.wrongSignature ?? '',
    autoSubmitted: Boolean(row.auto_submitted ?? row.autoSubmitted),
  };
}

async function dbListExams() {
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetch('/rest/v1/exams?select=*&order=created_at.desc');
    return Array.isArray(rows) ? rows.map(mapExamRow) : [];
  }
  return readExamsStore();
}

async function dbGetExamById(examId) {
  if (!examId) return null;
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetch(`/rest/v1/exams?id=eq.${encodeURIComponent(examId)}&select=*&limit=1`);
    return Array.isArray(rows) && rows[0] ? mapExamRow(rows[0]) : null;
  }
  return readExamsStore().find((e) => e.id === examId) || null;
}

async function dbSaveExam(exam) {
  if (isSupabaseExamConfigured()) {
    await supaExamFetch('/rest/v1/exams', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: {
        id: exam.id,
        title: exam.title,
        grade: exam.grade,
        duration_minutes: exam.durationMinutes,
        single_attempt: exam.singleAttempt,
        questions: exam.questions,
        created_at: exam.createdAt,
      },
    });
    return;
  }
  const list = readExamsStore();
  list.unshift(exam);
  writeExamsStore(list);
}

async function dbDeleteExam(examId) {
  if (isSupabaseExamConfigured()) {
    await supaExamFetch(`/rest/v1/exams?id=eq.${encodeURIComponent(examId)}`, { method: 'DELETE' });
    return;
  }
  writeExamsStore(readExamsStore().filter((e) => e.id !== examId));
}

async function dbFindAttemptById(attemptId) {
  if (!attemptId) return null;
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetch(`/rest/v1/exam_attempts?id=eq.${encodeURIComponent(attemptId)}&select=*&limit=1`);
    return Array.isArray(rows) && rows[0] ? mapAttemptRow(rows[0]) : null;
  }
  return readAttemptsStore().find((a) => a.id === attemptId) || null;
}

async function dbFindActiveAttempt(studentId, examId = null) {
  if (!studentId) return null;
  if (isSupabaseExamConfigured()) {
    let q = `/rest/v1/exam_attempts?student_id=eq.${encodeURIComponent(studentId)}&status=eq.in_progress&order=started_at.desc&limit=1`;
    if (examId) q += `&exam_id=eq.${encodeURIComponent(examId)}`;
    const rows = await supaExamFetch(q);
    return Array.isArray(rows) && rows[0] ? mapAttemptRow(rows[0]) : null;
  }
  return readAttemptsStore().find(
    (a) => a.studentId === studentId && a.status === 'in_progress' && (!examId || a.examId === examId)
  ) || null;
}

async function dbFindSubmittedAttempt(studentId, examId) {
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetch(
      `/rest/v1/exam_attempts?student_id=eq.${encodeURIComponent(studentId)}&exam_id=eq.${encodeURIComponent(examId)}&status=eq.submitted&limit=1`
    );
    return Array.isArray(rows) && rows[0] ? mapAttemptRow(rows[0]) : null;
  }
  return readAttemptsStore().find(
    (a) => a.studentId === studentId && a.examId === examId && a.status === 'submitted'
  ) || null;
}

async function dbInsertAttempt(attempt) {
  if (isSupabaseExamConfigured()) {
    await supaExamFetch('/rest/v1/exam_attempts', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: {
        id: attempt.id,
        exam_id: attempt.examId,
        student_id: attempt.studentId,
        student_name: attempt.studentName,
        class_name: attempt.className,
        seed: attempt.seed,
        started_at: attempt.startedAt,
        expires_at: attempt.expiresAt,
        submitted_at: attempt.submittedAt,
        duration_seconds: attempt.durationSeconds,
        leave_count: attempt.leaveCount,
        answers: attempt.answers,
        status: attempt.status,
        score: attempt.score,
        total: attempt.total,
        wrong_signature: attempt.wrongSignature,
        auto_submitted: attempt.autoSubmitted,
      },
    });
    return;
  }
  const attempts = readAttemptsStore();
  attempts.unshift(attempt);
  writeAttemptsStore(attempts);
}

async function dbUpdateAttempt(attemptId, patch) {
  if (isSupabaseExamConfigured()) {
    const supaPatch = {};
    if ('leaveCount' in patch) supaPatch.leave_count = patch.leaveCount;
    if ('answers' in patch) supaPatch.answers = patch.answers;
    if ('submittedAt' in patch) supaPatch.submitted_at = patch.submittedAt;
    if ('durationSeconds' in patch) supaPatch.duration_seconds = patch.durationSeconds;
    if ('score' in patch) supaPatch.score = patch.score;
    if ('total' in patch) supaPatch.total = patch.total;
    if ('wrongSignature' in patch) supaPatch.wrong_signature = patch.wrongSignature;
    if ('status' in patch) supaPatch.status = patch.status;
    if ('autoSubmitted' in patch) supaPatch.auto_submitted = patch.autoSubmitted;
    await supaExamFetch(`/rest/v1/exam_attempts?id=eq.${encodeURIComponent(attemptId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: supaPatch,
    });
    return;
  }
  const attempts = readAttemptsStore();
  const target = attempts.find((a) => a.id === attemptId);
  if (target) {
    Object.assign(target, patch);
    writeAttemptsStore(attempts);
  }
}

async function dbListSubmittedAttempts() {
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetch('/rest/v1/exam_attempts?status=eq.submitted&order=submitted_at.desc&select=*');
    return Array.isArray(rows) ? rows.map(mapAttemptRow) : [];
  }
  return readAttemptsStore().filter((a) => a.status === 'submitted');
}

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

export async function createExam({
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

  await dbSaveExam(exam);
  return { ok: true, exam: sanitizeExamMeta(exam) };
}

export async function listExamsForClient(grade = null) {
  const list = await dbListExams();
  const filtered = grade ? list.filter((e) => Number(e.grade) === Number(grade)) : list;
  return filtered.map(sanitizeExamMeta);
}

export async function getExamMetaById(examId) {
  const exam = await dbGetExamById(examId);
  return exam ? sanitizeExamMeta(exam) : null;
}

export async function deleteExamById(examId) {
  await dbDeleteExam(examId);
  return { ok: true };
}

function buildStudentExamView(exam, attempt, nowMs = Date.now()) {
  const { questionOrder, optionOrders } = buildShuffledMapping(exam, attempt.seed);
  const questions = questionOrder.map((origQi, displayIdx) => {
    const q = exam.questions[origQi];
    const optOrder = optionOrders[origQi] || [];
    return {
      displayIndex: displayIdx,
      qId: q.id,
      prompt: q.prompt,
      options: optOrder.map((origOi, displayOi) => ({
        displayOptionIndex: displayOi,
        label: q.options[origOi],
      })),
    };
  });

  const remainingSeconds = Math.max(0, Math.floor((attempt.expiresAt - nowMs) / 1000));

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

export async function startExamAttempt({ examId, studentId, studentName = '', className = '', nowMs = Date.now() }) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  if (!studentId) return { ok: false, status: 401, message: 'Vui lòng đăng nhập để làm bài kiểm tra.' };

  const active = await dbFindActiveAttempt(studentId, examId);
  if (active) {
    if (nowMs >= active.expiresAt) {
      const graded = await submitExamAttempt({
        attemptId: active.id,
        studentId,
        answers: active.answers || {},
        autoSubmitted: true,
        nowMs: active.expiresAt,
      });
      return { ok: true, expiredAndSubmitted: true, result: graded.result };
    }
    return { ok: true, resumed: true, attempt: buildStudentExamView(exam, active, nowMs) };
  }

  if (exam.singleAttempt) {
    const alreadySubmitted = await dbFindSubmittedAttempt(studentId, examId);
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

  await dbInsertAttempt(attempt);
  return { ok: true, resumed: false, attempt: buildStudentExamView(exam, attempt, nowMs) };
}

export async function getActiveExamAttemptForStudent(studentId, nowMs = Date.now()) {
  if (!studentId) return null;
  const active = await dbFindActiveAttempt(studentId, null);
  if (!active) return null;
  if (nowMs >= active.expiresAt) {
    await submitExamAttempt({
      attemptId: active.id,
      studentId,
      answers: active.answers || {},
      autoSubmitted: true,
      nowMs: active.expiresAt,
    });
    return null;
  }
  const exam = await dbGetExamById(active.examId);
  if (!exam) return null;
  return buildStudentExamView(exam, active, nowMs);
}

export async function recordExamLeave({ attemptId, studentId, nowMs = Date.now() }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || (studentId && attempt.studentId !== studentId) || attempt.status !== 'in_progress') {
    return { ok: false, status: 404, message: 'Không tìm thấy bài làm đang mở.' };
  }
  if (nowMs >= attempt.expiresAt) {
    const graded = await submitExamAttempt({
      attemptId: attempt.id,
      studentId: attempt.studentId,
      answers: attempt.answers || {},
      autoSubmitted: true,
      nowMs: attempt.expiresAt,
    });
    return { ok: false, status: 409, expiredAndSubmitted: true, result: graded.result };
  }
  const nextCount = (attempt.leaveCount || 0) + 1;
  await dbUpdateAttempt(attempt.id, { leaveCount: nextCount });
  return { ok: true, leaveCount: nextCount };
}

export async function submitExamAttempt({ attemptId, studentId, answers = {}, autoSubmitted = false, nowMs = Date.now() }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || (studentId && attempt.studentId !== studentId)) {
    return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  }

  const exam = await dbGetExamById(attempt.examId);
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

  const patch = {
    answers,
    submittedAt: nowMs,
    durationSeconds,
    score: correctCount,
    total: exam.questions.length,
    wrongSignature: wrongPairs.sort().join('|'),
    status: 'submitted',
    autoSubmitted: Boolean(autoSubmitted || isExpired),
  };

  await dbUpdateAttempt(attempt.id, patch);

  return {
    ok: true,
    result: {
      attemptId: attempt.id,
      examId: exam.id,
      examTitle: exam.title,
      score: patch.score,
      total: patch.total,
      durationSeconds: patch.durationSeconds,
      leaveCount: attempt.leaveCount || 0,
      autoSubmitted: patch.autoSubmitted,
      review,
    },
  };
}

export async function getAdminExamAttemptsReport() {
  const [exams, submitted] = await Promise.all([dbListExams(), dbListSubmittedAttempts()]);
  const examMap = new Map(exams.map((e) => [e.id, e]));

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
