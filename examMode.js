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
import vm from 'vm';
import { fileURLToPath } from 'url';
import { isShortAnswerMatch, sanitizeSvg, normalizeQuestionLevel } from './examParser.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadCjsDataFile(filePath) {
  try {
    const code = fs.readFileSync(filePath, 'utf8');
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports });
    return mod.exports;
  } catch {
    return {};
  }
}

const CURRICULUM_CATALOG = loadCjsDataFile(path.join(__dirname, 'curriculum_data.js'));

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
    examMode: (row.exam_mode ?? row.examMode) === 'practice' ? 'practice' : 'official',
    durationMinutes: Number(row.duration_minutes ?? row.durationMinutes ?? 15),
    singleAttempt: Boolean(row.single_attempt ?? row.singleAttempt),
    maxAttempts: Math.max(0, Number(row.max_attempts ?? row.maxAttempts ?? 0) || 0),
    oneByOne: Boolean(row.one_by_one ?? row.oneByOne),
    perQuestionSeconds: Number(row.per_question_seconds ?? row.perQuestionSeconds ?? 0),
    noBacktrack: Boolean(row.no_backtrack ?? row.noBacktrack),
    maxLeaveCount: row.max_leave_count !== undefined && row.max_leave_count !== null ? Number(row.max_leave_count) : (row.maxLeaveCount ?? 2),
    closesAt: row.closes_at != null ? Number(row.closes_at) : (row.closesAt ?? null),
    assignedClasses: Array.isArray(row.assigned_classes) ? row.assigned_classes : (Array.isArray(row.assignedClasses) ? row.assignedClasses : []),
    classSchedules: (row.class_schedules && typeof row.class_schedules === 'object')
      ? row.class_schedules
      : ((row.classSchedules && typeof row.classSchedules === 'object') ? row.classSchedules : {}),
    scoringStructure: (row.scoring_structure && typeof row.scoring_structure === 'object')
      ? row.scoring_structure
      : ((row.scoringStructure && typeof row.scoringStructure === 'object') ? row.scoringStructure : null),
    questions: Array.isArray(row.questions) ? row.questions : [],
    teacherComments: (row.teacher_comments && typeof row.teacher_comments === 'object')
      ? row.teacher_comments
      : ((row.teacherComments && typeof row.teacherComments === 'object') ? row.teacherComments : {}),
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
    currentQuestionIndex: Number(row.current_question_index ?? row.currentQuestionIndex ?? 0),
    questionStartedAt: row.question_started_at != null ? Number(row.question_started_at) : (row.questionStartedAt ?? null),
    submittedAt: row.submitted_at != null ? Number(row.submitted_at) : (row.submittedAt ?? null),
    durationSeconds: Number(row.duration_seconds ?? row.durationSeconds ?? 0),
    leaveCount: Number(row.leave_count ?? row.leaveCount ?? 0),
    answers: row.answers || {},
    lockedQuestions: Array.isArray(row.locked_questions) ? row.locked_questions : (Array.isArray(row.lockedQuestions) ? row.lockedQuestions : []),
    whyWrongCache: (row.why_wrong_cache && typeof row.why_wrong_cache === 'object') ? row.why_wrong_cache : (row.whyWrongCache || {}),
    essayGrades: (row.essay_grades && typeof row.essay_grades === 'object') ? row.essay_grades : (row.essayGrades || {}),
    status: row.status,
    score: Number(row.score ?? 0),
    total: Number(row.total ?? 0),
    wrongSignature: row.wrong_signature ?? row.wrongSignature ?? '',
    autoSubmitted: Boolean(row.auto_submitted ?? row.autoSubmitted),
    submitReason: row.submit_reason ?? row.submitReason ?? '',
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

export const REQUIRED_EXAM_SCHEMA = {
  exams: {
    id: 'text primary key',
    title: 'text not null',
    grade: 'integer not null default 9',
    exam_mode: "text not null default 'official'",
    duration_minutes: 'integer not null default 15',
    single_attempt: 'boolean not null default false',
    max_attempts: 'integer not null default 0',
    one_by_one: 'boolean not null default false',
    per_question_seconds: 'integer not null default 0',
    no_backtrack: 'boolean not null default false',
    max_leave_count: 'integer not null default 2',
    closes_at: 'bigint',
    assigned_classes: "text[] not null default '{}'",
    class_schedules: "jsonb not null default '{}'::jsonb",
    scoring_structure: 'jsonb default null',
    questions: "jsonb not null default '[]'::jsonb",
    teacher_comments: "jsonb not null default '{}'::jsonb",
    created_at: 'timestamptz not null default now()',
  },
  exam_attempts: {
    id: 'text primary key',
    exam_id: 'text not null',
    student_id: 'text not null',
    student_name: "text not null default ''",
    class_name: "text not null default ''",
    seed: 'bigint not null default 1',
    started_at: 'bigint not null default 0',
    expires_at: 'bigint not null default 0',
    current_question_index: 'integer not null default 0',
    question_started_at: 'bigint',
    submitted_at: 'bigint',
    duration_seconds: 'integer not null default 0',
    leave_count: 'integer not null default 0',
    answers: "jsonb not null default '{}'::jsonb",
    locked_questions: "jsonb not null default '[]'::jsonb",
    why_wrong_cache: "jsonb not null default '{}'::jsonb",
    essay_grades: "jsonb not null default '{}'::jsonb",
    status: "text not null default 'in_progress'",
    score: 'numeric(6,2) not null default 0',
    total: 'integer not null default 0',
    wrong_signature: "text not null default ''",
    auto_submitted: 'boolean not null default false',
    submit_reason: "text not null default ''",
    created_at: 'timestamptz not null default now()',
  },
};

export function buildMissingColumnsSql(missing) {
  const lines = [];
  for (const table of ['exams', 'exam_attempts']) {
    const cols = missing?.[table] || [];
    for (const col of cols) {
      const def = REQUIRED_EXAM_SCHEMA[table]?.[col];
      if (def) {
        lines.push(`alter table public.${table} add column if not exists ${col} ${def};`);
      }
    }
  }
  if (lines.length > 0) {
    lines.push("notify pgrst, 'reload schema';");
  }
  return lines.join('\n');
}

export async function checkExamDatabaseSchema(inspectColumnsFn = null) {
  if (!inspectColumnsFn && !isSupabaseExamConfigured()) {
    return {
      ok: true,
      storageMode: 'local',
      ready: true,
      missing: { exams: [], exam_attempts: [] },
      messageVi: '',
      sql: '',
    };
  }

  let actualCols = { exams: null, exam_attempts: null };
  if (typeof inspectColumnsFn === 'function') {
    actualCols = await inspectColumnsFn();
  } else {
    const baseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
    const resp = await fetch(`${baseUrl}/rest/v1/`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Accept: 'application/openapi+json' },
    });
    if (resp.ok) {
      const spec = await resp.json().catch(() => null);
      const defs = spec?.definitions || {};
      if (defs.exams?.properties) actualCols.exams = Object.keys(defs.exams.properties);
      if (defs.exam_attempts?.properties) actualCols.exam_attempts = Object.keys(defs.exam_attempts.properties);
    }
  }

  const missing = { exams: [], exam_attempts: [] };
  for (const table of ['exams', 'exam_attempts']) {
    const present = Array.isArray(actualCols?.[table]) ? new Set(actualCols[table]) : null;
    if (!present) continue;
    for (const col of Object.keys(REQUIRED_EXAM_SCHEMA[table])) {
      if (!present.has(col)) missing[table].push(col);
    }
  }

  const allMissing = [
    ...missing.exams.map((c) => `exams.${c}`),
    ...missing.exam_attempts.map((c) => `exam_attempts.${c}`),
  ];
  const ready = allMissing.length === 0;
  const sql = ready ? '' : buildMissingColumnsSql(missing);
  const messageVi = ready
    ? ''
    : `Cơ sở dữ liệu thiếu cột (${allMissing.join(', ')}), hãy chạy đoạn SQL sau trong Supabase SQL Editor:`;

  return {
    ok: true,
    storageMode: 'supabase',
    ready,
    missing,
    messageVi,
    sql,
  };
}

async function supaExamWriteWithSchemaFallback(restPath, method, body) {
  try {
    await supaExamFetch(restPath, { method, headers: { Prefer: 'return=minimal' }, body });
    return { schemaWarning: null };
  } catch (err) {
    const msg = String(err?.message || '');
    // Cột mới "max_attempts" chưa được thêm trên Supabase: vẫn lưu đề (bỏ cột này) và báo giáo viên chạy SQL.
    if (/max_attempts/i.test(msg) && body && Object.prototype.hasOwnProperty.call(body, 'max_attempts')) {
      const { max_attempts: _drop, ...rest } = body;
      await supaExamFetch(restPath, { method, headers: { Prefer: 'return=minimal' }, body: rest });
      return {
        schemaWarning: 'Đã lưu đề nhưng chưa lưu được "Số lần làm tối đa" vì cơ sở dữ liệu thiếu cột max_attempts. Hãy chạy lệnh SQL: alter table public.exams add column if not exists max_attempts integer not null default 0;',
      };
    }
    if (/PGRST204|Could not find the|column .* does not exist/i.test(msg)) {
      const schemaInfo = await checkExamDatabaseSchema().catch(() => null);
      const colMatch = msg.match(/find the '([^']+)' column/i);
      const fallbackMsg = colMatch
        ? `Cơ sở dữ liệu thiếu cột "${colMatch[1]}" trên bảng exams, hãy chạy SQL cập nhật trong Supabase SQL Editor.`
        : 'Cơ sở dữ liệu thiếu cột mới trên Supabase, hãy chạy SQL cập nhật trong Supabase SQL Editor.';
      const e = new Error(schemaInfo?.messageVi || fallbackMsg);
      e.code = 'SCHEMA_MISSING_COLUMNS';
      e.status = 500;
      e.sql = schemaInfo?.sql || buildMissingColumnsSql({ exams: Object.keys(REQUIRED_EXAM_SCHEMA.exams), exam_attempts: [] });
      e.missing = schemaInfo?.missing || null;
      throw e;
    }
    throw err;
  }
}

async function dbSaveExam(exam) {
  if (isSupabaseExamConfigured()) {
    return await supaExamWriteWithSchemaFallback('/rest/v1/exams', 'POST', {
      id: exam.id,
      title: exam.title,
      grade: exam.grade,
      exam_mode: exam.examMode === 'practice' ? 'practice' : 'official',
      duration_minutes: exam.durationMinutes,
      single_attempt: exam.singleAttempt,
      max_attempts: Math.max(0, Number(exam.maxAttempts || 0)),
      one_by_one: Boolean(exam.oneByOne),
      per_question_seconds: Number(exam.perQuestionSeconds || 0),
      no_backtrack: Boolean(exam.noBacktrack),
      max_leave_count: exam.maxLeaveCount !== undefined ? Number(exam.maxLeaveCount) : 2,
      closes_at: exam.closesAt ?? null,
      assigned_classes: Array.isArray(exam.assignedClasses) ? exam.assignedClasses : [],
      class_schedules: exam.classSchedules || {},
      scoring_structure: exam.scoringStructure ?? null,
      questions: exam.questions,
      teacher_comments: exam.teacherComments || {},
      created_at: exam.createdAt,
    });
  }
  const list = readExamsStore();
  list.unshift(exam);
  writeExamsStore(list);
  return { schemaWarning: null };
}

async function dbDeleteExam(examId) {
  if (isSupabaseExamConfigured()) {
    await supaExamFetch(`/rest/v1/exams?id=eq.${encodeURIComponent(examId)}`, { method: 'DELETE' });
    return;
  }
  writeExamsStore(readExamsStore().filter((e) => e.id !== examId));
}

async function dbUpdateExam(exam) {
  if (isSupabaseExamConfigured()) {
    return await supaExamWriteWithSchemaFallback(`/rest/v1/exams?id=eq.${encodeURIComponent(exam.id)}`, 'PATCH', {
      title: exam.title,
      grade: exam.grade,
      exam_mode: exam.examMode === 'practice' ? 'practice' : 'official',
      duration_minutes: exam.durationMinutes,
      single_attempt: exam.singleAttempt,
      max_attempts: Math.max(0, Number(exam.maxAttempts || 0)),
      one_by_one: Boolean(exam.oneByOne),
      per_question_seconds: Number(exam.perQuestionSeconds || 0),
      no_backtrack: Boolean(exam.noBacktrack),
      max_leave_count: exam.maxLeaveCount !== undefined ? Number(exam.maxLeaveCount) : 2,
      closes_at: exam.closesAt ?? null,
      assigned_classes: Array.isArray(exam.assignedClasses) ? exam.assignedClasses : [],
      class_schedules: exam.classSchedules || {},
      scoring_structure: exam.scoringStructure ?? null,
      questions: exam.questions,
    });
  }
  const list = readExamsStore();
  const idx = list.findIndex((e) => e.id === exam.id);
  if (idx >= 0) {
    list[idx] = exam;
  } else {
    list.unshift(exam);
  }
  writeExamsStore(list);
  return { schemaWarning: null };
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
        current_question_index: attempt.currentQuestionIndex || 0,
        question_started_at: attempt.questionStartedAt || attempt.startedAt,
        submitted_at: attempt.submittedAt,
        duration_seconds: attempt.durationSeconds,
        leave_count: attempt.leaveCount,
        answers: attempt.answers,
        locked_questions: Array.isArray(attempt.lockedQuestions) ? attempt.lockedQuestions : [],
        why_wrong_cache: attempt.whyWrongCache || {},
        essay_grades: attempt.essayGrades || {},
        status: attempt.status,
        score: attempt.score,
        total: attempt.total,
        wrong_signature: attempt.wrongSignature,
        auto_submitted: attempt.autoSubmitted,
        submit_reason: attempt.submitReason || '',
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
    if ('lockedQuestions' in patch) supaPatch.locked_questions = patch.lockedQuestions;
    if ('whyWrongCache' in patch) supaPatch.why_wrong_cache = patch.whyWrongCache;
    if ('essayGrades' in patch) supaPatch.essay_grades = patch.essayGrades;
    if ('currentQuestionIndex' in patch) supaPatch.current_question_index = patch.currentQuestionIndex;
    if ('questionStartedAt' in patch) supaPatch.question_started_at = patch.questionStartedAt;
    if ('submittedAt' in patch) supaPatch.submitted_at = patch.submittedAt;
    if ('durationSeconds' in patch) supaPatch.duration_seconds = patch.durationSeconds;
    if ('score' in patch) supaPatch.score = patch.score;
    if ('total' in patch) supaPatch.total = patch.total;
    if ('wrongSignature' in patch) supaPatch.wrong_signature = patch.wrongSignature;
    if ('status' in patch) supaPatch.status = patch.status;
    if ('autoSubmitted' in patch) supaPatch.auto_submitted = patch.autoSubmitted;
    if ('submitReason' in patch) supaPatch.submit_reason = patch.submitReason;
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
    const rows = await supaExamFetchAll('/rest/v1/exam_attempts?status=eq.submitted&order=submitted_at.desc&select=*');
    return rows.map(mapAttemptRow);
  }
  return readAttemptsStore().filter((a) => a.status === 'submitted');
}

// Supabase REST chỉ trả tối đa 1000 dòng mỗi lần: đọc từng trang để không bỏ sót bài nộp.
async function supaExamFetchAll(restPath, pageSize = 1000, maxPages = 100) {
  const out = [];
  const sep = restPath.includes('?') ? '&' : '?';
  for (let page = 0; page < maxPages; page += 1) {
    const rows = await supaExamFetch(`${restPath}${sep}limit=${pageSize}&offset=${page * pageSize}`);
    if (!Array.isArray(rows)) break;
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

async function dbCountSubmittedAttempts(studentId, examId) {
  if (!studentId || !examId) return 0;
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetchAll(
      `/rest/v1/exam_attempts?student_id=eq.${encodeURIComponent(studentId)}&exam_id=eq.${encodeURIComponent(examId)}&status=eq.submitted&select=id`
    );
    return rows.length;
  }
  return readAttemptsStore().filter((a) => a.studentId === studentId && a.examId === examId && a.status === 'submitted').length;
}

async function dbListAttemptsForExam(examId) {
  if (!examId) return [];
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetchAll(
      `/rest/v1/exam_attempts?exam_id=eq.${encodeURIComponent(examId)}&select=*&order=started_at.asc`
    );
    return rows.map(mapAttemptRow);
  }
  return readAttemptsStore().filter((a) => a.examId === examId);
}

// Số lần làm tối đa: "Chỉ làm 1 lần" = 1; 0 = không giới hạn.
export function getEffectiveMaxAttempts(exam) {
  if (!exam) return 0;
  if (exam.singleAttempt) return 1;
  return Math.max(0, Math.floor(Number(exam.maxAttempts || 0)));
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

function evalSimpleTemplateExpr(expr, vars) {
  const replaced = String(expr || '').replace(/[a-zA-Z_][a-zA-Z0-9_]*/g, (name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : '0'
  );
  if (!/^[0-9+\-*/().\s]+$/.test(replaced)) return replaced;
  try {
    const val = Function(`"use strict"; return (${replaced});`)();
    return Number.isFinite(val) ? String(val) : replaced;
  } catch {
    return replaced;
  }
}

export function materializeQuestion(q, seedNum, origQi = 0) {
  if (!q) return q;
  const rand = mulberry32((Number(seedNum) + (origQi + 1) * 131071) >>> 0);
  const randInt = (min, max) => Math.floor(rand() * (max - min + 1)) + min;

  const isParamQuad = q.type === 'param_quadratic' ||
    (q.promptTemplate && /\{s\}/.test(q.promptTemplate) && /\{p\}/.test(q.promptTemplate) && !q.params);

  if (isParamQuad) {
    const minR = Number.isFinite(Number(q.minRoot)) ? Number(q.minRoot) : -5;
    const maxR = Number.isFinite(Number(q.maxRoot)) ? Number(q.maxRoot) : 5;
    const low = Math.min(minR, maxR);
    const high = Math.max(minR, maxR);
    const r1 = randInt(low, high);
    let r2 = randInt(low, high);
    if (high > low) {
      let guard = 0;
      while (r2 === r1 && guard < 20) {
        r2 = randInt(low, high);
        guard += 1;
      }
      if (r2 === r1) r2 = r1 === high ? r1 - 1 : r1 + 1;
    }
    const [a, b] = r1 <= r2 ? [r1, r2] : [r2, r1];
    const s = a + b;
    const p = a * b;
    const vars = { s, p, r1: a, r2: b };
    const tmpl = String(q.promptTemplate || q.prompt || 'Giải phương trình x^2 - {s}x + {p} = 0');
    const prompt = tmpl.replace(/\{([^}]+)\}/g, (_, k) => evalSimpleTemplateExpr(k, vars));

    const fmtPair = (x, y) => {
      const [m, n] = x <= y ? [x, y] : [y, x];
      return `x = ${m} hoặc x = ${n}`;
    };
    const correctStr = fmtPair(a, b);
    const candidates = [
      correctStr,
      fmtPair(-a, -b),
      fmtPair(a, -b + 1),
      fmtPair(a + 1, b - 1),
      fmtPair(a + 2, b),
      fmtPair(a, b + 2),
    ];
    const options = [];
    const seen = new Set();
    for (const c of candidates) {
      if (!seen.has(c)) {
        seen.add(c);
        options.push(c);
        if (options.length === 4) break;
      }
    }
    while (options.length < 4) {
      const extra = fmtPair(a + options.length, b + options.length);
      if (!seen.has(extra)) { seen.add(extra); options.push(extra); }
    }
    return {
      ...q,
      prompt,
      options,
      correctIndex: 0,
      explanation: q.explanation || `Phương trình có hai nghiệm ${a} và ${b} (tổng ${s}, tích ${p}).`,
    };
  }

  if (q.params && typeof q.params === 'object') {
    const vars = {};
    for (const [k, range] of Object.entries(q.params)) {
      const minV = Array.isArray(range) ? Number(range[0]) : Number(range?.min ?? 1);
      const maxV = Array.isArray(range) ? Number(range[1]) : Number(range?.max ?? 10);
      vars[k] = randInt(Math.min(minV, maxV), Math.max(minV, maxV));
    }
    const sub = (str) => String(str || '').replace(/\{([^}]+)\}/g, (_, expr) => evalSimpleTemplateExpr(expr, vars));
    return {
      ...q,
      prompt: sub(q.promptTemplate || q.prompt),
      options: (q.optionTemplates || q.options || []).map(sub),
      explanation: sub(q.explanation || ''),
    };
  }

  return q;
}

