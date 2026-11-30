import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function loadLocalEnv() {
  for (const fname of ['.env', '.env.local']) {
    const p = path.join(ROOT, fname);
    if (!fs.existsSync(p)) continue;
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq === -1) continue;
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      process.env[k] = v;
    }
  }
}

loadLocalEnv();

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('THIEU_CAU_HINH: Chua co SUPABASE_URL hoac SUPABASE_SERVICE_ROLE_KEY trong .env.local');
  process.exit(2);
}

async function supaGet(endpoint) {
  const res = await fetch(`${SUPABASE_URL}${endpoint}`, {
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Supabase HTTP ${res.status}`);
  }
  return res.json();
}

function normalizeName(s) {
  return String(s || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function baseNameWithoutSuffix(normName) {
  const words = normName.split(' ').filter(Boolean);
  if (words.length >= 2 && /^[a-z0-9]$/i.test(words[words.length - 1])) {
    return words.slice(0, -1).join(' ');
  }
  return normName;
}

const VALID_CLASS_RE = /^[6-9]\/([1-9]|1[0-5])$/;
const CUTOFF_MS = new Date('2026-11-25T00:00:00+07:00').getTime();

function getSuspectReasons(p, baseCounts) {
  const reasons = [];
  const norm = normalizeName(p.full_name);
  const words = norm.split(' ').filter(Boolean);
  if (/\b(test|thử|demo|admin|abc|xyz)\b/i.test(norm) || norm.includes('nguyễn văn a') || norm.includes('học sinh')) {
    reasons.push('Tên chứa từ khóa thử/mẫu');
  }
  if (words.length <= 1) {
    reasons.push('Tên chỉ có 1 chữ');
  }
  if (/(.)\1{2,}|123/i.test(norm)) {
    reasons.push('Tên có ký tự lặp/123');
  }
  if (!VALID_CLASS_RE.test(String(p.class_name || '').trim())) {
    reasons.push(`Lớp ngoài 6/1–9/15 (${p.class_name || 'trống'})`);
  }
  if (p.created_at && new Date(p.created_at).getTime() < CUTOFF_MS) {
    reasons.push('Tạo trước 25/11/2026');
  }
  const base = baseNameWithoutSuffix(norm);
  if ((baseCounts.get(base) || 0) > 1 && base !== norm) {
    reasons.push('Trùng tên khác ký hiệu phân biệt');
  }
  return reasons;
}

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
}

async function main() {
  const [profiles, logs] = await Promise.all([
    supaGet('/rest/v1/profiles?role=eq.student&select=*&order=created_at.asc'),
    supaGet('/rest/v1/activity_log?select=user_id,event_type'),
  ]);

  const qCounts = new Map();
  const pCounts = new Map();
  for (const l of (Array.isArray(logs) ? logs : [])) {
    if (l.event_type === 'chat_question') qCounts.set(l.user_id, (qCounts.get(l.user_id) || 0) + 1);
    if (l.event_type === 'quiz_attempt') pCounts.set(l.user_id, (pCounts.get(l.user_id) || 0) + 1);
  }

  const baseCounts = new Map();
  for (const p of (Array.isArray(profiles) ? profiles : [])) {
    const base = baseNameWithoutSuffix(normalizeName(p.full_name));
    baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
  }

  const suspects = [];
  const reals = [];

  for (const p of (Array.isArray(profiles) ? profiles : [])) {
    const reasons = getSuspectReasons(p, baseCounts);
    const row = {
      id: p.id,
      id8: String(p.id || '').slice(0, 8),
      full_name: p.full_name || '',
      class_name: p.class_name || '',
      created_at: fmtDate(p.created_at),
      last_login_at: fmtDate(p.last_login_at),
      questions: qCounts.get(p.id) || 0,
      practices: pCounts.get(p.id) || 0,
      reasons: reasons.join('; '),
    };
    if (reasons.length > 0) suspects.push(row);
    else reals.push(row);
  }

  console.log(`\n=== (A) NGHI LA TAI KHOAN THU (Tong: ${suspects.length}) ===`);
  if (suspects.length) console.table(suspects.map(({ id, ...rest }) => rest));
  else console.log('(Khong co)');

  console.log(`\n=== (B) HOC SINH THAT (Tong: ${reals.length}) ===`);
  if (reals.length) console.table(reals.map(({ id, reasons, ...rest }) => rest));
  else console.log('(Khong co)');

  console.log(`\nTong cong: ${profiles.length} tai khoan (Nghi thu: ${suspects.length}, Hoc sinh that: ${reals.length})`);
}

main().catch((err) => {
  console.error('LOI:', err.message);
  process.exit(1);
});
