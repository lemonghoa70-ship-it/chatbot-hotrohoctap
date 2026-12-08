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
import { isShortAnswerMatch, sanitizeSvg } from './examParser.js';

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
    examMode: (row.exam_mode ?? row.examMode) === 'practice' ? 'practice' : 'official',
    durationMinutes: Number(row.duration_minutes ?? row.durationMinutes ?? 15),
    singleAttempt: Boolean(row.single_attempt ?? row.singleAttempt),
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
    const validLevels = ['nhan_biet', 'thong_hieu', 'van_dung'];
    const level = validLevels.includes(q.level) ? q.level : getDefaultQuestionLevel(qType);
    return {
      id: String(q.id || `q_${idx + 1}`),
      type: qType,
      level,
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

  await dbSaveExam(exam);
  return { ok: true, exam: sanitizeExamMeta(exam) };
}

export async function updateExam({
  id,
  title,
  grade = 9,
  examMode = undefined,
  durationMinutes = 20,
  singleAttempt = false,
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
  await dbUpdateExam(updated);
  return { ok: true, exam: sanitizeExamMeta(updated) };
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

function gradeQuestionForReview(q, optOrder, rawChosen, ctx = {}) {
  const ss = ctx.scoringStructure || null;
  const maxPoints = ss ? getQuestionMaxPoints(q, { scoringStructure: ss }, ctx.origIdx || 0, ctx.essayIdx || 0) : 1;
  const level = q.level || getDefaultQuestionLevel(q.type);

  if (q.type === 'essay') {
    const studentImages = Array.isArray(rawChosen?.images)
      ? rawChosen.images
      : (Array.isArray(rawChosen) ? rawChosen : []);
    const eg = ctx.essayGrade || null;
    const isConfirmed = eg && eg.confirmedScore !== undefined && eg.confirmedScore !== null && Number.isFinite(Number(eg.confirmedScore));
    const points = isConfirmed ? Math.round(Number(eg.confirmedScore) * 100) / 100 : 0;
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
        confirmedComment: eg?.confirmedComment || '',
        aiSuggestedScore: eg?.aiSuggestedScore ?? null,
        aiSuggestedComment: eg?.aiSuggestedComment || '',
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
  await dbUpdateExam(updated);
  return { ok: true, exam: sanitizeExamMeta(updated) };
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

export async function getEssayGradingList(examId) {
  const exam = await dbGetExamById(examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề kiểm tra.' };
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
  const submitted = (await dbListSubmittedAttempts()).filter((a) => a.examId === examId);
  const attempts = submitted.map((att) => {
    const items = essayQuestions.map((eq) => {
      const raw = (att.answers || {})[eq.qId];
      const images = Array.isArray(raw?.images) ? raw.images : (Array.isArray(raw) ? raw : []);
      const eg = (att.essayGrades || {})[eq.qId] || null;
      return {
        qId: eq.qId,
        qNumber: eq.qNumber,
        prompt: eq.prompt,
        gradingGuide: eq.gradingGuide,
        maxPoints: eq.maxPoints,
        images,
        aiSuggestedScore: eg?.aiSuggestedScore ?? null,
        aiSuggestedComment: eg?.aiSuggestedComment || '',
        confirmedScore: eg?.confirmedScore ?? null,
        confirmedComment: eg?.confirmedComment || '',
        confirmedAt: eg?.confirmedAt || null,
      };
    });
    return {
      attemptId: att.id,
      studentId: att.studentId,
      studentName: att.studentName,
      className: att.className,
      score: att.score,
      total: att.total,
      items,
    };
  });
  return { ok: true, exam: sanitizeExamMeta(exam), essayQuestions, attempts };
}

export async function saveEssayAiProposal({ attemptId, qId, aiSuggestedScore, aiSuggestedComment }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề.' };
  const essayGrades = { ...(attempt.essayGrades || {}) };
  const prev = essayGrades[qId] || {};
  essayGrades[qId] = {
    ...prev,
    aiSuggestedScore: Number.isFinite(Number(aiSuggestedScore)) ? Number(aiSuggestedScore) : null,
    aiSuggestedComment: String(aiSuggestedComment || ''),
  };
  await dbUpdateAttempt(attempt.id, { essayGrades });
  return { ok: true, essayGrade: essayGrades[qId] };
}

export async function confirmEssayGrade({ attemptId, qId, confirmedScore, confirmedComment = '', confirmedBy = 'admin' }) {
  const attempt = await dbFindAttemptById(attemptId);
  if (!attempt) return { ok: false, status: 404, message: 'Không tìm thấy bài làm.' };
  const exam = await dbGetExamById(attempt.examId);
  if (!exam) return { ok: false, status: 404, message: 'Không tìm thấy đề.' };

  let maxPts = 1;
  let essayIdx = 0;
  (exam.questions || []).forEach((q, idx) => {
    if (q.id === qId) maxPts = getQuestionMaxPoints(q, exam, idx, essayIdx);
    if (q.type === 'essay') essayIdx += 1;
  });

  const numScore = Number(confirmedScore);
  if (!Number.isFinite(numScore) || numScore < 0 || numScore > maxPts) {
    return { ok: false, status: 400, message: `Điểm xác nhận phải từ 0 đến ${maxPts}.` };
  }
  const roundedScore = Math.round(numScore * 100) / 100;
  const essayGrades = { ...(attempt.essayGrades || {}) };
  const prev = essayGrades[qId] || {};
  essayGrades[qId] = {
    ...prev,
    confirmedScore: roundedScore,
    confirmedComment: String(confirmedComment || ''),
    confirmedBy,
    confirmedAt: Date.now(),
  };

  attempt.essayGrades = essayGrades;
  const evalRes = evaluateAttemptQuestions(exam, attempt);
  await dbUpdateAttempt(attempt.id, {
    essayGrades,
    score: evalRes.finalScore,
    total: evalRes.total,
  });

  return {
    ok: true,
    essayGrade: essayGrades[qId],
    score: evalRes.finalScore,
    total: evalRes.total,
    score10: evalRes.score10,
    essayPending: evalRes.essayPending,
  };
}