export function buildShuffledMapping(exam, seedNum) {
  const qCount = (exam.questions || []).length;
  const questionOrder = seededShuffleIndices(qCount, seedNum);
  const optionOrders = {};
  for (let qi = 0; qi < qCount; qi++) {
    const matQ = materializeQuestion(exam.questions[qi], seedNum, qi);
    const optCount = (matQ?.options || []).length;
    if (matQ?.type === 'true_false' || matQ?.type === 'short_answer') {
      optionOrders[qi] = Array.from({ length: optCount }, (_, i) => i);
    } else {
      optionOrders[qi] = seededShuffleIndices(optCount, (seedNum + (qi + 1) * 7919) >>> 0);
    }
  }
  return { questionOrder, optionOrders };
}

export function sanitizeExamMeta(exam) {
  return {
    id: exam.id,
    title: exam.title,
    grade: exam.grade,
    examMode: exam.examMode === 'practice' ? 'practice' : 'official',
    durationMinutes: exam.durationMinutes,
    singleAttempt: Boolean(exam.singleAttempt),
    maxAttempts: getEffectiveMaxAttempts(exam),
    oneByOne: Boolean(exam.oneByOne),
    perQuestionSeconds: Number(exam.perQuestionSeconds || 0),
    noBacktrack: Boolean(exam.noBacktrack),
    maxLeaveCount: exam.maxLeaveCount !== undefined && exam.maxLeaveCount !== null ? Number(exam.maxLeaveCount) : 2,
    closesAt: exam.closesAt ?? null,
    assignedClasses: Array.isArray(exam.assignedClasses) ? exam.assignedClasses : [],
    classSchedules: exam.classSchedules || {},
    scoringStructure: exam.scoringStructure ?? null,
    questionCount: (exam.questions || []).length,
    createdAt: exam.createdAt,
  };
}

function normalizeQuestionImage(rawImg) {
  const s = String(rawImg || '').trim();
  if (!s) return undefined;
  if (/^<svg\b/i.test(s)) {
    const clean = sanitizeSvg(s);
    return clean || undefined;
  }
  if (/^data:image\/svg\+xml;base64,/i.test(s)) {
    try {
      const b64 = s.split(',')[1] || '';
      const decoded = Buffer.from(b64, 'base64').toString('utf8');
      const clean = sanitizeSvg(decoded);
      return clean || undefined;
    } catch {
      return undefined;
    }
  }
  if (/^(?:data:image\/(?:png|jpeg|jpg|gif|webp);base64,|https?:\/\/)/i.test(s)) {
    return s;
  }
  return undefined;
}

export async function persistExamImageIfLarge(rawImg, examId = 'exam', qId = 'q') {
  const img = normalizeQuestionImage(rawImg);
  if (!img) return undefined;
  const m = img.match(/^data:image\/([a-z0-9+.-]+);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return img;
  const mimeSub = m[1].toLowerCase();
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 200 * 1024 || !isSupabaseExamConfigured()) {
    return img;
  }
  const ext = mimeSub === 'jpeg' ? 'jpg' : (mimeSub === 'svg+xml' ? 'svg' : mimeSub);
  const baseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  const objectPath = `${String(examId).replace(/[^a-zA-Z0-9_-]/g, '_')}/${String(qId).replace(/[^a-zA-Z0-9_-]/g, '_')}_${Date.now()}.${ext}`;
  try {
    const resp = await fetch(`${baseUrl}/storage/v1/object/exam-images/${objectPath}`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': `image/${mimeSub}`,
        'x-upsert': 'true',
      },
      body: buf,
    });
    if (resp.ok) {
      return `${baseUrl}/storage/v1/object/public/exam-images/${objectPath}`;
    }
  } catch {}
  return img;
}

export const SCORING_STRUCTURE_PRESETS = {
  periodic_90: {
    preset: 'periodic_90',
    label: 'Kiểm tra định kì 90 phút',
    durationMinutes: 90,
    expectedCounts: { mcq: 12, tf: 2, short: 4, essay: 3 },
    mcqPoints: 0.25,
    tfProgressive: { 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0 },
    shortPoints: 0.5,
    essayPoints: 1.0,
  },
  regular_15: {
    preset: 'regular_15',
    label: 'Kiểm tra thường xuyên (10–20 phút)',
    durationMinutes: 15,
    expectedCounts: { mcq: 6, tf: 2, short: 2, essay: 0 },
    mcqPoints: 0.5,
    tfProgressive: { 1: 0.25, 2: 0.5, 3: 1.0, 4: 1.5 },
    shortPoints: 2.0,
    essayPoints: 0,
  },
};

export function getDefaultQuestionLevel(qType) {
  if (qType === 'true_false' || qType === 'short_answer') return 'thong_hieu';
  if (qType === 'essay') return 'van_dung';
  return 'nhan_biet';
}

export function normalizeQuestionTypeBucket(qType) {
  if (qType === 'true_false') return 'tf';
  if (qType === 'short_answer') return 'short';
  if (qType === 'essay') return 'essay';
  return 'mcq';
}

export function normalizeScoringStructure(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const preset = String(raw.preset || '').trim();
  if (!preset || preset === 'legacy' || preset === 'none') return null;
  const base = SCORING_STRUCTURE_PRESETS[preset] || {
    preset: 'custom',
    label: 'Tùy chỉnh',
    mcqPoints: 0.25,
    tfProgressive: { 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0 },
    shortPoints: 0.5,
    essayPoints: 1.0,
    expectedCounts: null,
  };
  const tfSrc = raw.tfProgressive && typeof raw.tfProgressive === 'object' ? raw.tfProgressive : base.tfProgressive;
  const tfProgressive = {
    1: Number(tfSrc[1] ?? tfSrc['1'] ?? base.tfProgressive[1]),
    2: Number(tfSrc[2] ?? tfSrc['2'] ?? base.tfProgressive[2]),
    3: Number(tfSrc[3] ?? tfSrc['3'] ?? base.tfProgressive[3]),
    4: Number(tfSrc[4] ?? tfSrc['4'] ?? base.tfProgressive[4]),
  };
  const essayPerQuestion = Array.isArray(raw.essayPerQuestion)
    ? raw.essayPerQuestion.map((v) => Math.max(0, Number(v) || 0))
    : undefined;
  return {
    preset: SCORING_STRUCTURE_PRESETS[preset] ? preset : 'custom',
    label: raw.label || base.label,
    mcqPoints: Math.max(0, Number(raw.mcqPoints ?? base.mcqPoints) || 0),
    shortPoints: Math.max(0, Number(raw.shortPoints ?? base.shortPoints) || 0),
    essayPoints: Math.max(0, Number(raw.essayPoints ?? base.essayPoints) || 0),
    essayPerQuestion,
    tfProgressive,
    expectedCounts: raw.expectedCounts !== undefined ? raw.expectedCounts : (base.expectedCounts || null),
  };
}

export function getQuestionMaxPoints(q, exam, origIdx = 0, essayIdx = 0) {
  const ss = exam?.scoringStructure;
  if (!ss) return 1;
  if (q.type === 'true_false') return Number(ss.tfProgressive?.[4] ?? 1);
  if (q.type === 'short_answer') return Number(ss.shortPoints ?? 0.5);
  if (q.type === 'essay') {
    if (q.maxScore !== undefined && q.maxScore !== null && Number.isFinite(Number(q.maxScore))) {
      return Number(q.maxScore);
    }
    if (Array.isArray(ss.essayPerQuestion) && ss.essayPerQuestion[essayIdx] !== undefined) {
      return Number(ss.essayPerQuestion[essayIdx]);
    }
    return Number(ss.essayPoints ?? 1);
  }
  return Number(ss.mcqPoints ?? 0.25);
}

export function computeExamTotalMaxPoints(exam) {
  const qs = Array.isArray(exam?.questions) ? exam.questions : [];
  if (!exam?.scoringStructure) return qs.length || 1;
  let total = 0;
  let essayIdx = 0;
  qs.forEach((q, idx) => {
    total += getQuestionMaxPoints(q, exam, idx, essayIdx);
    if (q.type === 'essay') essayIdx += 1;
  });
  return Math.round(total * 100) / 100;
}

export function validateExamAgainstStructure(questions = [], rawStructure = null) {
  const ss = normalizeScoringStructure(rawStructure);
  const actualCounts = { mcq: 0, tf: 0, short: 0, essay: 0 };
  let totalPoints = 0;
  let essayIdx = 0;
  const fakeExam = { scoringStructure: ss, questions };
  questions.forEach((q, idx) => {
    const bucket = normalizeQuestionTypeBucket(q.type);
    actualCounts[bucket] += 1;
    totalPoints += getQuestionMaxPoints(q, fakeExam, idx, essayIdx);
    if (q.type === 'essay') essayIdx += 1;
  });
  totalPoints = Math.round(totalPoints * 100) / 100;

  const mismatches = [];
  if (ss?.expectedCounts) {
    const labels = {
      mcq: 'trắc nghiệm',
      tf: 'Đúng/Sai',
      short: 'trả lời ngắn',
      essay: 'tự luận',
    };
    for (const key of ['mcq', 'tf', 'short', 'essay']) {
      const exp = Number(ss.expectedCounts[key] ?? 0);
      const act = actualCounts[key];
      if (exp !== act) {
        mismatches.push(`Cấu trúc cần ${exp} câu ${labels[key]}, đề có ${act}`);
      }
    }
  }
  const totalWarning = ss && Math.abs(totalPoints - 10) > 0.001
    ? `Tổng điểm hiện tại là ${totalPoints} (khác 10 điểm).`
    : '';
  return { actualCounts, totalPoints, mismatches, totalWarning };
}

function normalizeQuestionsInput(questions) {
  return questions.map((q, idx) => {
    const qType = q.type || 'static';
    const level = normalizeQuestionLevel(q.level, qType);
    const cleanLesson = q.lesson ? String(q.lesson).trim() : '';
    return {
      id: String(q.id || `q_${idx + 1}`),
      type: qType,
      level,
      ...(cleanLesson ? { lesson: cleanLesson } : {}),
      prompt: String(q.prompt || q.question || '').trim(),
      promptTemplate: q.promptTemplate ? String(q.promptTemplate).trim() : undefined,
      minRoot: q.minRoot !== undefined ? Number(q.minRoot) : undefined,
      maxRoot: q.maxRoot !== undefined ? Number(q.maxRoot) : undefined,
      params: q.params || undefined,
      optionTemplates: Array.isArray(q.optionTemplates) ? q.optionTemplates.map(String) : undefined,
      options: Array.isArray(q.options) ? q.options.map((o) => String(o)) : [],
      correctIndex: Number(q.correctIndex ?? 0),
      correctBooleans: Array.isArray(q.correctBooleans) ? q.correctBooleans.map((b) => Boolean(b)) : undefined,
      correctAnswer: q.correctAnswer !== undefined ? String(q.correctAnswer).trim() : undefined,
      maxScore: q.maxScore !== undefined && q.maxScore !== null && q.maxScore !== '' ? Number(q.maxScore) : undefined,
      gradingGuide: q.gradingGuide ? String(q.gradingGuide).trim() : '',
      image: normalizeQuestionImage(q.image),
      explanation: String(q.explanation || ''),
    };
  });
}

async function resolveQuestionsImages(questions, examId) {
  return Promise.all(questions.map(async (q) => ({
    ...q,
    image: q.image ? await persistExamImageIfLarge(q.image, examId, q.id) : undefined,
  })));
}

function normalizeClassSchedulesInput(assignedClasses, classSchedules) {
  const cleanClasses = Array.isArray(assignedClasses)
    ? [...new Set(assignedClasses.map((c) => String(c || '').trim()).filter(Boolean))]
    : [];
  const outSched = {};
  if (classSchedules && typeof classSchedules === 'object') {
    for (const cls of cleanClasses) {
      const s = classSchedules[cls];
      if (!s || typeof s !== 'object') continue;
      const op = s.opensAt ? (typeof s.opensAt === 'number' ? s.opensAt : new Date(s.opensAt).getTime()) : null;
      const cl = s.closesAt ? (typeof s.closesAt === 'number' ? s.closesAt : new Date(s.closesAt).getTime()) : null;
      let ao = s.answersOpenAt ? (typeof s.answersOpenAt === 'number' ? s.answersOpenAt : new Date(s.answersOpenAt).getTime()) : cl;
      const cleanOp = Number.isFinite(op) ? op : null;
      const cleanCl = Number.isFinite(cl) ? cl : null;
      let cleanAo = Number.isFinite(ao) ? ao : cleanCl;
      if (cleanCl !== null && cleanAo !== null && cleanAo < cleanCl) cleanAo = cleanCl;
      outSched[cls] = {
        opensAt: cleanOp,
        closesAt: cleanCl,
        answersOpenAt: cleanAo,
      };
    }
  }
  return { cleanClasses, outSched };
}

export function getClassScheduleForStudent(exam, studentClass, nowMs = Date.now()) {
  const isPractice = exam?.examMode === 'practice';
  const assigned = Array.isArray(exam?.assignedClasses) ? exam.assignedClasses : [];
  const cls = String(studentClass || '').trim();
  if (assigned.length > 0) {
    if (!cls || !assigned.includes(cls)) {
      return { allowed: false, reason: 'NOT_ASSIGNED', opensAt: null, closesAt: null, answersOpenAt: null, notOpenedYet: false, closed: false };
    }
    const sched = exam.classSchedules?.[cls] || {};
    const opensAt = sched.opensAt != null ? Number(sched.opensAt) : null;
    const closesAt = sched.closesAt != null ? Number(sched.closesAt) : (exam.closesAt ?? null);
    const rawAnswersOpenAt = sched.answersOpenAt != null ? Number(sched.answersOpenAt) : closesAt;
    const answersOpenAt = isPractice ? null : ((closesAt !== null && rawAnswersOpenAt !== null && rawAnswersOpenAt < closesAt) ? closesAt : rawAnswersOpenAt);
    return {
      allowed: true,
      opensAt,
      closesAt,
      answersOpenAt,
      notOpenedYet: Boolean(opensAt && nowMs < opensAt),
      closed: Boolean(closesAt && nowMs >= closesAt),
    };
  }
  const closesAt = exam?.closesAt ?? null;
  return {
    allowed: true,
    opensAt: null,
    closesAt,
    answersOpenAt: isPractice ? null : closesAt,
    notOpenedYet: false,
    closed: Boolean(closesAt && nowMs >= closesAt),
  };
}

export async function createExam({
  title,
  grade = 9,
  examMode = 'official',
  durationMinutes = 20,
  singleAttempt = false,
  maxAttempts = 0,
  oneByOne = false,
  perQuestionSeconds = 0,
  noBacktrack = false,
  maxLeaveCount = 2,
  closesAt = null,
  assignedClasses = undefined,
  classSchedules = undefined,
  scoringStructure = undefined,
  questions = [],
}) {
  const cleanTitle = String(title || '').trim();
  const cleanGrade = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : 9;
  const cleanMode = examMode === 'practice' ? 'practice' : 'official';
  const cleanDuration = Math.max(1, Math.min(180, Number(durationMinutes) || 20));
  if (!cleanTitle || !Array.isArray(questions) || questions.length === 0) {
    return { ok: false, status: 400, message: 'Thiếu tiêu đề hoặc danh sách câu hỏi.' };
  }
  if (assignedClasses !== undefined && (!Array.isArray(assignedClasses) || assignedClasses.length === 0)) {
    return { ok: false, status: 400, message: 'Phải chọn ít nhất 1 lớp được giao đề.' };
  }
  const { cleanClasses, outSched } = normalizeClassSchedulesInput(assignedClasses, classSchedules);

  const examId = 'exam_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  const parsedClosesAt = closesAt ? (typeof closesAt === 'number' ? closesAt : new Date(closesAt).getTime()) : null;
  const normalizedQuestions = await resolveQuestionsImages(normalizeQuestionsInput(questions), examId);

  const exam = {
    id: examId,
    title: cleanTitle,
    grade: cleanGrade,
    examMode: cleanMode,
    durationMinutes: cleanDuration,
    singleAttempt: cleanMode === 'practice' ? false : Boolean(singleAttempt),
    maxAttempts: Math.max(0, Math.min(20, Math.floor(Number(maxAttempts) || 0))),
    oneByOne: Boolean(oneByOne),
    perQuestionSeconds: Math.max(0, Number(perQuestionSeconds) || 0),
    noBacktrack: Boolean(noBacktrack),
    maxLeaveCount: cleanMode === 'practice' ? 0 : Math.max(0, Number.isFinite(Number(maxLeaveCount)) ? Number(maxLeaveCount) : 2),
    closesAt: Number.isFinite(parsedClosesAt) ? parsedClosesAt : null,
    assignedClasses: cleanClasses,
    classSchedules: cleanMode === 'practice' ? {} : outSched,
    scoringStructure: normalizeScoringStructure(scoringStructure),
    questions: normalizedQuestions,
    createdAt: new Date().toISOString(),
  };

  const saveInfo = await dbSaveExam(exam);
  return { ok: true, exam: sanitizeExamMeta(exam), schemaWarning: saveInfo?.schemaWarning || null };
}

export async function updateExam({
  id,
  title,
  grade = 9,
  examMode = undefined,
  durationMinutes = 20,
  singleAttempt = false,
  maxAttempts = 0,
  oneByOne = false,
  perQuestionSeconds = 0,
  noBacktrack = false,
  maxLeaveCount = 2,
  closesAt = null,
  assignedClasses = undefined,
  classSchedules = undefined,
  scoringStructure = undefined,
  questions = [],
}) {
  if (!id) return { ok: false, status: 400, message: 'Thiếu mã đề cần cập nhật.' };
  const existing = await dbGetExamById(id);
  if (!existing) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const cleanTitle = String(title || '').trim();
  const cleanGrade = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : 9;
  const cleanMode = (examMode ?? existing.examMode) === 'practice' ? 'practice' : 'official';
  const cleanDuration = Math.max(1, Math.min(180, Number(durationMinutes) || 20));
  if (!cleanTitle || !Array.isArray(questions) || questions.length === 0) {
    return { ok: false, status: 400, message: 'Thiếu tiêu đề hoặc danh sách câu hỏi.' };
  }
  if (assignedClasses !== undefined && (!Array.isArray(assignedClasses) || assignedClasses.length === 0)) {
    return { ok: false, status: 400, message: 'Phải chọn ít nhất 1 lớp được giao đề.' };
  }
  const nextAssigned = assignedClasses !== undefined ? assignedClasses : existing.assignedClasses;
  const nextSchedRaw = classSchedules !== undefined ? classSchedules : existing.classSchedules;
  const { cleanClasses, outSched } = normalizeClassSchedulesInput(nextAssigned, nextSchedRaw);

  const parsedClosesAt = closesAt ? (typeof closesAt === 'number' ? closesAt : new Date(closesAt).getTime()) : null;
  const resolvedQuestions = await resolveQuestionsImages(normalizeQuestionsInput(questions), id);
  const updated = {
    ...existing,
    title: cleanTitle,
    grade: cleanGrade,
    examMode: cleanMode,
    durationMinutes: cleanDuration,
    singleAttempt: cleanMode === 'practice' ? false : Boolean(singleAttempt),
    maxAttempts: Math.max(0, Math.min(20, Math.floor(Number(maxAttempts) || 0))),
    oneByOne: Boolean(oneByOne),
    perQuestionSeconds: Math.max(0, Number(perQuestionSeconds) || 0),
    noBacktrack: Boolean(noBacktrack),
    maxLeaveCount: cleanMode === 'practice' ? 0 : Math.max(0, Number.isFinite(Number(maxLeaveCount)) ? Number(maxLeaveCount) : 2),
    closesAt: Number.isFinite(parsedClosesAt) ? parsedClosesAt : null,
    assignedClasses: cleanClasses,
    classSchedules: cleanMode === 'practice' ? {} : outSched,
    scoringStructure: scoringStructure !== undefined ? normalizeScoringStructure(scoringStructure) : (existing.scoringStructure ?? null),
    questions: resolvedQuestions,
  };
  const saveInfo = await dbUpdateExam(updated);
  return { ok: true, exam: sanitizeExamMeta(updated), schemaWarning: saveInfo?.schemaWarning || null };
}

export async function getAdminExamDetail(examId) {
  const exam = await dbGetExamById(examId);
  return exam || null;
}

export async function listExamsForClient(grade = null, studentClass = null, nowMs = Date.now()) {
  const list = await dbListExams();
  const filtered = grade ? list.filter((e) => Number(e.grade) === Number(grade)) : list;
  if (studentClass !== null && studentClass !== undefined) {
    const out = [];
    for (const e of filtered) {
      const sched = getClassScheduleForStudent(e, studentClass, nowMs);
      if (!sched.allowed) continue;
      out.push({
        ...sanitizeExamMeta(e),
        classOpensAt: sched.opensAt,
        classClosesAt: sched.closesAt,
        classAnswersOpenAt: sched.answersOpenAt,
        notOpenedYet: sched.notOpenedYet,
        closed: sched.closed,
      });
    }
    return out;
  }
  return filtered.map(sanitizeExamMeta);
}

export async function getStudentSubmittedExamsSummary(studentId, nowMs = Date.now()) {
  if (!studentId) return [];
  const [exams, allSubmitted] = await Promise.all([dbListExams(), dbListSubmittedAttempts()]);
  const examMap = new Map(exams.map((e) => [e.id, e]));
  const mine = allSubmitted.filter((a) => a.studentId === studentId);
  return mine.map((a) => {
    const exam = examMap.get(a.examId);
    const evalRes = exam ? evaluateAttemptQuestions(exam, a) : null;
    const total = evalRes ? evalRes.total : (a.total || exam?.questions?.length || 1);
    const score10 = evalRes ? evalRes.score10 : Math.round((Number(a.score || 0) / total) * 10 * 10) / 10;
    const answersOpenAt = exam ? getClassScheduleForStudent(exam, a.className, nowMs).answersOpenAt : null;
    const isPractice = exam?.examMode === 'practice';
    const reviewLocked = isPractice ? false : Boolean(answersOpenAt && nowMs < answersOpenAt);
    return {
      attemptId: a.id,
      examId: a.examId,
      examTitle: exam?.title || a.examId,
      examMode: isPractice ? 'practice' : 'official',
      grade: exam?.grade || null,
      score: a.score,
      total,
      score10,
      objectiveScore: evalRes?.objectiveScore ?? a.score,
      objectiveMax: evalRes?.objectiveMax ?? total,
      essayPending: Boolean(evalRes?.essayPending),
      hasStructuredScoring: Boolean(evalRes?.hasStructuredScoring),
      durationSeconds: a.durationSeconds || 0,
      leaveCount: a.leaveCount || 0,
      startedAt: a.startedAt,
      submittedAt: a.submittedAt,
      submitReason: a.submitReason || '',
      teacherComment: exam?.teacherComments?.[studentId] || '',
      reviewLocked,
      reviewLockedUntil: reviewLocked ? answersOpenAt : null,
    };
  });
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
  const allQuestions = questionOrder.map((origQi, displayIdx) => {
    const q = materializeQuestion(exam.questions[origQi], attempt.seed, origQi);
    const optOrder = optionOrders[origQi] || [];
    const maxPoints = getQuestionMaxPoints(q, exam, origQi, origQi);
    if (q.type === 'true_false') {
      return {
        displayIndex: displayIdx,
        qId: q.id,
        type: 'true_false',
        level: q.level || 'thong_hieu',
        maxPoints,
        prompt: q.prompt,
        image: q.image || undefined,
        statements: (q.options || []).map((label, i) => ({ index: i, label })),
        options: [],
      };
    }
    if (q.type === 'short_answer') {
      return {
        displayIndex: displayIdx,
        qId: q.id,
        type: 'short_answer',
        level: q.level || 'thong_hieu',
        maxPoints,
        prompt: q.prompt,
        image: q.image || undefined,
        options: [],
      };
    }
    if (q.type === 'essay') {
      return {
        displayIndex: displayIdx,
        qId: q.id,
        type: 'essay',
        level: q.level || 'van_dung',
        maxPoints,
        prompt: q.prompt,
        image: q.image || undefined,
        options: [],
      };
    }
    return {
      displayIndex: displayIdx,
      qId: q.id,
      type: 'mcq',
      level: q.level || 'nhan_biet',
      maxPoints,
      prompt: q.prompt,
      image: q.image || undefined,
      options: optOrder.map((origOi, displayOi) => ({
        displayOptionIndex: displayOi,
        label: q.options[origOi],
      })),
    };
  });

  const remainingSeconds = Math.max(0, Math.floor((attempt.expiresAt - nowMs) / 1000));
  const curIdx = Math.max(0, Math.min(allQuestions.length - 1, Number(attempt.currentQuestionIndex || 0)));
  const qStart = attempt.questionStartedAt || attempt.startedAt;
  const perQSec = Number(exam.perQuestionSeconds || 0);
  const questionRemainingSeconds = perQSec > 0
    ? Math.max(0, Math.floor((qStart + perQSec * 1000 - nowMs) / 1000))
    : null;

  const visibleQuestions = exam.oneByOne ? [allQuestions[curIdx]] : allQuestions;

  return {
    attemptId: attempt.id,
    examId: exam.id,
    examTitle: exam.title,
    examMode: exam.examMode === 'practice' ? 'practice' : 'official',
    grade: exam.grade,
    durationMinutes: exam.durationMinutes,
    singleAttempt: Boolean(exam.singleAttempt),
    oneByOne: Boolean(exam.oneByOne),
    perQuestionSeconds: perQSec,
    noBacktrack: Boolean(exam.noBacktrack),
    maxLeaveCount: exam.maxLeaveCount !== undefined && exam.maxLeaveCount !== null ? Number(exam.maxLeaveCount) : 2,
    closesAt: exam.closesAt ?? null,
    currentQuestionIndex: curIdx,
    totalQuestions: allQuestions.length,
    questionRemainingSeconds,
    startedAt: attempt.startedAt,
    expiresAt: attempt.expiresAt,
    remainingSeconds,
    leaveCount: attempt.leaveCount || 0,
    lockedQuestions: Array.isArray(attempt.lockedQuestions) ? attempt.lockedQuestions : [],
    savedAnswers: attempt.answers || {},
    seed: attempt.seed,
    questions: visibleQuestions,
  };
}

const startingAttemptLocks = new Map();

export async function startExamAttempt({ examId, studentId, studentName = '', className = '', nowMs = Date.now() }) {
  const lockKey = `${studentId}::${examId}`;
  const prev = startingAttemptLocks.get(lockKey) || Promise.resolve();
  const run = prev.then(async () => {
    const exam = await dbGetExamById(examId);
    if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
    if (!studentId) return { ok: false, status: 401, message: 'Vui lòng đăng nhập để làm bài kiểm tra.' };

    const sched = getClassScheduleForStudent(exam, className, nowMs);
    if (!sched.allowed) {
      return { ok: false, status: 403, code: 'CLASS_NOT_ASSIGNED', message: 'Đề này không giao cho lớp của em.' };
    }
    if (sched.notOpenedYet) {
      return {
        ok: false,
        status: 403,
        code: 'EXAM_NOT_OPEN_YET',
        opensAt: sched.opensAt,
        message: 'Đề chưa đến giờ mở cho lớp của em.',
      };
    }
    if (sched.closed) {
      return {
        ok: false,
        status: 403,
        code: 'EXAM_CLOSED_FOR_CLASS',
        closesAt: sched.closesAt,
        message: 'Đã hết giờ mở đề cho lớp của em.',
      };
    }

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

    const maxAtt = getEffectiveMaxAttempts(exam);
    if (maxAtt > 0) {
      const usedCount = await dbCountSubmittedAttempts(studentId, examId);
      if (usedCount >= maxAtt) {
        return {
          ok: false,
          status: 409,
          code: maxAtt === 1 ? 'SINGLE_ATTEMPT_USED' : 'ATTEMPTS_USED',
          message: maxAtt === 1
            ? 'Đề kiểm tra này chỉ cho phép làm 1 lần, em đã nộp bài rồi.'
            : `Đề này cho phép làm tối đa ${maxAtt} lần, em đã dùng hết số lần làm bài.`,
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
      currentQuestionIndex: 0,
      questionStartedAt: nowMs,
      submittedAt: null,
      durationSeconds: 0,
      leaveCount: 0,
      answers: {},
      status: 'in_progress',
      score: 0,
      total: exam.questions.length,
      wrongSignature: '',
      autoSubmitted: false,
      submitReason: '',
    };

    await dbInsertAttempt(attempt);
    return { ok: true, resumed: false, attempt: buildStudentExamView(exam, attempt, nowMs) };
  });
  startingAttemptLocks.set(lockKey, run.catch(() => {}));
  try {
    return await run;
  } finally {
    if (startingAttemptLocks.get(lockKey) === run) {
      startingAttemptLocks.delete(lockKey);
    }
  }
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

function isAnswerCompleteForQuestion(q, val) {
  if (val === undefined || val === null) return false;
  if (q?.type === 'true_false') {
    const len = (q.options || []).length || 4;
    if (!Array.isArray(val) && typeof val !== 'object') return false;
    for (let i = 0; i < len; i++) {
      if (parseTfBool(val[i]) === null) return false;
    }
    return true;
  }
  if (q?.type === 'short_answer') {
    return String(val).trim() !== '';
  }
  return val !== '' && Number.isInteger(Number(val));
}

export async function confirmExamAnswer({
  attemptId,
  studentId,
  questionId,
  answer,
  targetIndex = null,
  nowMs = Date.now(),
}) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || (!studentId || attempt.studentId !== studentId) || attempt.status !== 'in_progress') {
    return { ok: false, status: 404, message: 'Không tìm thấy bài làm đang mở.' };
  }
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };

  if (nowMs >= attempt.expiresAt) {
    const graded = await submitExamAttempt({
      attemptId: attempt.id,
      studentId: attempt.studentId,
      answers: attempt.answers || {},
      autoSubmitted: true,
      submitReason: 'Tự nộp khi hết thời gian',
      nowMs: attempt.expiresAt,
    });
    return { ok: true, expiredAndSubmitted: true, result: graded.result };
  }

  const answers = { ...(attempt.answers || {}) };
  const lockedSet = new Set(Array.isArray(attempt.lockedQuestions) ? attempt.lockedQuestions : []);
  const qObj = (exam.questions || []).find((q) => q.id === questionId);

  if (questionId && answer !== undefined) {
    if (lockedSet.has(questionId)) {
      if (JSON.stringify(answers[questionId]) !== JSON.stringify(answer)) {
        return { ok: false, status: 403, code: 'ANSWER_LOCKED', message: 'Câu hỏi này đã được xác nhận và khóa, không thể sửa lại.' };
      }
    } else if (isAnswerCompleteForQuestion(qObj, answer)) {
      answers[questionId] = answer;
      lockedSet.add(questionId);
    }
  }

  const totalQ = exam.questions.length;
  const curIdx = Number(attempt.currentQuestionIndex || 0);
  let nextIdx = targetIndex !== null && targetIndex !== undefined && Number.isInteger(Number(targetIndex))
    ? Math.max(0, Math.min(totalQ - 1, Number(targetIndex)))
    : curIdx;
  if ((targetIndex === null || targetIndex === undefined) && exam.oneByOne && questionId && lockedSet.has(questionId)) {
    const { questionOrder } = buildShuffledMapping(exam, attempt.seed);
    for (let i = 1; i <= totalQ; i++) {
      const cand = (curIdx + i) % totalQ;
      const origQ = exam.questions[questionOrder[cand]];
      if (origQ && !lockedSet.has(origQ.id)) {
        nextIdx = cand;
        break;
      }
    }
  }

  const lockedQuestions = Array.from(lockedSet);
  await dbUpdateAttempt(attempt.id, {
    answers,
    lockedQuestions,
    currentQuestionIndex: nextIdx,
    questionStartedAt: nextIdx !== curIdx ? nowMs : (attempt.questionStartedAt || nowMs),
  });
  attempt.answers = answers;
  attempt.lockedQuestions = lockedQuestions;
  attempt.currentQuestionIndex = nextIdx;
  if (nextIdx !== curIdx) attempt.questionStartedAt = nowMs;

  return { ok: true, attempt: buildStudentExamView(exam, attempt, nowMs) };
}

export async function advanceExamQuestion({
  attemptId,
  studentId,
  questionId,
  chosenOptionIndex,
  direction = 'next',
  targetIndex = null,
  nowMs = Date.now(),
}) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || (!studentId || attempt.studentId !== studentId) || attempt.status !== 'in_progress') {
    return { ok: false, status: 404, message: 'Không tìm thấy bài làm đang mở.' };
  }
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };

  if (nowMs >= attempt.expiresAt) {
    const graded = await submitExamAttempt({
      attemptId: attempt.id,
      studentId: attempt.studentId,
      answers: attempt.answers || {},
      autoSubmitted: true,
      submitReason: 'Tự nộp khi hết thời gian',
      nowMs: attempt.expiresAt,
    });
    return { ok: true, expiredAndSubmitted: true, result: graded.result };
  }

  if (exam.noBacktrack && direction === 'prev') {
    return { ok: false, status: 403, code: 'NO_BACKTRACK', message: 'Đề này không cho phép quay lại câu trước.' };
  }

  const answers = { ...(attempt.answers || {}) };
  const lockedSet = new Set(Array.isArray(attempt.lockedQuestions) ? attempt.lockedQuestions : []);
  const perQSec = Number(exam.perQuestionSeconds || 0);
  const qStart = attempt.questionStartedAt || attempt.startedAt;
  const withinPerQTime = perQSec <= 0 || nowMs <= qStart + perQSec * 1000 + 1500;
  const qObj = (exam.questions || []).find((q) => q.id === questionId);

  if (questionId && chosenOptionIndex !== undefined && chosenOptionIndex !== null && withinPerQTime) {
    if (lockedSet.has(questionId)) {
      if (JSON.stringify(answers[questionId]) !== JSON.stringify(chosenOptionIndex)) {
        return { ok: false, status: 403, code: 'ANSWER_LOCKED', message: 'Câu hỏi này đã được xác nhận và khóa, không thể sửa lại.' };
      }
    } else if (isAnswerCompleteForQuestion(qObj, chosenOptionIndex)) {
      answers[questionId] = chosenOptionIndex;
      lockedSet.add(questionId);
    }
  }

  const totalQ = exam.questions.length;
  const curIdx = Number(attempt.currentQuestionIndex || 0);
  const nextIdx = targetIndex !== null && targetIndex !== undefined && Number.isInteger(Number(targetIndex))
    ? Number(targetIndex)
    : (direction === 'prev' ? curIdx - 1 : curIdx + 1);

  if (targetIndex === null && direction === 'next' && nextIdx >= totalQ) {
    const graded = await submitExamAttempt({
      attemptId: attempt.id,
      studentId: attempt.studentId,
      answers,
      autoSubmitted: false,
      nowMs,
    });
    return { ok: true, submitted: true, result: graded.result };
  }

  const clampedIdx = Math.max(0, Math.min(totalQ - 1, nextIdx));
  const lockedQuestions = Array.from(lockedSet);
  await dbUpdateAttempt(attempt.id, {
    answers,
    lockedQuestions,
    currentQuestionIndex: clampedIdx,
    questionStartedAt: nowMs,
  });
  attempt.answers = answers;
  attempt.lockedQuestions = lockedQuestions;
  attempt.currentQuestionIndex = clampedIdx;
  attempt.questionStartedAt = nowMs;

  return { ok: true, attempt: buildStudentExamView(exam, attempt, nowMs) };
}

export async function recordExamLeave({ attemptId, studentId, nowMs = Date.now() }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || (!studentId || attempt.studentId !== studentId) || attempt.status !== 'in_progress') {
    return { ok: false, status: 404, message: 'Không tìm thấy bài làm đang mở.' };
  }
  if (nowMs >= attempt.expiresAt) {
    const graded = await submitExamAttempt({
      attemptId: attempt.id,
      studentId: attempt.studentId,
      answers: attempt.answers || {},
      autoSubmitted: true,
      submitReason: 'Hết thời gian làm bài',
      nowMs: attempt.expiresAt,
    });
    return { ok: false, status: 409, expiredAndSubmitted: true, result: graded.result };
  }
  const exam = await dbGetExamById(attempt.examId);
  const isPractice = exam?.examMode === 'practice';
  const maxLeave = isPractice ? 0 : (exam && exam.maxLeaveCount !== undefined && exam.maxLeaveCount !== null ? Number(exam.maxLeaveCount) : 2);
  const nextCount = (attempt.leaveCount || 0) + 1;
  await dbUpdateAttempt(attempt.id, { leaveCount: nextCount });
  attempt.leaveCount = nextCount;

  if (maxLeave > 0 && nextCount >= maxLeave) {
    const submitReason = 'Thu bài do rời trang quá số lần cho phép';
    const graded = await submitExamAttempt({
      attemptId: attempt.id,
      studentId: attempt.studentId,
      answers: attempt.answers || {},
      autoSubmitted: true,
      submitReason,
      nowMs,
    });
    return {
      ok: true,
      leaveCount: nextCount,
      maxLeaveCount: maxLeave,
      autoSubmitted: true,
      submitReason,
      result: graded.result,
    };
  }
  return { ok: true, leaveCount: nextCount, maxLeaveCount: maxLeave, autoSubmitted: false };
}

export async function reopenExamAttempt({ attemptId, nowMs = Date.now() }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const nextExpiresAt = nowMs >= attempt.expiresAt
    ? nowMs + Math.max(5, Number(exam.durationMinutes || 15)) * 60 * 1000
    : attempt.expiresAt;
  await dbUpdateAttempt(attempt.id, {
    status: 'in_progress',
    leaveCount: 0,
    submittedAt: null,
    autoSubmitted: false,
    submitReason: '',
    expiresAt: nextExpiresAt,
  });
  return { ok: true, attemptId: attempt.id, expiresAt: nextExpiresAt };
}

function parseTfBool(val) {
  if (typeof val === 'boolean') return val;
  const s = String(val ?? '').trim().toLowerCase();
  if (s === 'đ' || s === 'd' || s === 'true' || s === '1') return true;
  if (s === 's' || s === 'false' || s === '0') return false;
  return null;
}

function hasFiniteNumber(v) {
  return v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
}

export function isEssayGradeFinal(eg) {
  return Boolean(eg && hasFiniteNumber(eg.confirmedScore) && eg.published !== false);
}

export function getEssayGradeStatus(eg) {
  if (!eg) return 'none';
  if (hasFiniteNumber(eg.confirmedScore)) return eg.published === false ? 'approved' : 'published';
  if (eg.blank || hasFiniteNumber(eg.draftScore) || hasFiniteNumber(eg.aiSuggestedScore)) return 'draft';
  return 'none';
}

// Nhãn điểm trên ảnh: chỉ cho HS xem khi tổng điểm các bước AI khớp điểm GV đã duyệt.
function getPublishableEssayMarks(eg) {
  const steps = Array.isArray(eg?.aiSteps) ? eg.aiSteps : [];
  if (!steps.length || eg?.hideMarks) return [];
  const sum = Math.round(steps.reduce((t, st) => t + (Number(st.points) || 0), 0) * 100) / 100;
  if (Math.abs(sum - Number(eg.confirmedScore)) > 0.001) return [];
  return steps;
}

function pushEssayHistory(eg, entry) {
  const hist = Array.isArray(eg.history) ? eg.history.slice(-29) : [];
  hist.push({ at: Date.now(), ...entry });
  eg.history = hist;
  return eg;
}

function sanitizeEssaySteps(rawSteps, maxPts, imageCount) {
  if (!Array.isArray(rawSteps)) return [];
  const out = [];
  for (const st of rawSteps.slice(0, 12)) {
    if (!st || typeof st !== 'object') continue;
    const pts = Math.max(0, Math.min(maxPts, Math.round((Number(st.points) || 0) * 4) / 4));
    let img = Math.floor(Number(st.image ?? st.img ?? 0));
    if (!Number.isFinite(img) || img < 0 || img >= Math.max(1, imageCount)) img = 0;
    let y = Number(st.y);
    if (!Number.isFinite(y)) y = (out.length + 1) / (Math.min(rawSteps.length, 12) + 1);
    if (y > 1 && y <= 100) y = y / 100;
    y = Math.max(0.02, Math.min(0.98, y));
    let x = Number(st.x);
    if (!Number.isFinite(x)) x = 0.9;
    if (x > 1 && x <= 100) x = x / 100;
    x = Math.max(0.05, Math.min(0.95, x));
    out.push({
      step: String(st.step || st.label || st.text || `Bước ${out.length + 1}`).slice(0, 300),
      points: pts,
      ok: st.ok === undefined ? pts > 0 : Boolean(st.ok),
      image: img,
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
    });
  }
  return out;
}

function gradeQuestionForReview(q, optOrder, rawChosen, ctx = {}) {
  const ss = ctx.scoringStructure || null;
  const maxPoints = ss ? getQuestionMaxPoints(q, { scoringStructure: ss }, ctx.origIdx || 0, ctx.essayIdx || 0) : 1;
  const level = q.level || getDefaultQuestionLevel(q.type);

  if (q.type === 'essay') {
    const studentImages = Array.isArray(rawChosen?.images)
      ? rawChosen.images
      : (Array.isArray(rawChosen) ? rawChosen : []);
    const eg = ctx.essayGrade || null;
    // Điểm tự luận chỉ tính khi GV đã duyệt VÀ đã công bố (bản cũ không có cờ published = coi như đã công bố).
    const isConfirmed = isEssayGradeFinal(eg);
    const points = isConfirmed ? Math.round(Number(eg.confirmedScore) * 100) / 100 : 0;
    const visibleMarks = isConfirmed ? getPublishableEssayMarks(eg) : [];
    const isCorrect = isConfirmed && points >= maxPoints && maxPoints > 0;
    return {
      isCorrect,
      points,
      maxPoints,
      essayPending: !isConfirmed,
      wrongKey: null,
      reviewItem: {
        qId: q.id,
        qType: 'essay',
        level,
        prompt: q.prompt,
        image: q.image || undefined,
        chosenOption: studentImages.length ? `Đã tải ${studentImages.length} ảnh bài làm` : 'Chưa tải ảnh',
        studentImages,
        correctOption: 'Tự luận',
        isCorrect,
        points,
        maxPoints,
        essayPending: !isConfirmed,
        confirmedComment: isConfirmed ? (eg?.confirmedComment || '') : '',
        // Học sinh không thấy đề xuất AI khi GV chưa duyệt và công bố.
        aiSuggestedScore: isConfirmed ? (eg?.aiSuggestedScore ?? null) : null,
        aiSuggestedComment: isConfirmed ? (eg?.aiSuggestedComment || '') : '',
        essayMarks: visibleMarks,
        explanation: q.explanation || '',
      },
    };
  }

  if (q.type === 'true_false') {
    const stmts = q.options || [];
    const expected = q.correctBooleans || [];
    const letters = ['a', 'b', 'c', 'd'];
    const chosenArr = stmts.map((_, i) => parseTfBool(rawChosen && typeof rawChosen === 'object' ? rawChosen[i] : null));
    const anyAnswered = chosenArr.some((v) => v !== null);
    let subCorrect = 0;
    for (let i = 0; i < stmts.length; i++) {
      if (chosenArr[i] !== null && chosenArr[i] === Boolean(expected[i])) subCorrect += 1;
    }
    const points = ss
      ? (subCorrect > 0 ? Number(ss.tfProgressive?.[subCorrect] ?? 0) : 0)
      : (stmts.length > 0 ? Math.round((subCorrect / stmts.length) * 100) / 100 : 0);
    const isCorrect = stmts.length > 0 && subCorrect === stmts.length;
    const fmt = (arr) => arr.map((v, i) => `${letters[i]}) ${v === null ? '—' : v ? 'Đ' : 'S'}`).join(', ');
    return {
      isCorrect,
      points,
      maxPoints,
      wrongKey: !isCorrect && anyAnswered ? `${q.id}:${chosenArr.map((v) => (v === null ? '_' : v ? 'T' : 'F')).join('')}` : null,
      reviewItem: {
        qId: q.id,
        qType: 'true_false',
        level,
        prompt: q.prompt,
        image: q.image || undefined,
        chosenOption: anyAnswered ? fmt(chosenArr) : null,
        correctOption: fmt(expected.map(Boolean)),
        subCorrect,
        subTotal: stmts.length,
        isCorrect,
        points,
        maxPoints,
        explanation: q.explanation || '',
      },
    };
  }

  if (q.type === 'short_answer') {
    const chosenStr = rawChosen === undefined || rawChosen === null ? '' : String(rawChosen).trim();
    const isCorrect = isShortAnswerMatch(chosenStr, q.correctAnswer);
    const points = isCorrect ? maxPoints : 0;
    return {
      isCorrect,
      points,
      maxPoints,
      wrongKey: !isCorrect && chosenStr ? `${q.id}:${chosenStr.toLowerCase()}` : null,
      reviewItem: {
        qId: q.id,
        qType: 'short_answer',
        level,
        prompt: q.prompt,
        image: q.image || undefined,
        chosenOption: chosenStr || null,
        correctOption: q.correctAnswer || '',
        isCorrect,
        points,
        maxPoints,
        explanation: q.explanation || '',
      },
    };
  }

  const chosenDisplayIdx = rawChosen === undefined || rawChosen === null || rawChosen === '' ? null : Number(rawChosen);
  const chosenOrigIdx =
    chosenDisplayIdx !== null && Number.isInteger(chosenDisplayIdx) && chosenDisplayIdx >= 0 && chosenDisplayIdx < optOrder.length
      ? optOrder[chosenDisplayIdx]
      : null;
  const isCorrect = chosenOrigIdx !== null && chosenOrigIdx === q.correctIndex;
  const points = isCorrect ? maxPoints : 0;
  return {
    isCorrect,
    points,
    maxPoints,
    wrongKey: !isCorrect && chosenOrigIdx !== null ? `${q.id}:${chosenOrigIdx}` : null,
    reviewItem: {
      qId: q.id,
      qType: 'mcq',
      level,
      prompt: q.prompt,
      image: q.image || undefined,
      chosenOption: chosenOrigIdx !== null ? q.options[chosenOrigIdx] : null,
      correctOption: q.options[q.correctIndex],
      isCorrect,
      points,
      maxPoints,
      explanation: q.explanation || '',
    },
  };
}

function evaluateAttemptQuestions(exam, attempt, answersOverride = null) {
  const { questionOrder, optionOrders } = buildShuffledMapping(exam, attempt.seed);
  const ans = answersOverride || attempt.answers || {};
  const essayGrades = attempt.essayGrades || {};
  const ss = exam.scoringStructure || null;
  const essayIndexByOrig = new Map();
  let eIdx = 0;
  (exam.questions || []).forEach((q, i) => {
    if (q.type === 'essay') {
      essayIndexByOrig.set(i, eIdx);
      eIdx += 1;
    }
  });

  let totalPoints = 0;
  let totalMax = 0;
  let objectiveScore = 0;
  let objectiveMax = 0;
  let essayPending = false;
  const wrongPairs = [];
  const review = [];

  for (let displayQi = 0; displayQi < questionOrder.length; displayQi++) {
    const origQi = questionOrder[displayQi];
    const q = materializeQuestion(exam.questions[origQi], attempt.seed, origQi);
    const optOrder = optionOrders[origQi] || [];
    const rawChosen = ans[q.id] ?? ans[String(displayQi)];
    const { points, maxPoints, essayPending: qPending, wrongKey, reviewItem } = gradeQuestionForReview(q, optOrder, rawChosen, {
      scoringStructure: ss,
      origIdx: origQi,
      essayIdx: essayIndexByOrig.get(origQi) || 0,
      essayGrade: essayGrades[q.id] || null,
    });
    totalPoints += points;
    totalMax += maxPoints;
    if (q.type === 'essay') {
      if (qPending) essayPending = true;
    } else {
      objectiveScore += points;
      objectiveMax += maxPoints;
    }
    if (wrongKey) wrongPairs.push(wrongKey);
    review.push(reviewItem);
  }

  const finalScore = Math.round(totalPoints * 100) / 100;
  const roundedTotal = ss ? (Math.round(totalMax * 100) / 100 || 1) : (exam.questions.length || 1);
  const score10 = ss
    ? (roundedTotal > 0 ? Math.round((finalScore / roundedTotal) * 10 * 100) / 100 : 0)
    : Math.round((finalScore / roundedTotal) * 10 * 10) / 10;

  return {
    finalScore,
    total: roundedTotal,
    score10,
    objectiveScore: Math.round(objectiveScore * 100) / 100,
    objectiveMax: Math.round(objectiveMax * 100) / 100,
    essayPending,
    hasStructuredScoring: Boolean(ss),
    wrongSignature: wrongPairs.sort().join('|'),
    review,
  };
}

async function buildAttemptProgressMeta(exam, attempt, evalRes, nowMs = Date.now()) {
  const review = Array.isArray(evalRes?.review) ? evalRes.review : [];
  const correctCount = review.filter((r) => r && r.isCorrect).length;
  const maxAttempts = getEffectiveMaxAttempts(exam);
  let attemptsUsed = 1;
  try { attemptsUsed = Math.max(1, await dbCountSubmittedAttempts(attempt.studentId, exam.id)); } catch {}
  const attemptsLeft = maxAttempts > 0 ? Math.max(0, maxAttempts - attemptsUsed) : null;
  const sched = getClassScheduleForStudent(exam, attempt.className, nowMs);
  const examOpen = Boolean(sched.allowed && !sched.notOpenedYet && !sched.closed);
  return {
    correctCount,
    totalQuestions: review.length || (exam.questions || []).length,
    maxAttempts,
    attemptsUsed,
    attemptsLeft,
    canRetry: examOpen && (attemptsLeft === null || attemptsLeft > 0),
  };
}

export async function submitExamAttempt({ attemptId, studentId, answers = {}, autoSubmitted = false, submitReason = '', nowMs = Date.now() }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || (!studentId || attempt.studentId !== studentId)) {
    return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  }

  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };

  const isPractice = exam.examMode === 'practice';

  if (attempt.status === 'submitted') {
    const ansOpenAt = isPractice ? null : getClassScheduleForStudent(exam, attempt.className, nowMs).answersOpenAt;
    const revLocked = isPractice ? false : Boolean(ansOpenAt && nowMs < ansOpenAt);
    const evalRes = evaluateAttemptQuestions(exam, attempt);
    return {
      ok: true,
      alreadySubmitted: true,
      result: {
        attemptId: attempt.id,
        examId: exam.id,
        examTitle: exam.title,
        examMode: isPractice ? 'practice' : 'official',
        score: attempt.score,
        total: attempt.total,
        score10: evalRes.score10,
        objectiveScore: evalRes.objectiveScore,
        objectiveMax: evalRes.objectiveMax,
        essayPending: evalRes.essayPending,
        hasStructuredScoring: evalRes.hasStructuredScoring,
        startedAt: attempt.startedAt,
        submittedAt: attempt.submittedAt,
        durationSeconds: attempt.durationSeconds,
        leaveCount: attempt.leaveCount,
        autoSubmitted: attempt.autoSubmitted,
        submitReason: attempt.submitReason || '',
        reviewLocked: revLocked,
        reviewLockedUntil: revLocked ? ansOpenAt : null,
        review: null,
        ...(await buildAttemptProgressMeta(exam, attempt, evalRes, nowMs)),
      },
    };
  }

  const maxSec = exam.durationMinutes * 60;
  const isExpired = nowMs >= attempt.expiresAt;
  const effectiveNow = isExpired ? attempt.expiresAt : Math.min(nowMs, attempt.expiresAt);
  const durationSeconds = Math.max(1, Math.min(maxSec, Math.round((effectiveNow - attempt.startedAt) / 1000)));
  const finalSubmittedAt = isExpired ? attempt.expiresAt : nowMs;

  const lockedSet = new Set(Array.isArray(attempt.lockedQuestions) ? attempt.lockedQuestions : []);
  const mergedAnswers = { ...(attempt.answers || {}), ...(answers || {}) };
  for (const lockedQId of lockedSet) {
    if (attempt.answers && Object.prototype.hasOwnProperty.call(attempt.answers, lockedQId)) {
      mergedAnswers[lockedQId] = attempt.answers[lockedQId];
    }
  }
  const evalRes = evaluateAttemptQuestions(exam, attempt, mergedAnswers);
  const finalReason = String(submitReason || (isExpired ? 'Tự nộp khi hết thời gian' : 'Tự nộp bài')).trim();
  const patch = {
    answers: mergedAnswers,
    submittedAt: finalSubmittedAt,
    durationSeconds,
    score: evalRes.finalScore,
    total: evalRes.total,
    wrongSignature: evalRes.wrongSignature,
    status: 'submitted',
    autoSubmitted: Boolean(autoSubmitted || isExpired),
    submitReason: finalReason,
  };

  await dbUpdateAttempt(attempt.id, patch);

  const answersOpenAt = isPractice ? null : getClassScheduleForStudent(exam, attempt.className, nowMs).answersOpenAt;
  const reviewLocked = isPractice ? false : Boolean(answersOpenAt && nowMs < answersOpenAt);

  return {
    ok: true,
    result: {
      attemptId: attempt.id,
      examId: exam.id,
      examTitle: exam.title,
      examMode: isPractice ? 'practice' : 'official',
      score: patch.score,
      total: patch.total,
      score10: evalRes.score10,
      objectiveScore: evalRes.objectiveScore,
      objectiveMax: evalRes.objectiveMax,
      essayPending: evalRes.essayPending,
      hasStructuredScoring: evalRes.hasStructuredScoring,
      startedAt: attempt.startedAt,
      submittedAt: finalSubmittedAt,
      durationSeconds: patch.durationSeconds,
      leaveCount: attempt.leaveCount || 0,
      autoSubmitted: patch.autoSubmitted,
      submitReason: finalReason,
      reviewLocked,
      reviewLockedUntil: reviewLocked ? answersOpenAt : null,
      review: reviewLocked ? null : evalRes.review,
      ...(await buildAttemptProgressMeta(exam, { ...attempt, status: 'submitted' }, evalRes, nowMs)),
    },
  };
}

export async function regradeExamAttempts(examId) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const submitted = (await dbListSubmittedAttempts()).filter((a) => a.examId === examId);
  const changes = [];
  for (const att of submitted) {
    const evalRes = evaluateAttemptQuestions(exam, att);
    if (evalRes.finalScore !== att.score || evalRes.wrongSignature !== att.wrongSignature || evalRes.total !== att.total) {
      await dbUpdateAttempt(att.id, { score: evalRes.finalScore, wrongSignature: evalRes.wrongSignature, total: evalRes.total });
    }
    changes.push({
      attemptId: att.id,
      studentId: att.studentId,
      studentName: att.studentName,
      className: att.className,
      oldScore: att.score,
      newScore: evalRes.finalScore,
      total: evalRes.total,
    });
  }
  return { ok: true, count: changes.length, changes };
}

export async function getExamReviewAfterClose({ attemptId, studentId, nowMs = Date.now() }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || (!studentId || attempt.studentId !== studentId)) {
    return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  }
  if (attempt.status !== 'submitted') {
    return { ok: false, status: 403, code: 'ATTEMPT_NOT_SUBMITTED', message: 'Em cần nộp bài trước khi xem đáp án và lời giải.' };
  }
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const isPractice = exam.examMode === 'practice';
  const answersOpenAt = isPractice ? null : getClassScheduleForStudent(exam, attempt.className, nowMs).answersOpenAt;
  if (!isPractice && answersOpenAt && nowMs < answersOpenAt) {
    return {
      ok: false,
      status: 403,
      code: 'REVIEW_LOCKED_UNTIL_CLOSE',
      closesAt: answersOpenAt,
      message: 'Chưa đến giờ mở đáp án cho lớp của em, chưa thể xem kết quả chi tiết.',
    };
  }
  const evalRes = evaluateAttemptQuestions(exam, attempt);
  const whyCache = attempt.whyWrongCache || {};
  const review = evalRes.review.map((item) => ({
    ...item,
    whyWrong: whyCache[item.qId] || '',
  }));
  return {
    ok: true,
    attemptId: attempt.id,
    examId: exam.id,
    examTitle: exam.title,
    examMode: exam.examMode === 'practice' ? 'practice' : 'official',
    grade: exam.grade,
    score: attempt.score,
    total: evalRes.total,
    score10: evalRes.score10,
    objectiveScore: evalRes.objectiveScore,
    objectiveMax: evalRes.objectiveMax,
    essayPending: evalRes.essayPending,
    hasStructuredScoring: evalRes.hasStructuredScoring,
    startedAt: attempt.startedAt,
    submittedAt: attempt.submittedAt,
    durationSeconds: attempt.durationSeconds,
    leaveCount: attempt.leaveCount || 0,
    submitReason: attempt.submitReason || 'Tự nộp bài',
    teacherComment: exam.teacherComments?.[attempt.studentId] || '',
    whyWrongCache: whyCache,
    review,
  };
}

export async function saveAttemptWhyWrongCache({ attemptId, whyWrongCache }) {
  if (!attemptId || !whyWrongCache || typeof whyWrongCache !== 'object') return;
  await dbUpdateAttempt(attemptId, { whyWrongCache });
}

export async function saveExamTeacherComment({ examId, studentId, comment }) {
  if (!examId || !studentId) {
    return { ok: false, status: 400, message: 'Thiếu mã đề hoặc mã học sinh.' };
  }
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const teacherComments = { ...(exam.teacherComments || {}), [String(studentId)]: String(comment || '').trim() };
  if (isSupabaseExamConfigured()) {
    await supaExamFetch(`/rest/v1/exams?id=eq.${encodeURIComponent(examId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: { teacher_comments: teacherComments },
    });
  } else {
    const list = readExamsStore();
    const idx = list.findIndex((e) => e.id === examId);
    if (idx >= 0) {
      list[idx] = { ...list[idx], teacherComments };
      writeExamsStore(list);
    }
  }
  return { ok: true, teacherComments };
}

function buildWrongMatchesMap(submitted) {
  // Map attemptId -> [{ studentName, className, sharedCount }] when >= 3 non-blank wrong answers match
  const byExam = new Map();
  for (const a of submitted) {
    if (!a.wrongSignature) continue;
    const set = new Set(String(a.wrongSignature).split('|').filter((tok) => tok && !tok.endsWith(':none')));
    if (set.size < 3) continue;
    if (!byExam.has(a.examId)) byExam.set(a.examId, []);
    byExam.get(a.examId).push({ attempt: a, wrongSet: set });
  }
  const matches = new Map();
  for (const entries of byExam.values()) {
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const A = entries[i];
        const B = entries[j];
        if (A.attempt.studentId === B.attempt.studentId) continue;
        let shared = 0;
        for (const tok of A.wrongSet) {
          if (B.wrongSet.has(tok)) shared += 1;
        }
        if (shared >= 3) {
          if (!matches.has(A.attempt.id)) matches.set(A.attempt.id, []);
          if (!matches.has(B.attempt.id)) matches.set(B.attempt.id, []);
          matches.get(A.attempt.id).push({
            studentName: B.attempt.studentName || 'Học sinh',
            className: B.attempt.className || '—',
            sharedCount: shared,
          });
          matches.get(B.attempt.id).push({
            studentName: A.attempt.studentName || 'Học sinh',
            className: A.attempt.className || '—',
            sharedCount: shared,
          });
        }
      }
    }
  }
  return matches;
}

function computeAttemptFlags(a, exam, wrongMatchesMap) {
  const qCount = exam ? exam.questions.length : (a.total || 1);
  const tooFastThreshold = Math.max(15, qCount * 5);
  const reasons = [];
  const sr = String(a.submitReason || '').trim();
  const isNormalSubmit = !sr || /^tự nộp bài$/i.test(sr) || /^tự nộp khi hết thời gian$/i.test(sr) || /^hết thời gian làm bài$/i.test(sr);
  if (!isNormalSubmit) {
    reasons.push(sr);
  }
  if ((a.durationSeconds || 0) < tooFastThreshold) {
    reasons.push(`Làm quá nhanh (${a.durationSeconds}s < ${tooFastThreshold}s)`);
  }
  if ((a.leaveCount || 0) >= 3) {
    reasons.push(`Rời trang ${a.leaveCount} lần`);
  }
  const matched = wrongMatchesMap.get(a.id);
  if (matched && matched.length > 0) {
    const names = matched.map((m) => `${m.studentName} (${m.className}, ${m.sharedCount} câu)`).join(', ');
    reasons.push(`Chuỗi đáp án sai giống hệt bài của ${names}`);
  }
  return reasons;
}

export async function getAdminExamAttemptsReport() {
  const [exams, submitted] = await Promise.all([dbListExams(), dbListSubmittedAttempts()]);
  const examMap = new Map(exams.map((e) => [e.id, e]));
  const wrongMatchesMap = buildWrongMatchesMap(submitted);

  return submitted.map((a) => {
    const exam = examMap.get(a.examId);
    const reasons = computeAttemptFlags(a, exam, wrongMatchesMap);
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
      submitReason: a.submitReason || '',
      submittedAt: a.submittedAt,
      needsReview: reasons.length > 0,
      reviewReasons: reasons,
    };
  });
}

function parseGradeFromClassSafe(className) {
  const m = String(className || '').trim().match(/^([6-9])/);
  return m ? Number(m[1]) : null;
}

function compareVietnamesePersonNames(fullNameA, fullNameB) {
  const splitParts = (raw) => {
    const clean = String(raw || '').normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!clean) return { given: '', rest: '', full: '' };
    const parts = clean.split(' ');
    const given = parts[parts.length - 1];
    const rest = parts.slice(0, -1).join(' ');
    return { given, rest, full: clean };
  };
  const a = splitParts(fullNameA);
  const b = splitParts(fullNameB);
  const cmpGiven = a.given.localeCompare(b.given, 'vi');
  if (cmpGiven !== 0) return cmpGiven;
  const cmpRest = a.rest.localeCompare(b.rest, 'vi');
  if (cmpRest !== 0) return cmpRest;
  return a.full.localeCompare(b.full, 'vi');
}

export async function buildExamClassReport({ examId, className = '', students = [], nowMs = Date.now() }) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };

  const targetClass = String(className || '').trim();
  const seenIds = new Set();
  const filteredStudents = (Array.isArray(students) ? students : []).filter((s) => {
    if (!s || s.hidden_from_roster === true || s.hiddenFromRoster === true) return false;
    const sid = String(s.id || '').trim();
    if (!sid || seenIds.has(sid)) return false;
    const cls = String(s.class_name || s.className || '').trim();
    const matches = targetClass
      ? cls === targetClass
      : (parseGradeFromClassSafe(cls) ?? Number(s.grade || 0)) === Number(exam.grade);
    if (matches) {
      seenIds.add(sid);
      return true;
    }
    return false;
  });

  filteredStudents.sort((a, b) => {
    const cmp = compareVietnamesePersonNames(a.full_name || a.fullName, b.full_name || b.fullName);
    if (cmp !== 0) return cmp;
    return String(a.class_name || '').localeCompare(String(b.class_name || ''), 'vi', { numeric: true });
  });

  const allSubmitted = (await dbListSubmittedAttempts()).filter((a) => a.examId === examId);
  const wrongMatchesMap = buildWrongMatchesMap(allSubmitted);
  const latestByStudent = new Map();
  for (const a of allSubmitted) {
    const prev = latestByStudent.get(a.studentId);
    if (!prev || (a.submittedAt || 0) > (prev.submittedAt || 0)) {
      latestByStudent.set(a.studentId, a);
    }
  }

  const qCount = exam.questions.length;
  const qCorrectCounts = Array(qCount).fill(0);
  let attemptedCount = 0;
  const scores10 = [];
  const levels = { gioi: 0, kha: 0, tb: 0, yeu: 0 };
  const notAttemptedNames = [];
  const flaggedAttempts = [];
  const detailLocked = Boolean(exam.closesAt && nowMs < exam.closesAt);
  const tfLetters = ['a', 'b', 'c', 'd'];

  const studentReports = filteredStudents.map((s) => {
    const sid = String(s.id || '');
    const fullName = String(s.full_name || s.fullName || 'Học sinh').trim();
    const cls = String(s.class_name || s.className || '').trim();
    const teacherComment = String(exam.teacherComments?.[sid] || '');
    const att = latestByStudent.get(sid);

    if (!att) {
      notAttemptedNames.push(targetClass ? fullName : `${fullName} (${cls})`);
      return {
        studentId: sid,
        fullName,
        className: cls,
        attempted: false,
        teacherComment,
      };
    }

    attemptedCount += 1;
    const { questionOrder, optionOrders } = buildShuffledMapping(exam, att.seed);
    const displayIdxByOrig = new Map();
    questionOrder.forEach((origQi, dIdx) => displayIdxByOrig.set(origQi, dIdx));

    const items = [];
    const ss = exam.scoringStructure || null;
    let totalPoints = 0;
    let totalMaxPoints = 0;
    let essayIdx = 0;
    let essayPending = false;
    const levelBreakdown = {
      nhan_biet: { earned: 0, max: 0 },
      thong_hieu: { earned: 0, max: 0 },
      van_dung: { earned: 0, max: 0 },
    };
    const typeBreakdown = {
      mcq: { earned: 0, max: 0 },
      tf: { earned: 0, max: 0 },
      short: { earned: 0, max: 0 },
      essay: { earned: 0, max: 0 },
    };

    for (let origQi = 0; origQi < qCount; origQi++) {
      const q = materializeQuestion(exam.questions[origQi], att.seed, origQi);
      const optOrder = optionOrders[origQi] || [];
      const displayQi = displayIdxByOrig.get(origQi);
      const rawChosen = (att.answers || {})[q.id] ?? (att.answers || {})[String(displayQi)];
      const curEssayIdx = q.type === 'essay' ? essayIdx++ : 0;
      const { isCorrect, points, maxPoints, essayPending: qPending, reviewItem } = gradeQuestionForReview(q, optOrder, rawChosen, {
        scoringStructure: ss,
        origIdx: origQi,
        essayIdx: curEssayIdx,
        essayGrade: (att.essayGrades || {})[q.id] || null,
      });
      totalPoints += points;
      totalMaxPoints += maxPoints;
      if (qPending) essayPending = true;
      const lvl = q.level || getDefaultQuestionLevel(q.type);
      if (levelBreakdown[lvl]) {
        levelBreakdown[lvl].earned = Math.round((levelBreakdown[lvl].earned + points) * 100) / 100;
        levelBreakdown[lvl].max = Math.round((levelBreakdown[lvl].max + maxPoints) * 100) / 100;
      }
      const bucket = normalizeQuestionTypeBucket(q.type);
      if (typeBreakdown[bucket]) {
        typeBreakdown[bucket].earned = Math.round((typeBreakdown[bucket].earned + points) * 100) / 100;
        typeBreakdown[bucket].max = Math.round((typeBreakdown[bucket].max + maxPoints) * 100) / 100;
      }
      if (isCorrect) {
        qCorrectCounts[origQi] += 1;
      } else if (maxPoints > 0 && points > 0) {
        qCorrectCounts[origQi] += Math.min(1, points / maxPoints);
      }
      let subItems = null;
      if (q.type === 'true_false') {
        const stmts = q.options || [];
        const expected = q.correctBooleans || [];
        const rawArr = rawChosen && typeof rawChosen === 'object' ? rawChosen : {};
        subItems = stmts.map((label, si) => {
          const ch = parseTfBool(rawArr[si]);
          const exp = Boolean(expected[si]);
          return {
            letter: tfLetters[si] || String(si + 1),
            label,
            chosen: ch === null ? '—' : (ch ? 'Đ' : 'S'),
            correct: exp ? 'Đ' : 'S',
            isCorrect: ch !== null && ch === exp,
          };
        });
      }
      items.push({
        qNumber: origQi + 1,
        qId: q.id,
        type: q.type || 'static',
        level: lvl,
        points,
        maxPoints,
        subCorrect: reviewItem.subCorrect ?? null,
        subTotal: reviewItem.subTotal ?? null,
        essayPending: Boolean(qPending),
        promptSummary: q.prompt,
        image: q.image || undefined,
        chosenOption: reviewItem.chosenOption || 'Chưa trả lời',
        correctOption: reviewItem.correctOption || '',
        isCorrect,
        subItems,
      });
    }

    const finalScore = Math.round(totalPoints * 100) / 100;
    const total = ss ? (Math.round(totalMaxPoints * 100) / 100 || 1) : (qCount || att.total || 1);
    const score10 = ss
      ? (total > 0 ? Math.round((finalScore / total) * 10 * 100) / 100 : 0)
      : Math.round((finalScore / total) * 10 * 10) / 10;
    scores10.push(score10);
    if (score10 >= 8) levels.gioi += 1;
    else if (score10 >= 6.5) levels.kha += 1;
    else if (score10 >= 5) levels.tb += 1;
    else levels.yeu += 1;

    const reasons = computeAttemptFlags(att, exam, wrongMatchesMap);
    if (reasons.length > 0) {
      flaggedAttempts.push({
        studentId: sid,
        fullName,
        className: cls,
        score10,
        durationSeconds: att.durationSeconds || 0,
        leaveCount: att.leaveCount || 0,
        reasons,
      });
    }

    return {
      studentId: sid,
      fullName,
      className: cls,
      attempted: true,
      attemptId: att.id,
      submittedAt: att.submittedAt,
      score: finalScore,
      total,
      score10,
      essayPending,
      levelBreakdown,
      typeBreakdown,
      durationSeconds: att.durationSeconds || 0,
      leaveCount: att.leaveCount || 0,
      submitReason: att.submitReason || '',
      needsReview: reasons.length > 0,
      reviewReasons: reasons,
      teacherComment,
      items,
    };
  });

  const questionStats = exam.questions.map((q, qi) => {
    const cc = qCorrectCounts[qi];
    const wc = Math.max(0, attemptedCount - cc);
    const rate = attemptedCount > 0 ? Math.round((cc / attemptedCount) * 1000) / 10 : 0;
    return {
      qNumber: qi + 1,
      qId: q.id,
      prompt: q.promptTemplate || q.prompt || '',
      correctCount: cc,
      wrongCount: wc,
      attemptedCount,
      correctRate: rate,
      isTopWrong: false,
    };
  });

  if (attemptedCount > 0) {
    const topWrong = [...questionStats]
      .filter((qs) => qs.wrongCount > 0)
      .sort((a, b) => (b.wrongCount - a.wrongCount) || (a.qNumber - b.qNumber))
      .slice(0, 3);
    const topSet = new Set(topWrong.map((x) => x.qNumber));
    for (const qs of questionStats) {
      if (topSet.has(qs.qNumber)) qs.isTopWrong = true;
    }
  }

  const avgScore10 = scores10.length
    ? Math.round((scores10.reduce((a, b) => a + b, 0) / scores10.length) * 10) / 10
    : null;
  const maxScore10 = scores10.length ? Math.max(...scores10) : null;
  const minScore10 = scores10.length ? Math.min(...scores10) : null;

  return {
    ok: true,
    exam: sanitizeExamMeta(exam),
    className: targetClass,
    summary: {
      totalStudents: filteredStudents.length,
      attemptedCount,
      notAttemptedCount: filteredStudents.length - attemptedCount,
      notAttemptedNames,
      avgScore10,
      maxScore10,
      minScore10,
      levels,
      detailLocked,
      closesAt: exam.closesAt ?? null,
      isPractice: exam.examMode === 'practice',
    },
    questionStats,
    flaggedAttempts,
    studentReports,
  };
}

export async function quickExamScheduleAction({ examId, action, targetClass = '', nowMs = Date.now() }) {
  if (!examId) return { ok: false, status: 400, message: 'Thiếu mã đề.' };
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề.' };
  const validActions = ['open_now', 'close_now', 'open_answers_now'];
  if (!validActions.includes(action)) {
    return { ok: false, status: 400, message: 'Thao tác nhanh không hợp lệ.' };
  }

  const assigned = Array.isArray(exam.assignedClasses) ? exam.assignedClasses : [];
  const nextSchedules = { ...(exam.classSchedules || {}) };
  let nextClosesAt = exam.closesAt ?? null;
  const cls = String(targetClass || '').trim();
  const targetList = cls ? [cls] : assigned;

  const applyToEntry = (entry) => {
    const cur = { ...(entry || {}) };
    if (action === 'open_now') {
      cur.opensAt = nowMs;
      if (cur.closesAt != null && Number(cur.closesAt) <= nowMs) {
        cur.closesAt = null;
      }
      if (cur.answersOpenAt != null && Number(cur.answersOpenAt) <= nowMs) {
        cur.answersOpenAt = null;
      }
    } else if (action === 'close_now') {
      const oldClose = cur.closesAt != null ? Number(cur.closesAt) : null;
      cur.closesAt = nowMs;
      if (cur.answersOpenAt == null || (oldClose !== null && Number(cur.answersOpenAt) === oldClose) || Number(cur.answersOpenAt) > nowMs) {
        cur.answersOpenAt = nowMs;
      }
    } else if (action === 'open_answers_now') {
      cur.answersOpenAt = nowMs;
      if (cur.closesAt == null || Number(cur.closesAt) > nowMs) {
        cur.closesAt = nowMs;
      }
    }
    return cur;
  };

  if (targetList.length > 0) {
    for (const c of targetList) {
      nextSchedules[c] = applyToEntry(nextSchedules[c]);
    }
    if (!cls) {
      if (action === 'open_now' && nextClosesAt != null && nextClosesAt <= nowMs) nextClosesAt = null;
      if (action === 'close_now' || action === 'open_answers_now') nextClosesAt = nowMs;
    }
  } else {
    if (action === 'open_now' && nextClosesAt != null && nextClosesAt <= nowMs) nextClosesAt = null;
    if (action === 'close_now' || action === 'open_answers_now') nextClosesAt = nowMs;
  }

  const updated = {
    ...exam,
    closesAt: nextClosesAt,
    classSchedules: nextSchedules,
  };
  const saveInfo = await dbUpdateExam(updated);
  return { ok: true, exam: sanitizeExamMeta(updated), schemaWarning: saveInfo?.schemaWarning || null };
}

export async function getExamAttemptCountsByStudent() {
  const counts = {};
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetch('/rest/v1/exam_attempts?select=student_id');
    for (const r of (Array.isArray(rows) ? rows : [])) {
      const sid = String(r.student_id || '').trim();
      if (sid) counts[sid] = (counts[sid] || 0) + 1;
    }
    return counts;
  }
  for (const a of readAttemptsStore()) {
    const sid = String(a.studentId || '').trim();
    if (sid) counts[sid] = (counts[sid] || 0) + 1;
  }
  return counts;
}

export async function mergeStudentExamAttempts({ sourceId, targetId, targetName = '', targetClass = '' }) {
  const src = String(sourceId || '').trim();
  const tgt = String(targetId || '').trim();
  if (!src || !tgt || src === tgt) {
    return { ok: false, status: 400, message: 'Tài khoản nguồn và tài khoản chính không hợp lệ.' };
  }
  let movedAttempts = 0;
  if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetch(`/rest/v1/exam_attempts?student_id=eq.${encodeURIComponent(src)}&select=id`);
    movedAttempts = Array.isArray(rows) ? rows.length : 0;
    if (movedAttempts > 0) {
      const patch = { student_id: tgt };
      if (targetName) patch.student_name = targetName;
      if (targetClass) patch.class_name = targetClass;
      await supaExamFetch(`/rest/v1/exam_attempts?student_id=eq.${encodeURIComponent(src)}`, {
        method: 'PATCH',
        body: patch,
      });
    }
  } else {
    const attempts = readAttemptsStore();
    for (const a of attempts) {
      if (a.studentId === src) {
        a.studentId = tgt;
        if (targetName) a.studentName = targetName;
        if (targetClass) a.className = targetClass;
        movedAttempts += 1;
      }
    }
    if (movedAttempts > 0) writeAttemptsStore(attempts);
  }

  const exams = await dbListExams();
  for (const exam of exams) {
    const tc = exam.teacherComments || {};
    if (tc[src] && !tc[tgt]) {
      tc[tgt] = tc[src];
      exam.teacherComments = tc;
      await dbUpdateExam(exam);
    }
  }

  return { ok: true, movedAttempts };
}

function listEssayQuestionsOfExam(exam) {
  const essayQuestions = [];
  let essayIdx = 0;
  (exam.questions || []).forEach((q, origIdx) => {
    if (q.type === 'essay') {
      essayQuestions.push({
        qId: q.id,
        qNumber: origIdx + 1,
        prompt: q.prompt,
        gradingGuide: q.gradingGuide || '',
        maxPoints: getQuestionMaxPoints(q, exam, origIdx, essayIdx),
      });
      essayIdx += 1;
    }
  });
  return essayQuestions;
}

function getAttemptEssayImages(att, qId) {
  const raw = (att.answers || {})[qId];
  return Array.isArray(raw?.images) ? raw.images : (Array.isArray(raw) ? raw : []);
}

function buildEssayItem(att, eq, { withImages = true } = {}) {
  const images = getAttemptEssayImages(att, eq.qId);
  const eg = (att.essayGrades || {})[eq.qId] || null;
  return {
    qId: eq.qId,
    qNumber: eq.qNumber,
    prompt: eq.prompt,
    gradingGuide: eq.gradingGuide,
    maxPoints: eq.maxPoints,
    images: withImages ? images : undefined,
    imageCount: images.length,
    status: getEssayGradeStatus(eg),
    blank: Boolean(eg?.blank),
    aiSuggestedScore: eg?.aiSuggestedScore ?? null,
    aiSuggestedComment: eg?.aiSuggestedComment || '',
    aiSteps: Array.isArray(eg?.aiSteps) ? eg.aiSteps : [],
    aiGradedAt: eg?.aiGradedAt || null,
    draftScore: eg?.draftScore ?? null,
    draftComment: eg?.draftComment || '',
    confirmedScore: eg?.confirmedScore ?? null,
    confirmedComment: eg?.confirmedComment || '',
    confirmedBy: eg?.confirmedBy || '',
    confirmedAt: eg?.confirmedAt || null,
    published: isEssayGradeFinal(eg),
    publishedAt: eg?.publishedAt || null,
    hideMarks: Boolean(eg?.hideMarks),
    history: Array.isArray(eg?.history) ? eg.history : [],
  };
}

async function listSubmittedAttemptsOfExam(examId) {
  const all = await dbListAttemptsForExam(examId);
  return all.filter((a) => a.status === 'submitted');
}

export async function getEssayGradingList(examId, { withImages = true } = {}) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const essayQuestions = listEssayQuestionsOfExam(exam);
  const submitted = await listSubmittedAttemptsOfExam(examId);
  const attempts = submitted.map((att) => ({
    attemptId: att.id,
    studentId: att.studentId,
    studentName: att.studentName,
    className: att.className,
    score: att.score,
    total: att.total,
    submittedAt: att.submittedAt || null,
    items: essayQuestions.map((eq) => buildEssayItem(att, eq, { withImages })),
  }));
  const summary = { total: 0, none: 0, draft: 0, approved: 0, published: 0 };
  attempts.forEach((a) => a.items.forEach((it) => { summary.total += 1; summary[it.status] += 1; }));
  return { ok: true, exam: sanitizeExamMeta(exam), essayQuestions, attempts, summary };
}

export async function getEssayAttemptDetail({ examId, attemptId }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || attempt.examId !== examId) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const essayQuestions = listEssayQuestionsOfExam(exam);
  return {
    ok: true,
    attempt: {
      attemptId: attempt.id,
      studentId: attempt.studentId,
      studentName: attempt.studentName,
      className: attempt.className,
      score: attempt.score,
      total: attempt.total,
      items: essayQuestions.map((eq) => buildEssayItem(attempt, eq, { withImages: true })),
    },
  };
}

// Dùng cho AI chấm 1 câu của 1 bài (không tải cả lớp).
export async function getEssayItemForGrading({ examId, attemptId, qId }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt || (examId && attempt.examId !== examId)) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const eq = listEssayQuestionsOfExam(exam).find((e) => e.qId === qId);
  if (!eq) return { ok: false, status: 404, message: 'Không tìm thấy câu tự luận.' };
  return { ok: true, exam, attempt, item: buildEssayItem(attempt, eq, { withImages: true }) };
}

function findEssayMaxPoints(exam, qId) {
  const eq = listEssayQuestionsOfExam(exam).find((e) => e.qId === qId);
  return eq ? Number(eq.maxPoints) : null;
}

export async function saveEssayAiProposal({ attemptId, qId, aiSuggestedScore, aiSuggestedComment, aiSteps = null, by = 'AI' }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề.' };
  const maxPts = findEssayMaxPoints(exam, qId) ?? 1;
  const imageCount = getAttemptEssayImages(attempt, qId).length;
  const essayGrades = { ...(attempt.essayGrades || {}) };
  const eg = { ...(essayGrades[qId] || {}) };
  eg.aiSuggestedScore = hasFiniteNumber(aiSuggestedScore) ? Number(aiSuggestedScore) : null;
  eg.aiSuggestedComment = String(aiSuggestedComment || '');
  eg.aiSteps = sanitizeEssaySteps(aiSteps, maxPts, imageCount);
  eg.aiGradedAt = Date.now();
  pushEssayHistory(eg, { action: 'ai', by, score: eg.aiSuggestedScore });
  essayGrades[qId] = eg;
  await dbUpdateAttempt(attempt.id, { essayGrades });
  return { ok: true, essayGrade: eg };
}

export async function saveEssayDraft({ attemptId, qId, draftScore, draftComment = '', blank = false, hideMarks, by = 'admin' }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề.' };
  const maxPts = findEssayMaxPoints(exam, qId);
  if (maxPts === null) return { ok: false, status: 404, message: 'Không tìm thấy câu tự luận.' };
  const essayGrades = { ...(attempt.essayGrades || {}) };
  const eg = { ...(essayGrades[qId] || {}) };
  if (blank) {
    eg.blank = true;
    eg.draftScore = 0;
    eg.draftComment = String(draftComment || 'Bài trắng / không có bài làm cho câu này.');
  } else {
    const n = Number(draftScore);
    if (!Number.isFinite(n) || n < 0 || n > maxPts) {
      return { ok: false, status: 400, message: `Điểm nháp phải từ 0 đến ${maxPts}.` };
    }
    eg.blank = false;
    eg.draftScore = Math.round(n * 100) / 100;
    eg.draftComment = String(draftComment || '');
  }
  if (hideMarks !== undefined) eg.hideMarks = Boolean(hideMarks);
  pushEssayHistory(eg, { action: blank ? 'blank' : 'draft', by, score: eg.draftScore });
  essayGrades[qId] = eg;
  await dbUpdateAttempt(attempt.id, { essayGrades });
  return { ok: true, essayGrade: eg, status: getEssayGradeStatus(eg) };
}

function applyEssayApproval(eg, score, comment, by) {
  const wasFinal = isEssayGradeFinal(eg);
  eg.confirmedScore = Math.round(Number(score) * 100) / 100;
  eg.confirmedComment = String(comment || '');
  eg.confirmedBy = by;
  eg.confirmedAt = Date.now();
  // Đã công bố trước đó thì sửa điểm có hiệu lực ngay; còn lại chờ GV bấm Công bố.
  eg.published = wasFinal;
  pushEssayHistory(eg, { action: 'approve', by, score: eg.confirmedScore });
  return eg;
}

export async function confirmEssayGrade({ attemptId, qId, confirmedScore, confirmedComment = '', confirmedBy = 'admin', hideMarks }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề.' };
  const maxPts = findEssayMaxPoints(exam, qId);
  if (maxPts === null) return { ok: false, status: 404, message: 'Không tìm thấy câu tự luận.' };

  const numScore = Number(confirmedScore);
  if (confirmedScore === '' || confirmedScore === null || !Number.isFinite(numScore) || numScore < 0 || numScore > maxPts) {
    return { ok: false, status: 400, message: `Điểm xác nhận phải từ 0 đến ${maxPts}.` };
  }
  const essayGrades = { ...(attempt.essayGrades || {}) };
  const eg = { ...(essayGrades[qId] || {}) };
  if (hideMarks !== undefined) eg.hideMarks = Boolean(hideMarks);
  applyEssayApproval(eg, numScore, confirmedComment, confirmedBy);
  essayGrades[qId] = eg;

  attempt.essayGrades = essayGrades;
  const evalRes = evaluateAttemptQuestions(exam, attempt);
  await dbUpdateAttempt(attempt.id, {
    essayGrades,
    score: evalRes.finalScore,
    total: evalRes.total,
  });

  return {
    ok: true,
    essayGrade: eg,
    status: getEssayGradeStatus(eg),
    score: evalRes.finalScore,
    total: evalRes.total,
    score10: evalRes.score10,
    essayPending: evalRes.essayPending,
  };
}

// Duyệt hàng loạt: lấy điểm nháp GV (ưu tiên) hoặc điểm AI đề xuất cho các câu chưa duyệt.
export async function approveEssayGradesBulk({ examId, qId = '', attemptIds = null, by = 'admin' }) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const essayQuestions = listEssayQuestionsOfExam(exam).filter((eq) => !qId || eq.qId === qId);
  const idFilter = Array.isArray(attemptIds) && attemptIds.length ? new Set(attemptIds.map(String)) : null;
  const attempts = (await listSubmittedAttemptsOfExam(examId)).filter((a) => !idFilter || idFilter.has(a.id));
  let approved = 0;
  let skipped = 0;
  for (const att of attempts) {
    const essayGrades = { ...(att.essayGrades || {}) };
    let changed = false;
    for (const eq of essayQuestions) {
      const eg = { ...(essayGrades[eq.qId] || {}) };
      if (hasFiniteNumber(eg.confirmedScore)) continue;
      let score = null;
      let comment = '';
      if (eg.blank) { score = 0; comment = eg.draftComment || 'Bài trắng.'; }
      else if (hasFiniteNumber(eg.draftScore)) { score = Number(eg.draftScore); comment = eg.draftComment || eg.aiSuggestedComment || ''; }
      else if (hasFiniteNumber(eg.aiSuggestedScore)) { score = Number(eg.aiSuggestedScore); comment = eg.aiSuggestedComment || ''; }
      if (score === null) { skipped += 1; continue; }
      score = Math.max(0, Math.min(Number(eq.maxPoints), score));
      applyEssayApproval(eg, score, comment, by);
      essayGrades[eq.qId] = eg;
      approved += 1;
      changed = true;
    }
    if (changed) {
      att.essayGrades = essayGrades;
      const evalRes = evaluateAttemptQuestions(exam, att);
      await dbUpdateAttempt(att.id, { essayGrades, score: evalRes.finalScore, total: evalRes.total });
    }
  }
  return { ok: true, approved, skipped };
}

// Công bố: HS chỉ thấy điểm tự luận (và tổng điểm mới) sau bước này.
export async function publishEssayGrades({ examId, attemptIds = null, by = 'admin' }) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const essayQuestions = listEssayQuestionsOfExam(exam);
  const idFilter = Array.isArray(attemptIds) && attemptIds.length ? new Set(attemptIds.map(String)) : null;
  const attempts = (await listSubmittedAttemptsOfExam(examId)).filter((a) => !idFilter || idFilter.has(a.id));
  let publishedItems = 0;
  let publishedStudents = 0;
  let notReadyItems = 0;
  for (const att of attempts) {
    const essayGrades = { ...(att.essayGrades || {}) };
    let changed = false;
    for (const eq of essayQuestions) {
      const eg = essayGrades[eq.qId] ? { ...essayGrades[eq.qId] } : null;
      if (!eg || !hasFiniteNumber(eg.confirmedScore)) { notReadyItems += 1; continue; }
      if (eg.published === false) {
        eg.published = true;
        eg.publishedAt = Date.now();
        pushEssayHistory(eg, { action: 'publish', by, score: Number(eg.confirmedScore) });
        essayGrades[eq.qId] = eg;
        publishedItems += 1;
        changed = true;
      }
    }
    if (changed) {
      publishedStudents += 1;
      att.essayGrades = essayGrades;
      const evalRes = evaluateAttemptQuestions(exam, att);
      await dbUpdateAttempt(att.id, { essayGrades, score: evalRes.finalScore, total: evalRes.total });
    }
  }
  return { ok: true, publishedItems, publishedStudents, notReadyItems };
}

// =========================================================================
// CÁ NHÂN HÓA ÔN TẬP DỰA TRÊN DỮ LIỆU LÀM BÀI THẬT (KHÔNG DÙNG AI ĐỂ TÍNH)
// =========================================================================

// Tên bài tiếng Việt SGK Kết nối tri thức tương ứng 1-1 với số thứ tự bài trong curriculum_data.js
const KNTT_VI_LESSONS = {
  6: {
    1: 'Tập hợp', 2: 'Cách ghi số tự nhiên', 3: 'Thứ tự trong tập hợp các số tự nhiên',
    4: 'Phép cộng và phép trừ số tự nhiên', 5: 'Phép nhân và phép chia số tự nhiên',
    6: 'Lũy thừa với số mũ tự nhiên', 7: 'Thứ tự thực hiện các phép tính',
    8: 'Quan hệ chia hết và tính chất', 9: 'Dấu hiệu chia hết', 10: 'Số nguyên tố',
    11: 'Ước chung. Ước chung lớn nhất', 12: 'Bội chung. Bội chung nhỏ nhất',
    13: 'Tập hợp các số nguyên', 14: 'Phép cộng và phép trừ số nguyên', 15: 'Quy tắc dấu ngoặc',
    16: 'Phép nhân số nguyên', 17: 'Phép chia hết. Ước và bội của một số nguyên',
    18: 'Hình tam giác đều. Hình vuông. Hình lục giác đều',
    19: 'Hình chữ nhật. Hình thoi. Hình bình hành. Hình thang cân',
    20: 'Chu vi và diện tích của một số tứ giác đã học',
    21: 'Hình có trục đối xứng', 22: 'Hình có tâm đối xứng',
    23: 'Mở rộng phân số. Phân số bằng nhau', 24: 'So sánh phân số. Hỗn số dương',
    25: 'Phép cộng và phép trừ phân số', 26: 'Phép nhân và phép chia phân số',
    27: 'Hai bài toán về phân số', 28: 'Số thập phân', 29: 'Tính toán với số thập phân',
    30: 'Làm tròn và ước lượng', 31: 'Một số bài toán về tỉ số và tỉ số phần trăm',
    32: 'Điểm và đường thẳng', 33: 'Điểm nằm giữa hai điểm. Tia',
    34: 'Đoạn thẳng. Độ dài đoạn thẳng', 35: 'Trung điểm của đoạn thẳng',
    36: 'Góc', 37: 'Số đo góc', 38: 'Dữ liệu và thu thập dữ liệu',
    39: 'Bảng thống kê và biểu đồ tranh', 40: 'Biểu đồ cột', 41: 'Biểu đồ cột kép',
    42: 'Kết quả có thể và sự kiện trong trò chơi, thí nghiệm', 43: 'Xác suất thực nghiệm',
  },
  7: {
    1: 'Tập hợp các số hữu tỉ', 2: 'Cộng, trừ, nhân, chia số hữu tỉ',
    3: 'Lũy thừa với số mũ tự nhiên của một số hữu tỉ', 4: 'Thứ tự thực hiện các phép tính. Quy tắc chuyển vế',
    5: 'Làm quen với số thập phân vô hạn tuần hoàn', 6: 'Số vô tỉ. Căn bậc hai số học',
    7: 'Tập hợp các số thực', 8: 'Góc ở vị trí đặc biệt. Tia phân giác của một góc',
    9: 'Hai đường thẳng song song và dấu hiệu nhận biết', 10: 'Tiên đề Euclid. Tính chất của hai đường thẳng song song',
    11: 'Định lí và chứng minh định lí', 12: 'Tổng các góc trong một tam giác',
    13: 'Hai tam giác bằng nhau. Trường hợp bằng nhau thứ nhất của tam giác',
    14: 'Trường hợp bằng nhau thứ hai và thứ ba của tam giác',
    15: 'Các trường hợp bằng nhau của tam giác vuông',
    16: 'Tam giác cân. Đường trung trực của đoạn thẳng',
    17: 'Thu thập và phân loại dữ liệu', 18: 'Biểu đồ hình quạt tròn', 19: 'Biểu đồ đoạn thẳng',
    20: 'Tỉ lệ thức', 21: 'Tính chất của dãy tỉ số bằng nhau',
    22: 'Đại lượng tỉ lệ thuận', 23: 'Đại lượng tỉ lệ nghịch',
    24: 'Biểu thức đại số', 25: 'Đa thức một biến',
    26: 'Phép cộng và phép trừ đa thức một biến', 27: 'Phép nhân đa thức một biến',
    28: 'Phép chia đa thức một biến', 29: 'Làm quen với biến cố', 30: 'Làm quen với xác suất của biến cố',
    31: 'Quan hệ giữa góc và cạnh đối diện trong một tam giác',
    32: 'Quan hệ giữa đường vuông góc và đường xiên',
    33: 'Quan hệ giữa ba cạnh của một tam giác',
    34: 'Sự đồng quy của ba đường trung tuyến, ba đường phân giác trong một tam giác',
    35: 'Sự đồng quy của ba đường trung trực, ba đường cao trong một tam giác',
    36: 'Hình hộp chữ nhật và hình lập phương', 37: 'Hình lăng trụ đứng tam giác và hình lăng trụ đứng tứ giác',
  },
  8: {
    1: 'Đơn thức', 2: 'Đa thức', 3: 'Phép cộng và phép trừ đa thức',
    4: 'Phép nhân đa thức', 5: 'Phép chia đa thức cho đơn thức',
    6: 'Hiệu hai bình phương. Bình phương của một tổng hay một hiệu',
    7: 'Lập phương của một tổng. Lập phương của một hiệu',
    8: 'Tổng và hiệu hai lập phương', 9: 'Phân tích đa thức thành nhân tử',
    10: 'Tứ giác', 11: 'Hình thang cân', 12: 'Hình bình hành', 13: 'Hình chữ nhật',
    14: 'Hình thoi và hình vuông', 15: 'Định lí Thalès trong tam giác',
    16: 'Đường trung bình của tam giác', 17: 'Tính chất đường phân giác của tam giác',
    18: 'Thu thập và phân loại dữ liệu', 19: 'Biểu diễn dữ liệu bằng bảng, biểu đồ',
    20: 'Phân tích số liệu thống kê dựa vào biểu đồ',
    21: 'Phân thức đại số', 22: 'Tính chất cơ bản của phân thức đại số',
    23: 'Phép cộng và phép trừ phân thức đại số', 24: 'Phép nhân và phép chia phân thức đại số',
    25: 'Phương trình bậc nhất một ẩn', 26: 'Giải bài toán bằng cách lập phương trình',
    27: 'Khái niệm hàm số và đồ thị của hàm số', 28: 'Hàm số bậc nhất và đồ thị của hàm số bậc nhất',
    29: 'Hệ số góc của đường thẳng', 30: 'Kết quả có thể và kết quả thuận lợi',
    31: 'Cách tính xác suất của biến cố bằng tỉ số', 32: 'Mối liên hệ giữa xác suất thực nghiệm với xác suất và ứng dụng',
    33: 'Hai tam giác đồng dạng', 34: 'Ba trường hợp đồng dạng của hai tam giác',
    35: 'Định lí Pythagore và ứng dụng', 36: 'Các trường hợp đồng dạng của hai tam giác vuông',
    37: 'Hình đồng dạng', 38: 'Hình chóp tam giác đều', 39: 'Hình chóp tứ giác đều',
  },
  9: {
    1: 'Khái niệm phương trình và hệ hai phương trình bậc nhất hai ẩn',
    2: 'Giải hệ hai phương trình bậc nhất hai ẩn',
    3: 'Giải bài toán bằng cách lập hệ phương trình',
    4: 'Phương trình quy về phương trình bậc nhất một ẩn',
    5: 'Bất đẳng thức và tính chất',
    6: 'Bất phương trình bậc nhất một ẩn',
    7: 'Căn bậc hai và căn thức bậc hai',
    8: 'Khai căn bậc hai với phép nhân và phép chia',
    9: 'Biến đổi đơn giản và rút gọn biểu thức chứa căn thức bậc hai',
    10: 'Căn bậc ba và căn thức bậc ba',
    11: 'Tỉ số lượng giác của góc nhọn',
    12: 'Một số hệ thức giữa cạnh, góc trong tam giác vuông và ứng dụng',
    13: 'Mở đầu về đường tròn',
    14: 'Cung và dây của một đường tròn',
    15: 'Độ dài của cung tròn. Diện tích hình quạt tròn và hình vành khuyên',
    16: 'Vị trí tương đối của đường thẳng và đường tròn',
    17: 'Vị trí tương đối của hai đường tròn',
    18: 'Hàm số y = ax² (a ≠ 0)',
    19: 'Phương trình bậc hai một ẩn',
    20: 'Định lí Viète và ứng dụng',
    21: 'Giải bài toán bằng cách lập phương trình',
    22: 'Bảng tần số và biểu đồ tần số',
    23: 'Bảng tần số tương đối và biểu đồ tần số tương đối',
    24: 'Bảng tần số, tần số tương đối ghép nhóm và biểu đồ',
    25: 'Phép thử ngẫu nhiên và không gian mẫu',
    26: 'Xác suất của biến cố liên quan tới phép thử',
    27: 'Góc nội tiếp',
    28: 'Đường tròn ngoại tiếp và đường tròn nội tiếp của một tam giác',
    29: 'Tứ giác nội tiếp',
    30: 'Đa giác đều',
    31: 'Hình trụ và hình nón',
    32: 'Hình cầu',
  },
};

function normMatchKey(str) {
  return String(str || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const LESSON_INDEX_BY_GRADE = (() => {
  const out = {};
  for (const g of [6, 7, 8, 9]) {
    const gData = CURRICULUM_CATALOG?.[String(g)] || { chapters: [], vocab: [] };
    const byNo = new Map();
    const list = [];
    const vocabByLesson = new Map();
    for (const v of gData.vocab || []) {
      if (!Array.isArray(v) || v.length < 3) continue;
      const lNo = Number(v[2]);
      if (!vocabByLesson.has(lNo)) vocabByLesson.set(lNo, []);
      vocabByLesson.get(lNo).push({ en: String(v[0] || ''), vi: String(v[1] || '') });
    }
    for (const ch of gData.chapters || []) {
      for (const les of ch.lessons || []) {
        const lNo = Number(les.no);
        const coreVi = KNTT_VI_LESSONS[g]?.[lNo] || les.vi || les.en;
        const coreEn = les.en || coreVi;
        const vocs = vocabByLesson.get(lNo) || [];
        const entry = {
          lessonKey: `${g}:bai_${lNo}`,
          grade: g,
          lessonNo: lNo,
          chapterNo: Number(ch.no),
          chapterVi: ch.vi || '',
          chapterEn: ch.en || '',
          coreVi,
          coreEn,
          titleVi: `Bài ${lNo}. ${coreVi}`,
          titleEn: `Lesson ${lNo}. ${coreEn}`,
          shortLabelVi: `Bài ${lNo}`,
          shortLabelEn: `Lesson ${lNo}`,
          normVi: normMatchKey(coreVi),
          normEn: normMatchKey(coreEn),
          vocabNorms: vocs
            .flatMap((it) => [
              { term: it.vi, norm: normMatchKey(it.vi) },
              { term: it.en, norm: normMatchKey(it.en) },
            ])
            .filter((it) => it.norm.length >= 5),
        };
        byNo.set(lNo, entry);
        list.push(entry);
      }
    }
    list.sort((a, b) => a.lessonNo - b.lessonNo);
    out[g] = { byNo, list, chapters: gData.chapters || [] };
  }
  return out;
})();

export function getCurriculumLessonList(grade = 9) {
  const g = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : 9;
  return LESSON_INDEX_BY_GRADE[g]?.list || [];
}

export function normalizeLessonByCurriculum(rawLesson, grade = 9, fallbackTitle = '') {
  const g = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : 9;
  const idx = LESSON_INDEX_BY_GRADE[g];
  const candidate = String(rawLesson || '').trim() || String(fallbackTitle || '').trim();
  if (!candidate) {
    return {
      lessonKey: `${g}:tong_hop`,
      grade: g,
      lessonNo: null,
      chapterNo: null,
      chapterVi: '',
      chapterEn: '',
      titleVi: `Ôn tập tổng hợp Toán ${g}`,
      titleEn: `Grade ${g} General Review`,
      shortLabelVi: `Tổng hợp Toán ${g}`,
      shortLabelEn: `General ${g}`,
      focusHintVi: 'các kiến thức trọng tâm',
      focusHintEn: 'key concepts',
    };
  }

  // 1) Khớp trực tiếp "Bài <số>" hoặc "Lesson <số>"
  const numMatch = candidate.match(/(?:^|\b)(?:Bài|Bai|Lesson)\s*(\d{1,2})(?:\b|[.:])/i);
  if (numMatch && idx) {
    const lNo = Number(numMatch[1]);
    const found = idx.byNo.get(lNo);
    if (found) {
      return {
        lessonKey: found.lessonKey,
        grade: g,
        lessonNo: found.lessonNo,
        chapterNo: found.chapterNo,
        chapterVi: found.chapterVi,
        chapterEn: found.chapterEn,
        titleVi: found.titleVi,
        titleEn: found.titleEn,
        shortLabelVi: found.shortLabelVi,
        shortLabelEn: found.shortLabelEn,
        focusHintVi: found.coreVi.toLowerCase(),
        focusHintEn: found.coreEn.toLowerCase(),
      };
    }
  }

  // 2) Khớp theo tên bài tiếng Việt / tiếng Anh / từ khóa thuật ngữ trong curriculum_data.js
  const normCand = normMatchKey(candidate);
  if (normCand && idx) {
    let best = null;
    let bestScore = 0;
    for (const entry of idx.list) {
      let sc = 0;
      if (entry.normVi && (normCand === entry.normVi || normCand.includes(entry.normVi))) {
        sc = Math.max(sc, 100 + entry.normVi.length);
      } else if (entry.normVi && entry.normVi.includes(normCand) && normCand.length >= 10) {
        sc = Math.max(sc, 80 + normCand.length);
      }
      if (entry.normEn && (normCand === entry.normEn || normCand.includes(entry.normEn))) {
        sc = Math.max(sc, 100 + entry.normEn.length);
      }
      for (const vn of entry.vocabNorms) {
        if (normCand.includes(vn.norm)) {
          sc = Math.max(sc, 30 + vn.norm.length);
        }
      }
      if (sc > bestScore) {
        bestScore = sc;
        best = entry;
      }
    }
    if (best && bestScore >= 36) {
      return {
        lessonKey: best.lessonKey,
        grade: g,
        lessonNo: best.lessonNo,
        chapterNo: best.chapterNo,
        chapterVi: best.chapterVi,
        chapterEn: best.chapterEn,
        titleVi: best.titleVi,
        titleEn: best.titleEn,
        shortLabelVi: best.shortLabelVi,
        shortLabelEn: best.shortLabelEn,
        focusHintVi: best.coreVi.toLowerCase(),
        focusHintEn: best.coreEn.toLowerCase(),
      };
    }
  }

  // 3) Khớp theo Chương (ví dụ: "Kiểm tra 15p Chương I" hoặc "Chương 3")
  const romanMap = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
  const chapMatch = candidate.match(/(?:Chương|Chuong|Chapter)\s*([IVX]+|\d{1,2})\b/i);
  if (chapMatch && idx) {
    const rawCh = chapMatch[1].toLowerCase();
    const chNo = romanMap[rawCh] || Number(rawCh);
    const chObj = idx.chapters.find((c) => Number(c.no) === chNo);
    if (chObj) {
      return {
        lessonKey: `${g}:chuong_${chNo}`,
        grade: g,
        lessonNo: null,
        chapterNo: chNo,
        chapterVi: chObj.vi || '',
        chapterEn: chObj.en || '',
        titleVi: `Chương ${chNo}. ${chObj.vi}`,
        titleEn: `Chapter ${chNo}. ${chObj.en}`,
        shortLabelVi: `Chương ${chNo}`,
        shortLabelEn: `Chapter ${chNo}`,
        focusHintVi: (chObj.vi || 'chương này').toLowerCase(),
        focusHintEn: (chObj.en || 'this chapter').toLowerCase(),
      };
    }
  }

  // 4) Giữ tên đề/chuyên đề tùy chỉnh của giáo viên
  const cleaned = candidate.replace(/\s+/g, ' ').trim().slice(0, 90);
  const slug = normCand.slice(0, 48).replace(/\s+/g, '_') || 'custom';
  return {
    lessonKey: `${g}:custom_${slug}`,
    grade: g,
    lessonNo: null,
    chapterNo: null,
    chapterVi: '',
    chapterEn: '',
    titleVi: cleaned,
    titleEn: cleaned,
    shortLabelVi: cleaned.length > 26 ? `${cleaned.slice(0, 24)}…` : cleaned,
    shortLabelEn: cleaned.length > 26 ? `${cleaned.slice(0, 24)}…` : cleaned,
    focusHintVi: cleaned.toLowerCase(),
    focusHintEn: cleaned.toLowerCase(),
  };
}

export function classifyMasteryLevel(correctQuestions, totalQuestions) {
  const total = Math.max(0, Number(totalQuestions || 0));
  const correct = Math.max(0, Math.min(total, Number(correctQuestions || 0)));
  const accuracyPct = total > 0 ? Math.round((correct / total) * 100) : 0;

  if (total < 5) {
    return {
      masteryLevel: 'chua_du_du_lieu',
      masteryLabelVi: 'Chưa đủ dữ liệu',
      masteryLabelEn: 'Not enough data',
      accuracyPct,
    };
  }
  if (accuracyPct < 50) {
    return {
      masteryLevel: 'can_cung_co',
      masteryLabelVi: 'Cần củng cố',
      masteryLabelEn: 'Needs reinforcement',
      accuracyPct,
    };
  }
  if (accuracyPct < 80) {
    return {
      masteryLevel: 'dang_tien_bo',
      masteryLabelVi: 'Đang tiến bộ',
      masteryLabelEn: 'Improving',
      accuracyPct,
    };
  }
  return {
    masteryLevel: 'vung',
    masteryLabelVi: 'Vững',
    masteryLabelEn: 'Mastered',
    accuracyPct,
  };
}

const VN_TZ_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function toVietnamDayIndex(tsMs) {
  return Math.floor((Number(tsMs) + VN_TZ_OFFSET_MS) / DAY_MS);
}

export function toVietnamDateString(tsMs) {
  const d = new Date(Number(tsMs) + VN_TZ_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function computeStudyStreakVN({
  activityLog = [],
  examAttempts = [],
  practiceResults = [],
  weeklyGoal = 3,
  nowMs = Date.now(),
} = {}) {
  const qualifyingTypes = new Set([
    'chat_question',
    'grade_image',
    'quiz_attempt',
    'exam_submit',
    'exam_attempt',
  ]);
  const activeDays = new Set();

  for (const act of Array.isArray(activityLog) ? activityLog : []) {
    if (!act || !qualifyingTypes.has(String(act.event_type || ''))) continue;
    const ts = act.timestamp != null ? Number(act.timestamp) : Date.parse(act.created_at || '');
    if (Number.isFinite(ts) && ts > 0) activeDays.add(toVietnamDayIndex(ts));
  }
  for (const att of Array.isArray(examAttempts) ? examAttempts : []) {
    const ts = Number(att?.submittedAt || att?.startedAt || Date.parse(att?.createdAt || ''));
    if (Number.isFinite(ts) && ts > 0) activeDays.add(toVietnamDayIndex(ts));
  }
  for (const pr of Array.isArray(practiceResults) ? practiceResults : []) {
    const ts = pr?.timestamp != null ? Number(pr.timestamp) : Date.parse(pr?.created_at || '');
    if (Number.isFinite(ts) && ts > 0) activeDays.add(toVietnamDayIndex(ts));
  }

  const todayIdx = toVietnamDayIndex(nowMs);
  const studiedToday = activeDays.has(todayIdx);
  let streakDays = 0;
  let cursor = studiedToday ? todayIdx : (activeDays.has(todayIdx - 1) ? todayIdx - 1 : -1);
  while (cursor >= 0 && activeDays.has(cursor)) {
    streakDays += 1;
    cursor -= 1;
  }

  // Thứ Hai..Chủ Nhật theo giờ Việt Nam (1970-01-01 = Thứ Năm -> dow = (dayIdx + 3) % 7)
  const dow = ((todayIdx + 3) % 7 + 7) % 7;
  const mondayIdx = todayIdx - dow;
  const weekDaysActive = [];
  let daysThisWeek = 0;
  for (let i = 0; i < 7; i++) {
    const on = activeDays.has(mondayIdx + i);
    weekDaysActive.push(on);
    if (on) daysThisWeek += 1;
  }

  const cleanGoal = [2, 3, 5].includes(Number(weeklyGoal)) ? Number(weeklyGoal) : 3;
  const goalProgressPct = Math.min(100, Math.round((daysThisWeek / cleanGoal) * 100));

  return {
    streakDays,
    studiedToday,
    daysThisWeek,
    weekDaysActive,
    weeklyGoal: cleanGoal,
    goalProgressPct,
    goalReached: daysThisWeek >= cleanGoal,
  };
}

function aggregateStudentLessonsFromRecords({
  grade = 9,
  studentAttempts = [],
  examsById = new Map(),
  practiceResults = [],
  nowMs = Date.now(),
}) {
  const cutoff30d = nowMs - 30 * DAY_MS;
  const bucketMap = new Map();

  const ensureBucket = (lessonInfo) => {
    if (!bucketMap.has(lessonInfo.lessonKey)) {
      bucketMap.set(lessonInfo.lessonKey, {
        ...lessonInfo,
        totalQuestions: 0,
        correctQuestions: 0,
        byLevelRaw: {
          nhan_biet: { correct: 0, total: 0 },
          thong_hieu: { correct: 0, total: 0 },
          van_dung: { correct: 0, total: 0 },
        },
        lastAttemptAtMs: 0,
      });
    }
    return bucketMap.get(lessonInfo.lessonKey);
  };

  for (const att of studentAttempts) {
    if (!att || att.status !== 'submitted') continue;
    const ts = Number(att.submittedAt || att.startedAt || Date.parse(att.createdAt || '') || 0);
    if (!ts || ts < cutoff30d || ts > nowMs + 60_000) continue;
    const exam = examsById.get(att.examId);
    if (!exam || !Array.isArray(exam.questions)) continue;

    const { questionOrder } = buildShuffledMapping(exam, att.seed);
    const evalRes = evaluateAttemptQuestions(exam, att);
    for (let displayQi = 0; displayQi < questionOrder.length; displayQi++) {
      const origQi = questionOrder[displayQi];
      const origQ = exam.questions[origQi];
      const revItem = evalRes.review[displayQi];
      if (!origQ || !revItem) continue;
      if (origQ.type === 'essay' && revItem.essayPending) continue;

      const lessonInfo = normalizeLessonByCurriculum(origQ.lesson, exam.grade || grade, exam.title);
      const lvl = normalizeQuestionLevel(origQ.level, origQ.type);
      const isOk = Boolean(revItem.isCorrect);
      const b = ensureBucket(lessonInfo);
      b.totalQuestions += 1;
      if (isOk) b.correctQuestions += 1;
      b.byLevelRaw[lvl].total += 1;
      if (isOk) b.byLevelRaw[lvl].correct += 1;
      if (ts > b.lastAttemptAtMs) b.lastAttemptAtMs = ts;
    }
  }

  for (const pr of Array.isArray(practiceResults) ? practiceResults : []) {
    if (!pr) continue;
    const ts = pr.timestamp != null ? Number(pr.timestamp) : Date.parse(pr.created_at || '');
    if (!Number.isFinite(ts) || ts < cutoff30d || ts > nowMs + 60_000) continue;
    const details = pr.details && typeof pr.details === 'object' ? pr.details : {};

    if (Array.isArray(details.questions) && details.questions.length > 0) {
      for (const pq of details.questions) {
        const lessonInfo = normalizeLessonByCurriculum(pq.lesson, grade, pr.title || details.summary || '');
        const lvl = normalizeQuestionLevel(pq.level, 'static');
        const isOk = Boolean(pq.isCorrect);
        const b = ensureBucket(lessonInfo);
        b.totalQuestions += 1;
        if (isOk) b.correctQuestions += 1;
        b.byLevelRaw[lvl].total += 1;
        if (isOk) b.byLevelRaw[lvl].correct += 1;
        if (ts > b.lastAttemptAtMs) b.lastAttemptAtMs = ts;
      }
      continue;
    }

    const rawTitle = String(details.lesson || pr.title || details.summary || '').trim();
    if (!rawTitle) continue;
    const total = Math.max(1, Math.round(Number(pr.total ?? details.total ?? details.max ?? 1)));
    const rawScore = Number(pr.score ?? details.score ?? 0);
    const correct = Math.max(0, Math.min(total, Math.round(Number.isFinite(rawScore) ? rawScore : 0)));
    const lvl = normalizeQuestionLevel(details.level, 'static');
    const lessonInfo = normalizeLessonByCurriculum(details.lesson, grade, rawTitle);
    const b = ensureBucket(lessonInfo);
    b.totalQuestions += total;
    b.correctQuestions += correct;
    b.byLevelRaw[lvl].total += total;
    b.byLevelRaw[lvl].correct += correct;
    if (ts > b.lastAttemptAtMs) b.lastAttemptAtMs = ts;
  }

  const fmtLvl = (obj) => ({
    correct: obj.correct,
    total: obj.total,
    accuracyPct: obj.total > 0 ? Math.round((obj.correct / obj.total) * 100) : null,
  });

  const lessons = [...bucketMap.values()].map((b) => {
    const cls = classifyMasteryLevel(b.correctQuestions, b.totalQuestions);
    return {
      lessonKey: b.lessonKey,
      grade: b.grade,
      lessonNo: b.lessonNo,
      chapterNo: b.chapterNo,
      chapterVi: b.chapterVi,
      chapterEn: b.chapterEn,
      titleVi: b.titleVi,
      titleEn: b.titleEn,
      shortLabelVi: b.shortLabelVi,
      shortLabelEn: b.shortLabelEn,
      focusHintVi: b.focusHintVi,
      focusHintEn: b.focusHintEn,
      totalQuestions: b.totalQuestions,
      correctQuestions: b.correctQuestions,
      accuracyPct: cls.accuracyPct,
      masteryLevel: cls.masteryLevel,
      masteryLabelVi: cls.masteryLabelVi,
      masteryLabelEn: cls.masteryLabelEn,
      byLevel: {
        NB: fmtLvl(b.byLevelRaw.nhan_biet),
        TH: fmtLvl(b.byLevelRaw.thong_hieu),
        VD: fmtLvl(b.byLevelRaw.van_dung),
      },
      lastAttemptAtMs: b.lastAttemptAtMs,
      lastAttemptAt: b.lastAttemptAtMs ? new Date(b.lastAttemptAtMs).toISOString() : null,
    };
  });

  lessons.sort((a, b) => {
    if (a.lessonNo !== null && b.lessonNo !== null) return a.lessonNo - b.lessonNo;
    if (a.lessonNo !== null) return -1;
    if (b.lessonNo !== null) return 1;
    return a.titleVi.localeCompare(b.titleVi, 'vi');
  });

  return lessons;
}

function matchTeacherResourcesForLesson({
  lessonKey,
  chapterNo,
  grade,
  desiredLevels = null,
  teacherLectures = [],
  teacherPractices = [],
  teacherPracticeExams = [],
}) {
  const matchedLectures = [];
  const matchedPractices = [];
  const matchedTrialExams = [];

  for (const lec of teacherLectures) {
    if (lec.grade && lec.grade !== 'all' && Number(lec.grade) !== Number(grade)) continue;
    const info = normalizeLessonByCurriculum('', grade, lec.title);
    if (info.lessonKey === lessonKey || (chapterNo && info.chapterNo === chapterNo)) {
      matchedLectures.push({
        kind: 'lecture',
        id: lec.id,
        title: lec.title,
        exact: info.lessonKey === lessonKey,
      });
    }
  }
  matchedLectures.sort((a, b) => Number(b.exact) - Number(a.exact));

  for (const prac of teacherPractices) {
    if (prac.grade && prac.grade !== 'all' && Number(prac.grade) !== Number(grade)) continue;
    const info = normalizeLessonByCurriculum('', grade, prac.title);
    if (info.lessonKey === lessonKey || (chapterNo && info.chapterNo === chapterNo)) {
      matchedPractices.push({
        kind: 'practice',
        id: prac.id,
        title: prac.title,
        exact: info.lessonKey === lessonKey,
      });
    }
  }
  matchedPractices.sort((a, b) => Number(b.exact) - Number(a.exact));

  for (const ex of teacherPracticeExams) {
    if (Number(ex.grade) !== Number(grade)) continue;
    const qs = Array.isArray(ex.questions) ? ex.questions : [];
    let hasLesson = false;
    let hasDesiredLvl = !desiredLevels || desiredLevels.length === 0;
    const examInfo = normalizeLessonByCurriculum('', grade, ex.title);
    if (examInfo.lessonKey === lessonKey) hasLesson = true;

    for (const q of qs) {
      const qInfo = normalizeLessonByCurriculum(q.lesson, grade, ex.title);
      const qLvl = normalizeQuestionLevel(q.level, q.type);
      if (qInfo.lessonKey === lessonKey) {
        hasLesson = true;
        if (desiredLevels && desiredLevels.includes(qLvl)) hasDesiredLvl = true;
      }
    }
    if (hasLesson || (chapterNo && examInfo.chapterNo === chapterNo)) {
      matchedTrialExams.push({
        kind: 'practice_exam',
        id: ex.id,
        title: ex.title,
        exact: hasLesson && hasDesiredLvl,
      });
    }
  }
  matchedTrialExams.sort((a, b) => Number(b.exact) - Number(a.exact));

  return {
    lecture: matchedLectures[0] || null,
    practice: matchedTrialExams[0] || matchedPractices[0] || null,
  };
}

export function buildDailyStudyRecommendations({
  lessons = [],
  grade = 9,
  studentClass = '',
  teacherLectures = [],
  teacherPractices = [],
  allExams = [],
  nowMs = Date.now(),
} = {}) {
  const g = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : 9;
  const teacherPracticeExams = (Array.isArray(allExams) ? allExams : []).filter((ex) => {
    if (ex.examMode !== 'practice' || Number(ex.grade) !== g) return false;
    const sched = getClassScheduleForStudent(ex, studentClass, nowMs);
    return sched.allowed && !sched.closed && !sched.notOpenedYet;
  });

  const recs = [];
  const usedLessonKeys = new Set();

  const weakLessons = lessons
    .filter((l) => l.masteryLevel === 'can_cung_co')
    .sort((a, b) => a.accuracyPct - b.accuracyPct || b.totalQuestions - a.totalQuestions);

  const improvingLessons = lessons
    .filter((l) => l.masteryLevel === 'dang_tien_bo')
    .sort((a, b) => a.accuracyPct - b.accuracyPct);

  const masteredLessons = lessons.filter((l) => l.masteryLevel === 'vung');
  const evaluatedCount = weakLessons.length + improvingLessons.length + masteredLessons.length;

  // 1) Bài "Cần củng cố" (<50%): mở lại bài giảng Phần 1 + bài ôn mức NB/TH + nhắc dùng chế độ Gia sư 3 mức
  for (const m of weakLessons) {
    if (recs.length >= 3) break;
    usedLessonKeys.add(m.lessonKey);
    const resMatch = matchTeacherResourcesForLesson({
      lessonKey: m.lessonKey,
      chapterNo: m.chapterNo,
      grade: g,
      desiredLevels: ['nhan_biet', 'thong_hieu'],
      teacherLectures,
      teacherPractices,
      teacherPracticeExams,
    });
    const actions = [];
    if (resMatch.lecture) actions.push(resMatch.lecture);
    if (resMatch.practice) actions.push(resMatch.practice);
    recs.push({
      type: 'reinforce',
      lessonKey: m.lessonKey,
      lessonTitleVi: m.titleVi,
      lessonTitleEn: m.titleEn,
      targetLevels: ['NB', 'TH'],
      remindTutorMode: true,
      reasonVi: `Em làm đúng ${m.correctQuestions}/${m.totalQuestions} câu (${m.accuracyPct}%) ở ${m.titleVi} – mình mở lại bài giảng Phần 1, làm bài ôn mức Nhận biết / Thông hiểu và bật Chế độ Gia sư 3 mức để nắm chắc phần ${m.focusHintVi} nhé.`,
      reasonEn: `You got ${m.correctQuestions}/${m.totalQuestions} (${m.accuracyPct}%) in ${m.titleEn} – review the Part 1 lesson, practise Recognition / Understanding questions, and use 3-level Tutor Mode.`,
      resources: actions,
    });
  }

  // 2) Bài "Đang tiến bộ" (50–79%): bài ôn mức TH/VD của bài đó
  for (const m of improvingLessons) {
    if (recs.length >= 3) break;
    usedLessonKeys.add(m.lessonKey);
    const resMatch = matchTeacherResourcesForLesson({
      lessonKey: m.lessonKey,
      chapterNo: m.chapterNo,
      grade: g,
      desiredLevels: ['thong_hieu', 'van_dung'],
      teacherLectures,
      teacherPractices,
      teacherPracticeExams,
    });
    const actions = [];
    if (resMatch.practice) actions.push(resMatch.practice);
    else if (resMatch.lecture) actions.push(resMatch.lecture);
    recs.push({
      type: 'improve',
      lessonKey: m.lessonKey,
      lessonTitleVi: m.titleVi,
      lessonTitleEn: m.titleEn,
      targetLevels: ['TH', 'VD'],
      remindTutorMode: false,
      reasonVi: `Em làm đúng ${m.correctQuestions}/${m.totalQuestions} câu (${m.accuracyPct}%) ở ${m.titleVi} – mình luyện thêm bài ôn mức Thông hiểu & Vận dụng do thầy cô đăng để lên mức Vững nhé.`,
      reasonEn: `You got ${m.correctQuestions}/${m.totalQuestions} (${m.accuracyPct}%) in ${m.titleEn} – practise Understanding & Application exercises posted by your teacher to reach Mastered.`,
      resources: actions,
    });
  }

  // 3) Ôn giãn cách: bài đã học nhưng lâu hơn 7 ngày chưa ôn lại
  const staleLessons = lessons
    .filter((l) => l.lastAttemptAtMs > 0 && (nowMs - l.lastAttemptAtMs) > 7 * DAY_MS && !usedLessonKeys.has(l.lessonKey))
    .sort((a, b) => a.lastAttemptAtMs - b.lastAttemptAtMs);

  for (const m of staleLessons) {
    if (recs.length >= 3) break;
    usedLessonKeys.add(m.lessonKey);
    const daysAgo = Math.floor((nowMs - m.lastAttemptAtMs) / DAY_MS);
    const resMatch = matchTeacherResourcesForLesson({
      lessonKey: m.lessonKey,
      chapterNo: m.chapterNo,
      grade: g,
      desiredLevels: ['thong_hieu', 'van_dung'],
      teacherLectures,
      teacherPractices,
      teacherPracticeExams,
    });
    const actions = [];
    if (resMatch.practice) actions.push(resMatch.practice);
    if (resMatch.lecture) actions.push(resMatch.lecture);
    recs.push({
      type: 'spaced_review',
      lessonKey: m.lessonKey,
      lessonTitleVi: m.titleVi,
      lessonTitleEn: m.titleEn,
      targetLevels: ['TH'],
      remindTutorMode: false,
      reasonVi: `Đã ${daysAgo} ngày em chưa ôn lại ${m.titleVi} (lần trước đúng ${m.correctQuestions}/${m.totalQuestions} câu) – mình ôn giãn cách lại bài này để nhớ lâu hơn nhé.`,
      reasonEn: `It has been ${daysAgo} days since you practised ${m.titleEn} (${m.correctQuestions}/${m.totalQuestions} last time) – do a spaced review to retain it long-term.`,
      resources: actions,
    });
  }

  // 4) Mọi bài đã đánh giá đều "Vững": gợi ý câu Vận dụng / thử thách của bài đang học hoặc bài tiếp theo trong chương trình
  if (evaluatedCount > 0 && weakLessons.length === 0 && improvingLessons.length === 0 && recs.length < 3) {
    const latestMastered = [...masteredLessons].sort((a, b) => b.lastAttemptAtMs - a.lastAttemptAtMs)[0];
    if (latestMastered) {
      const vdMatch = matchTeacherResourcesForLesson({
        lessonKey: latestMastered.lessonKey,
        chapterNo: latestMastered.chapterNo,
        grade: g,
        desiredLevels: ['van_dung'],
        teacherLectures,
        teacherPractices,
        teacherPracticeExams,
      });
      recs.push({
        type: 'challenge_vd',
        lessonKey: latestMastered.lessonKey,
        lessonTitleVi: latestMastered.titleVi,
        lessonTitleEn: latestMastered.titleEn,
        targetLevels: ['VD'],
        remindTutorMode: false,
        reasonVi: `Xuất sắc! Em đã nắm vững ${latestMastered.titleVi} (đúng ${latestMastered.correctQuestions}/${latestMastered.totalQuestions} câu, ${latestMastered.accuracyPct}%) – thử sức các câu Vận dụng trong đề ôn của thầy cô nhé!`,
        reasonEn: `Awesome! You mastered ${latestMastered.titleEn} (${latestMastered.correctQuestions}/${latestMastered.totalQuestions}, ${latestMastered.accuracyPct}%) – challenge yourself with Application questions from your teacher's sets!`,
        resources: [vdMatch.practice, vdMatch.lecture].filter(Boolean),
      });

      if (recs.length < 3 && latestMastered.lessonNo !== null) {
        const catalogList = getCurriculumLessonList(g);
        const nextEntry = catalogList.find((it) => it.lessonNo > latestMastered.lessonNo);
        if (nextEntry) {
          const nextMatch = matchTeacherResourcesForLesson({
            lessonKey: nextEntry.lessonKey,
            chapterNo: nextEntry.chapterNo,
            grade: g,
            desiredLevels: ['nhan_biet', 'thong_hieu'],
            teacherLectures,
            teacherPractices,
            teacherPracticeExams,
          });
          recs.push({
            type: 'next_lesson',
            lessonKey: nextEntry.lessonKey,
            lessonTitleVi: nextEntry.titleVi,
            lessonTitleEn: nextEntry.titleEn,
            targetLevels: ['NB', 'TH'],
            remindTutorMode: false,
            reasonVi: `Mọi bài đã làm đều đạt mức Vững – em có thể xem trước bài tiếp theo trong chương trình là ${nextEntry.titleVi} từ tài liệu thầy cô đã đăng nhé.`,
            reasonEn: `All completed lessons are Mastered – preview the next lesson in the curriculum (${nextEntry.titleEn}) from your teacher's materials.`,
            resources: [nextMatch.lecture, nextMatch.practice].filter(Boolean),
          });
        }
      }
    }
  }

  // 5) Nếu học sinh mới làm < 5 câu (Chưa đủ dữ liệu) và chưa có gợi ý nào ở trên
  if (recs.length === 0) {
    const partial = lessons.find((l) => l.masteryLevel === 'chua_du_du_lieu');
    if (partial) {
      const rem = Math.max(1, 5 - partial.totalQuestions);
      const pMatch = matchTeacherResourcesForLesson({
        lessonKey: partial.lessonKey,
        chapterNo: partial.chapterNo,
        grade: g,
        desiredLevels: ['nhan_biet', 'thong_hieu'],
        teacherLectures,
        teacherPractices,
        teacherPracticeExams,
      });
      recs.push({
        type: 'collect_data',
        lessonKey: partial.lessonKey,
        lessonTitleVi: partial.titleVi,
        lessonTitleEn: partial.titleEn,
        targetLevels: ['NB', 'TH'],
        remindTutorMode: false,
        reasonVi: `Em mới làm ${partial.totalQuestions}/5 câu ở ${partial.titleVi} – hãy làm thêm ít nhất ${rem} câu trong đề Làm thử hoặc đề ôn của thầy cô để hệ thống đánh giá chính xác mức độ nắm vững nhé.`,
        reasonEn: `You have completed ${partial.totalQuestions}/5 questions in ${partial.titleEn} – answer at least ${rem} more in your teacher's practice tests to unlock your mastery rating.`,
        resources: [pMatch.practice, pMatch.lecture].filter(Boolean),
      });
    } else {
      const samplePracticeExam = teacherPracticeExams[0];
      const samplePractice = teacherPractices.find((p) => !p.grade || p.grade === 'all' || Number(p.grade) === g);
      const sampleLecture = teacherLectures.find((l) => !l.grade || l.grade === 'all' || Number(l.grade) === g);
      const starterResources = [];
      if (sampleLecture) starterResources.push({ kind: 'lecture', id: sampleLecture.id, title: sampleLecture.title });
      if (samplePracticeExam) starterResources.push({ kind: 'practice_exam', id: samplePracticeExam.id, title: samplePracticeExam.title });
      else if (samplePractice) starterResources.push({ kind: 'practice', id: samplePractice.id, title: samplePractice.title });
      recs.push({
        type: 'starter',
        lessonKey: `${g}:starter`,
        lessonTitleVi: `Toán ${g}`,
        lessonTitleEn: `Grade ${g} Math`,
        targetLevels: ['NB', 'TH'],
        remindTutorMode: true,
        reasonVi: `Em chưa có bài làm nào trong 30 ngày qua – hãy bắt đầu với bài giảng Phần 1 hoặc một đề Làm thử của thầy cô giao cho khối ${g} nhé!`,
        reasonEn: `No practice records in the last 30 days – start with a Part 1 lesson or a teacher-assigned Practice test for Grade ${g}!`,
        resources: starterResources,
      });
    }
  }

  return recs.slice(0, 3);
}

export async function computeStudentMasteryReport({
  studentId,
  studentName = '',
  className = '',
  grade = 9,
  practiceResults = [],
  activityLog = [],
  weeklyGoal = 3,
  teacherLectures = [],
  teacherPractices = [],
  examsOverride = null,
  attemptsOverride = null,
  nowMs = Date.now(),
}) {
  const cleanSid = String(studentId || '').trim();
  const g = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : 9;
  const allExams = Array.isArray(examsOverride) ? examsOverride : await dbListExams();
  const examsById = new Map(allExams.map((e) => [e.id, e]));

  let studentAttempts = [];
  if (Array.isArray(attemptsOverride)) {
    studentAttempts = attemptsOverride.filter((a) => a.studentId === cleanSid && a.status === 'submitted');
  } else if (isSupabaseExamConfigured()) {
    const rows = await supaExamFetch(
      `/rest/v1/exam_attempts?student_id=eq.${encodeURIComponent(cleanSid)}&status=eq.submitted&order=submitted_at.desc&select=*`
    );
    studentAttempts = Array.isArray(rows) ? rows.map(mapAttemptRow) : [];
  } else {
    studentAttempts = readAttemptsStore().filter((a) => a.studentId === cleanSid && a.status === 'submitted');
  }

  const lessons = aggregateStudentLessonsFromRecords({
    grade: g,
    studentAttempts,
    examsById,
    practiceResults,
    nowMs,
  });

  const recommendations = buildDailyStudyRecommendations({
    lessons,
    grade: g,
    studentClass: className,
    teacherLectures,
    teacherPractices,
    allExams,
    nowMs,
  });

  const streak = computeStudyStreakVN({
    activityLog,
    examAttempts: studentAttempts,
    practiceResults,
    weeklyGoal,
    nowMs,
  });

  return {
    ok: true,
    windowDays: 30,
    student: {
      id: cleanSid,
      full_name: studentName,
      class_name: className,
      grade: g,
    },
    lessons,
    recommendations,
    streak,
  };
}

export async function computeClassMasteryMatrix({
  className = '',
  grade = null,
  students = [],
  batchPracticeByUser = new Map(),
  onlyNeedSupport = false,
  examsOverride = null,
  attemptsOverride = null,
  nowMs = Date.now(),
}) {
  const cleanClass = String(className || '').trim();
  const parsedClassGrade = cleanClass.match(/^([6-9])\//) ? Number(cleanClass[0]) : null;
  const resolvedGrade = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : (parsedClassGrade || 9);

  const roster = (Array.isArray(students) ? students : [])
    .filter((s) => {
      if (!s || s.role === 'admin' || s.hidden_from_roster) return false;
      const sCls = String(s.class_name || '').trim();
      if (cleanClass) return sCls === cleanClass;
      if (grade) return sCls.startsWith(`${resolvedGrade}/`);
      return true;
    })
    .slice()
    .sort((a, b) => {
      const cmpCls = String(a.class_name || '').localeCompare(String(b.class_name || ''), 'vi', { numeric: true });
      if (cmpCls !== 0) return cmpCls;
      return String(a.full_name || '').localeCompare(String(b.full_name || ''), 'vi');
    });

  const allExams = Array.isArray(examsOverride) ? examsOverride : await dbListExams();
  const examsById = new Map(allExams.map((e) => [e.id, e]));
  const allSubmitted = Array.isArray(attemptsOverride) ? attemptsOverride : await dbListSubmittedAttempts();
  const attemptsByStudent = new Map();
  for (const att of allSubmitted) {
    if (!att || att.status !== 'submitted') continue;
    if (!attemptsByStudent.has(att.studentId)) attemptsByStudent.set(att.studentId, []);
    attemptsByStudent.get(att.studentId).push(att);
  }

  const lessonColsMap = new Map();
  // Đưa sẵn các bài từ đề giao cho lớp để bảng luôn hiển thị cột bài dù lớp mới bắt đầu làm
  for (const ex of allExams) {
    if (Number(ex.grade) !== resolvedGrade) continue;
    if (cleanClass && Array.isArray(ex.assignedClasses) && ex.assignedClasses.length > 0 && !ex.assignedClasses.includes(cleanClass)) {
      continue;
    }
    for (const q of ex.questions || []) {
      const info = normalizeLessonByCurriculum(q.lesson, ex.grade || resolvedGrade, ex.title);
      if (!lessonColsMap.has(info.lessonKey)) lessonColsMap.set(info.lessonKey, info);
    }
  }

  const studentRows = roster.map((stu) => {
    const stuGrade = String(stu.class_name || '').match(/^([6-9])\//) ? Number(String(stu.class_name)[0]) : resolvedGrade;
    const bundle = batchPracticeByUser.get(stu.id) || { practice_results: [] };
    const lessons = aggregateStudentLessonsFromRecords({
      grade: stuGrade,
      studentAttempts: attemptsByStudent.get(stu.id) || [],
      examsById,
      practiceResults: bundle.practice_results || [],
      nowMs,
    });
    const cells = {};
    let totalQuestions = 0;
    let correctQuestions = 0;
    let weakLessonsCount = 0;
    let improvingLessonsCount = 0;
    let masteredLessonsCount = 0;

    for (const les of lessons) {
      cells[les.lessonKey] = les;
      totalQuestions += les.totalQuestions;
      correctQuestions += les.correctQuestions;
      if (les.masteryLevel === 'can_cung_co') weakLessonsCount += 1;
      else if (les.masteryLevel === 'dang_tien_bo') improvingLessonsCount += 1;
      else if (les.masteryLevel === 'vung') masteredLessonsCount += 1;
      if (!lessonColsMap.has(les.lessonKey)) {
        lessonColsMap.set(les.lessonKey, {
          lessonKey: les.lessonKey,
          grade: les.grade,
          lessonNo: les.lessonNo,
          chapterNo: les.chapterNo,
          titleVi: les.titleVi,
          titleEn: les.titleEn,
          shortLabelVi: les.shortLabelVi,
          shortLabelEn: les.shortLabelEn,
        });
      }
    }

    const overallAccuracyPct = totalQuestions > 0 ? Math.round((correctQuestions / totalQuestions) * 100) : 0;
    const needsSupport = weakLessonsCount > 0 || (totalQuestions >= 5 && overallAccuracyPct < 50);

    return {
      id: stu.id,
      full_name: stu.full_name,
      class_name: stu.class_name || '',
      totalQuestions,
      correctQuestions,
      overallAccuracyPct,
      weakLessonsCount,
      improvingLessonsCount,
      masteredLessonsCount,
      needsSupport,
      cells,
    };
  });

  const lessonsCols = [...lessonColsMap.values()].sort((a, b) => {
    if (a.lessonNo !== null && b.lessonNo !== null) return a.lessonNo - b.lessonNo;
    if (a.lessonNo !== null) return -1;
    if (b.lessonNo !== null) return 1;
    return String(a.titleVi || '').localeCompare(String(b.titleVi || ''), 'vi');
  });

  const filteredStudents = onlyNeedSupport ? studentRows.filter((s) => s.needsSupport) : studentRows;

  return {
    ok: true,
    windowDays: 30,
    className: cleanClass,
    grade: resolvedGrade,
    lessons: lessonsCols,
    students: filteredStudents,
    summary: {
      totalStudents: studentRows.length,
      needSupportCount: studentRows.filter((s) => s.needsSupport).length,
    },
  };
}


// ===== Bảng xếp hạng lớp: lấy bài điểm cao nhất của mỗi học sinh =====
function shortStudentName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 2) return parts.join(' ') || 'Học sinh';
  return parts.slice(-2).join(' ');
}

export async function getExamLeaderboard({ examId, className = '', studentId = '', topN = 10 }) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const cls = String(className || '').trim();
  const attempts = (await dbListAttemptsForExam(examId))
    .filter((a) => a.status === 'submitted' && (!cls || String(a.className || '').trim() === cls));
  const best = new Map();
  for (const a of attempts) {
    let score10 = 0;
    try { score10 = Number(evaluateAttemptQuestions(exam, a).score10) || 0; } catch { score10 = 0; }
    const cur = best.get(a.studentId);
    const dur = Number(a.durationSeconds || 0);
    if (!cur || score10 > cur.score10 || (score10 === cur.score10 && dur < cur.durationSeconds)) {
      best.set(a.studentId, { studentId: a.studentId, name: a.studentName, score10, durationSeconds: dur, submittedAt: Number(a.submittedAt || 0) });
    }
  }
  const ranked = [...best.values()].sort((x, y) => (y.score10 - x.score10) || (x.durationSeconds - y.durationSeconds) || (x.submittedAt - y.submittedAt));
  let lastScore = null; let lastDur = null; let lastRank = 0;
  ranked.forEach((r, i) => {
    if (r.score10 !== lastScore || r.durationSeconds !== lastDur) { lastRank = i + 1; lastScore = r.score10; lastDur = r.durationSeconds; }
    r.rank = lastRank;
  });
  const meIdx = studentId ? ranked.findIndex((r) => r.studentId === studentId) : -1;
  const pub = (r) => ({
    rank: r.rank,
    name: shortStudentName(r.name),
    score10: r.score10,
    durationSeconds: r.durationSeconds,
    isMe: Boolean(studentId) && r.studentId === studentId,
  });
  return {
    ok: true,
    examId: exam.id,
    examTitle: exam.title,
    className: cls,
    participants: ranked.length,
    top: ranked.slice(0, Math.max(1, topN)).map(pub),
    me: meIdx >= 0 ? pub(ranked[meIdx]) : null,
  };
}

// ===== Danh sách học sinh chưa nộp bài theo lớp =====
export async function buildNotSubmittedReport({ examId, students = [], nowMs = Date.now() }) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
  const assigned = Array.isArray(exam.assignedClasses) ? exam.assignedClasses.map((c) => String(c).trim()).filter(Boolean) : [];
  const gradePrefix = String(exam.grade);
  const pool = (students || []).filter((st) => {
    if (!st || st.role === 'admin' || st.hidden_from_roster || st.hiddenFromRoster) return false;
    const cls = String(st.class_name || '').trim();
    if (!cls) return false;
    if (assigned.length) return assigned.includes(cls);
    return cls.split('/')[0] === gradePrefix;
  });
  const attempts = await dbListAttemptsForExam(examId);
  const submitted = new Set(attempts.filter((a) => a.status === 'submitted').map((a) => a.studentId));
  const inProgress = new Set(attempts.filter((a) => a.status === 'in_progress' && Number(a.expiresAt || 0) > nowMs).map((a) => a.studentId));
  const lastWord = (n) => String(n || '').trim().split(/\s+/).slice(-1)[0] || '';
  const rows = pool
    .filter((st) => !submitted.has(st.id))
    .map((st) => ({
      fullName: String(st.full_name || '').trim(),
      className: String(st.class_name || '').trim(),
      status: inProgress.has(st.id) ? 'Đang làm bài' : 'Chưa làm / Chưa nộp',
    }))
    .sort((a, b) => a.className.localeCompare(b.className, 'vi', { numeric: true })
      || lastWord(a.fullName).localeCompare(lastWord(b.fullName), 'vi')
      || a.fullName.localeCompare(b.fullName, 'vi'));
  const classes = assigned.length
    ? assigned
    : [...new Set(pool.map((st) => String(st.class_name || '').trim()))].sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }));
  const perClass = classes.map((c) => ({
    className: c,
    total: pool.filter((st) => String(st.class_name || '').trim() === c).length,
    notSubmitted: rows.filter((r) => r.className === c).length,
  }));
  return {
    ok: true,
    examId: exam.id,
    examTitle: exam.title,
    grade: exam.grade,
    classes,
    totalStudents: pool.length,
    submittedCount: pool.length - rows.length,
    notSubmittedCount: rows.length,
    perClass,
    rows,
  };
}

// Dữ liệu một bài làm cho AI nhận xét / giải thích (chỉ khi đã được xem đáp án)
export async function getAttemptAiContext({ attemptId, studentId, nowMs = Date.now() }) {
  const r = await getExamReviewAfterClose({ attemptId, studentId, nowMs });
  if (!r.ok) return r;
  const exam = await dbGetExamById(r.examId);
  const lessonById = new Map((exam?.questions || []).map((q) => [q.id, q.lesson || '']));
  r.review = (r.review || []).map((it) => ({ ...it, lesson: lessonById.get(it.qId) || '' }));
  return r;
}
