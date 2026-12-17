import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  SCHOOL_GRADES,
  MAX_CLASS_NUMBER,
  getClassesForGrade,
  getAllSchoolClasses,
  isValidSchoolClass,
  parseGradeFromClassName,
} from './schoolClasses.js';

export {
  SCHOOL_GRADES,
  MAX_CLASS_NUMBER,
  getClassesForGrade,
  getAllSchoolClasses,
  isValidSchoolClass,
  parseGradeFromClassName,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProdEnv = () => Boolean(process.env.VERCEL || process.env.NODE_ENV === 'production');
const TOKEN_SECRET = process.env.AUTH_TOKEN_SECRET || crypto.createHash('sha256').update(__dirname + '_hiepphuoc_secret_v1').digest('hex');
if (isProdEnv() && !process.env.AUTH_TOKEN_SECRET) {
  console.warn('[SEC-03] CẢNH BÁO: Thiếu AUTH_TOKEN_SECRET trên production! Từ chối cấp token admin cục bộ.');
}
const failedLoginAttempts = new Map(); // key (ip|identifier) -> { count, lockedUntil }
const rateLimitCounters = new Map(); // key -> { count, windowStart }

export function isSupabaseConfigured() {
  return Boolean(
    process.env.SUPABASE_URL &&
    process.env.SUPABASE_ANON_KEY &&
    process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

export function getSecurityStatus() {
  return {
    supabaseConfigured: isSupabaseConfigured(),
    usingDefaultAdminPassword: !process.env.ADMIN_PASSWORD,
    isProduction: Boolean(process.env.VERCEL || process.env.NODE_ENV === 'production'),
  };
}

export function normalizeVietnameseName(rawName) {
  const nfc = String(rawName || '').normalize('NFC').trim().replace(/\s+/g, ' ');
  const lookup = nfc.toLowerCase();
  const display = nfc
    ? nfc.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
    : '';
  return { display, lookup };
}

function makeInternalStudentEmail(displayName, className) {
  const ascii = String(displayName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'hs';
  const cls = String(className || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const rnd = crypto.randomBytes(2).toString('hex');
  return `${ascii}-${cls}-${rnd}@hs.hiepphuoc.local`;
}

function hashPasswordScrypt(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPasswordScrypt(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(test, 'hex'));
}

function signSessionToken(payload) {
  if (isProdEnv() && !process.env.AUTH_TOKEN_SECRET && payload?.role === 'admin') {
    throw new Error('MISSING_AUTH_TOKEN_SECRET');
  }
  const data = Buffer.from(JSON.stringify({ ...payload, iat: Date.now(), exp: Date.now() + 7 * 24 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyLocalToken(token) {
  if (isProdEnv() && !process.env.AUTH_TOKEN_SECRET) {
    return null;
  }
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('base64url');
  if (sig !== expected) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf-8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

// ==========================================
// LOCAL FALLBACK STORE (khi chưa điền khóa Supabase)
// ==========================================
let memCloudStore = null;

function getCloudFilePath() {
  const localDir = path.join(__dirname, 'data');
  try {
    if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
    return path.join(localDir, 'cloud_store.json');
  } catch {
    return '/tmp/trogiang_cloud_store.json';
  }
}

function readLocalCloud() {
  if (memCloudStore) return memCloudStore;
  const file = getCloudFilePath();
  try {
    if (fs.existsSync(file)) {
      memCloudStore = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return memCloudStore;
    }
  } catch {}
  memCloudStore = {
    profiles: [],
    settings: {},
    messages: {},
    practice_results: {},
    activity_log: {},
    config: { allow_self_register: true },
  };
  return memCloudStore;
}

function writeLocalCloud(store) {
  memCloudStore = store;
  try {
    fs.writeFileSync(getCloudFilePath(), JSON.stringify(store, null, 2), 'utf-8');
  } catch {}
}

// ==========================================
// SUPABASE HELPERS
// ==========================================
async function supaFetch(endpoint, { method = 'GET', body = null, useServiceRole = true, bearer = null, headers = {} } = {}) {
  const url = `${process.env.SUPABASE_URL.replace(/\/$/, '')}${endpoint}`;
  const key = useServiceRole ? process.env.SUPABASE_SERVICE_ROLE_KEY : process.env.SUPABASE_ANON_KEY;
  let resp;
  try {
    resp = await fetch(url, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${bearer || key}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      // Không để một truy vấn treo làm cả hàm Vercel quá 60 giây
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    console.warn('[supaFetch] lỗi mạng/quá thời gian:', endpoint.split('?')[0], err?.name || err);
    return { ok: false, status: 504, data: { message: 'Supabase timeout' } };
  }
  const text = await resp.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { ok: resp.ok, status: resp.status, data: json };
}

// ==========================================
// RATE LIMIT (5 lần sai -> khóa 5 phút)
// ==========================================
export async function checkLoginLockout(key) {
  const now = Date.now();
  if (isSupabaseConfigured()) {
    try {
      const r = await supaFetch(`/rest/v1/security_counters?key=eq.${encodeURIComponent(`lock:${key}`)}&select=count,locked_until&limit=1`);
      const rec = Array.isArray(r.data) ? r.data[0] : null;
      if (rec && Number(rec.locked_until || 0) > now) {
        const mins = Math.ceil((Number(rec.locked_until) - now) / 60000);
        return { locked: true, mins };
      }
      if (rec && Number(rec.locked_until || 0) > 0 && now >= Number(rec.locked_until)) {
        await supaFetch(`/rest/v1/security_counters?key=eq.${encodeURIComponent(`lock:${key}`)}`, { method: 'DELETE' });
      }
      return { locked: false };
    } catch {}
  }
  const rec = failedLoginAttempts.get(key);
  if (!rec) return { locked: false };
  if (rec.lockedUntil && now < rec.lockedUntil) {
    const mins = Math.ceil((rec.lockedUntil - now) / 60000);
    return { locked: true, mins };
  }
  if (rec.lockedUntil && now >= rec.lockedUntil) {
    failedLoginAttempts.delete(key);
  }
  return { locked: false };
}

export async function recordFailedAttempt(key) {
  const now = Date.now();
  if (isSupabaseConfigured()) {
    try {
      const dbKey = `lock:${key}`;
      const r = await supaFetch(`/rest/v1/security_counters?key=eq.${encodeURIComponent(dbKey)}&select=count,locked_until&limit=1`);
      const prev = Array.isArray(r.data) ? r.data[0] : null;
      const nextCount = Number(prev?.count || 0) + 1;
      const lockedUntil = nextCount >= 5 ? now + 15 * 60 * 1000 : Number(prev?.locked_until || 0);
      await supaFetch('/rest/v1/security_counters', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: { key: dbKey, count: nextCount, window_start: now, locked_until: lockedUntil, updated_at: new Date().toISOString() },
      });
      return;
    } catch {}
  }
  const rec = failedLoginAttempts.get(key) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= 5) {
    rec.lockedUntil = now + 15 * 60 * 1000;
  }
  failedLoginAttempts.set(key, rec);
}

export async function clearFailedAttempts(key) {
  if (isSupabaseConfigured()) {
    try {
      await supaFetch(`/rest/v1/security_counters?key=eq.${encodeURIComponent(`lock:${key}`)}`, { method: 'DELETE' });
    } catch {}
  }
  failedLoginAttempts.delete(key);
}

export async function checkAndIncrementRateLimit(key, limit = 20, windowMs = 60_000) {
  const now = Date.now();
  if (isSupabaseConfigured()) {
    try {
      const dbKey = `rate:${key}`;
      const r = await supaFetch(`/rest/v1/security_counters?key=eq.${encodeURIComponent(dbKey)}&select=count,window_start&limit=1`);
      const prev = Array.isArray(r.data) ? r.data[0] : null;
      const winStart = Number(prev?.window_start || 0);
      const inWindow = winStart > 0 && (now - winStart) < windowMs;
      const curCount = inWindow ? Number(prev?.count || 0) : 0;
      if (curCount >= limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((winStart + windowMs - now) / 1000));
        return { allowed: false, retryAfterSeconds };
      }
      const nextWin = inWindow ? winStart : now;
      await supaFetch('/rest/v1/security_counters', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: { key: dbKey, count: curCount + 1, window_start: nextWin, locked_until: 0, updated_at: new Date().toISOString() },
      });
      return { allowed: true, remaining: Math.max(0, limit - (curCount + 1)) };
    } catch {}
  }
  const prev = rateLimitCounters.get(key);
  const inWindow = prev && (now - prev.windowStart) < windowMs;
  const curCount = inWindow ? prev.count : 0;
  if (curCount >= limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((prev.windowStart + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  rateLimitCounters.set(key, { count: curCount + 1, windowStart: inWindow ? prev.windowStart : now });
  return { allowed: true, remaining: Math.max(0, limit - (curCount + 1)) };
}

// ==========================================
// PUBLIC CONFIG (allow_self_register)
// ==========================================
export async function getPublicAuthConfig() {
  if (isSupabaseConfigured()) {
    const r = await supaFetch('/rest/v1/app_config?key=eq.auth_settings&select=value');
    if (r.ok && Array.isArray(r.data) && r.data[0]?.value) {
      return { allow_self_register: r.data[0].value.allow_self_register !== false, storage: 'supabase' };
    }
    return { allow_self_register: true, storage: 'supabase' };
  }
  const store = readLocalCloud();
  return { allow_self_register: store.config?.allow_self_register !== false, storage: 'local' };
}

export async function setAllowSelfRegister(allow) {
  if (isSupabaseConfigured()) {
    await supaFetch('/rest/v1/app_config', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: { key: 'auth_settings', value: { allow_self_register: Boolean(allow) }, updated_at: new Date().toISOString() },
    });
    return { allow_self_register: Boolean(allow) };
  }
  const store = readLocalCloud();
  store.config = store.config || {};
  store.config.allow_self_register = Boolean(allow);
  writeLocalCloud(store);
  return { allow_self_register: store.config.allow_self_register };
}

// ==========================================
// VERIFY REQUEST TOKEN
// ==========================================
export async function authenticateRequest(req) {
  const auth = req.headers?.['authorization'] || req.headers?.['Authorization'] || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;

  if (isSupabaseConfigured()) {
    const isJwtShape = token.split('.').length === 3;
    if (isJwtShape) {
      const u = await supaFetch('/auth/v1/user', { method: 'GET', useServiceRole: false, bearer: token });
      if (u.ok && u.data?.id) {
        const p = await supaFetch(`/rest/v1/profiles?id=eq.${u.data.id}&select=*`);
        let profile = Array.isArray(p.data) ? p.data[0] : null;
        if (!profile && u.data.user_metadata?.role === 'admin') {
          const healProfile = {
            id: u.data.id,
            role: 'admin',
            full_name: u.data.user_metadata?.full_name || 'Giáo viên Quản trị',
            ho_ten_chuan_hoa: `admin_${String(u.data.id).slice(0, 8)}`,
            class_name: 'ADMIN',
            auth_email: u.data.email || null,
            approved: true,
            locked: false,
          };
          await supaFetch('/rest/v1/profiles', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            body: healProfile,
          });
          profile = healProfile;
        }
        if (!profile || profile.locked) return null;
        return { userId: u.data.id, token, profile, isSupabase: true };
      }
      return null;
    }

    // SEC-03: Không bao giờ rơi về verifyLocalToken cho học sinh hoặc khi thiếu AUTH_TOKEN_SECRET.
    // Chỉ chấp nhận token phiên admin_root được ký bằng AUTH_TOKEN_SECRET tường minh do chính loginAdmin cấp.
    if (process.env.AUTH_TOKEN_SECRET) {
      const parsed = verifyLocalToken(token);
      if (parsed && parsed.role === 'admin' && parsed.userId === 'admin_root') {
        return {
          userId: 'admin_root',
          token,
          profile: {
            id: 'admin_root',
            role: 'admin',
            full_name: 'Giáo viên Quản trị',
            class_name: 'THCS Hiệp Phước',
            email: parsed.email || 'admin@hiepphuoc.edu.vn',
          },
          isSupabase: false,
        };
      }
    }
    return null;
  }

  const parsed = verifyLocalToken(token);
  if (!parsed || !parsed.userId) return null;
  const store = readLocalCloud();
  if (parsed.role === 'admin' && parsed.userId === 'admin_root') {
    return {
      userId: 'admin_root',
      token,
      profile: { id: 'admin_root', role: 'admin', full_name: 'Giáo viên Quản trị', class_name: 'THCS Hiệp Phước', email: parsed.email || 'admin@hiepphuoc.edu.vn' },
      isSupabase: false,
    };
  }
  const profile = (store.profiles || []).find((p) => p.id === parsed.userId);
  if (!profile || profile.locked) return null;
  const { password_hash: _, ...safeProfile } = profile;
  return { userId: profile.id, token, profile: safeProfile, isSupabase: false };
}

export async function refreshAuthSession(refreshToken) {
  const cleanRefresh = String(refreshToken || '').trim();
  if (!cleanRefresh || !isSupabaseConfigured()) {
    return { ok: false, status: 401, message: 'Phiên đăng nhập đã hết hạn.' };
  }
  const r = await supaFetch('/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    useServiceRole: false,
    body: { refresh_token: cleanRefresh },
  });
  if (!r.ok || !r.data?.access_token || !r.data?.user?.id) {
    return { ok: false, status: 401, message: 'Phiên đăng nhập đã hết hạn.' };
  }
  const uid = r.data.user.id;
  const pr = await supaFetch(`/rest/v1/profiles?id=eq.${uid}&select=*`);
  const profile = Array.isArray(pr.data) ? pr.data[0] : null;
  if (!profile || profile.locked) {
    return { ok: false, status: 403, message: 'Tài khoản không hợp lệ hoặc đã bị khóa.' };
  }
  return {
    ok: true,
    token: r.data.access_token,
    refresh_token: r.data.refresh_token || cleanRefresh,
    profile,
  };
}

// ==========================================
// LOGIN (STUDENT BY FULL NAME + CLASS / ADMIN BY EMAIL)
// ==========================================
export async function loginStudent({ fullName, className, password }) {
  const { lookup } = normalizeVietnameseName(fullName);
  const cls = String(className || '').normalize('NFC').trim();
  const pw = String(password || '');
  if (!lookup || !cls || !pw) {
    return { ok: false, status: 400, message: 'Sai họ tên, lớp hoặc mật khẩu' };
  }

  if (isSupabaseConfigured()) {
    const pr = await supaFetch(`/rest/v1/profiles?role=eq.student&ho_ten_chuan_hoa=eq.${encodeURIComponent(lookup)}&class_name=eq.${encodeURIComponent(cls)}&select=*`);
    if (!pr.ok && (pr.status === 429 || pr.status >= 500)) {
      return { ok: false, status: 503, message: 'Hệ thống đang đông, em chờ khoảng 1 phút rồi đăng nhập lại nhé (không phải sai mật khẩu).' };
    }
    const profile = Array.isArray(pr.data) ? pr.data[0] : null;
    if (!profile || !profile.auth_email) {
      return { ok: false, status: 401, message: 'Sai họ tên, lớp hoặc mật khẩu' };
    }
    const r = await supaFetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      useServiceRole: false,
      body: { email: profile.auth_email, password: pw },
    });
    if (r.status === 429 || r.status >= 500) {
      return { ok: false, status: 503, message: 'Hệ thống đang đông, em chờ khoảng 1 phút rồi đăng nhập lại nhé (không phải sai mật khẩu).' };
    }
    if (!r.ok || !r.data?.access_token) {
      return { ok: false, status: 401, message: 'Sai họ tên, lớp hoặc mật khẩu' };
    }
    if (profile.locked) return { ok: false, status: 403, message: 'Tài khoản đang tạm khóa, em liên hệ giáo viên nhé!' };
    if (!profile.approved) return { ok: false, status: 403, message: 'Tài khoản đang chờ giáo viên duyệt!' };

    await supaFetch(`/rest/v1/profiles?id=eq.${profile.id}`, { method: 'PATCH', body: { last_login_at: new Date().toISOString() } });
    await supaFetch('/rest/v1/activity_log', { method: 'POST', body: { user_id: profile.id, event_type: 'login', summary: 'Đăng nhập học sinh' } });
    const bundle = await loadUserCloudData(profile.id);
    return { ok: true, token: r.data.access_token, refresh_token: r.data.refresh_token || null, profile, ...bundle };
  }

  const store = readLocalCloud();
  const user = (store.profiles || []).find((p) => {
    if (p.role !== 'student') return false;
    const pLookup = p.ho_ten_chuan_hoa || normalizeVietnameseName(p.full_name).lookup;
    return pLookup === lookup && String(p.class_name || '').trim() === cls;
  });
  if (!user || !verifyPasswordScrypt(pw, user.password_hash)) {
    return { ok: false, status: 401, message: 'Sai họ tên, lớp hoặc mật khẩu' };
  }
  if (user.locked) return { ok: false, status: 403, message: 'Tài khoản đang tạm khóa, em liên hệ giáo viên nhé!' };
  if (!user.approved) return { ok: false, status: 403, message: 'Tài khoản đang chờ giáo viên duyệt!' };

  // Chuyển cấu trúc cũ sang chuẩn mới nếu thiếu
  const norm = normalizeVietnameseName(user.full_name);
  user.full_name = norm.display;
  user.ho_ten_chuan_hoa = norm.lookup;
  user.last_login_at = new Date().toISOString();
  store.activity_log[user.id] = store.activity_log[user.id] || [];
  store.activity_log[user.id].unshift({ event_type: 'login', summary: 'Đăng nhập học sinh', created_at: user.last_login_at });
  writeLocalCloud(store);

  const token = signSessionToken({ userId: user.id, role: 'student' });
  const { password_hash: _, ...safeProfile } = user;
  const bundle = await loadUserCloudData(user.id);
  return { ok: true, token, profile: safeProfile, ...bundle };
}

export async function loginAdmin({ email, password }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const pw = String(password || '');
  const configuredAdminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const defaultAdminEmail = configuredAdminEmail || 'admin@hiepphuoc.edu.vn';
  const legacyAdminEmail = 'admin@hiepphuoc.local';
  const isDefaultAdminAlias = cleanEmail === 'admin' || cleanEmail === defaultAdminEmail || cleanEmail === legacyAdminEmail;
  const resolvedEmail = cleanEmail === 'admin' ? defaultAdminEmail : cleanEmail;
  const envAdminPw = process.env.ADMIN_PASSWORD || '';

  if (isProdEnv() && !envAdminPw) {
    return {
      ok: false,
      status: 503,
      message: 'Chưa cấu hình biến môi trường ADMIN_PASSWORD trên máy chủ production. Không cho phép đăng nhập bằng mật khẩu mặc định.',
    };
  }

  if (envAdminPw && isDefaultAdminAlias && pw !== envAdminPw) {
    return { ok: false, status: 401, message: 'Sai email hoặc mật khẩu giáo viên' };
  }

  if (isSupabaseConfigured()) {
    let loginEmail = resolvedEmail;
    let r = await supaFetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      useServiceRole: false,
      body: { email: loginEmail, password: pw },
    });

    if ((!r.ok || !r.data?.access_token) && cleanEmail === 'admin' && !configuredAdminEmail) {
      const rLegacy = await supaFetch('/auth/v1/token?grant_type=password', {
        method: 'POST',
        useServiceRole: false,
        body: { email: legacyAdminEmail, password: pw },
      });
      if (rLegacy.ok && rLegacy.data?.access_token) {
        r = rLegacy;
        loginEmail = legacyAdminEmail;
      }
    }

    // Nếu đăng nhập bằng 'admin' + đúng ADMIN_PASSWORD trên env -> tự tạo hoặc đồng bộ mật khẩu user admin trên Supabase
    if ((!r.ok || !r.data?.access_token) && envAdminPw && pw === envAdminPw && isDefaultAdminAlias) {
      let targetUid = null;
      let targetEmail = configuredAdminEmail || 'admin@hiepphuoc.edu.vn';
      const candidateEmails = new Set([resolvedEmail, defaultAdminEmail, legacyAdminEmail].filter(Boolean));

      // 1) Tìm nhanh qua bảng profiles (role = 'admin') trước để không phụ thuộc số lượng user trong auth.users
      const adminProfilesRes = await supaFetch('/rest/v1/profiles?role=eq.admin&select=id,auth_email&limit=10');
      if (adminProfilesRes.ok && Array.isArray(adminProfilesRes.data)) {
        for (const prof of adminProfilesRes.data) {
          if (!prof?.id) continue;
          const uCheck = await supaFetch(`/auth/v1/admin/users/${prof.id}`, { method: 'GET' });
          const uObj = uCheck.data?.user || uCheck.data;
          const uMail = String(uObj?.email || prof.auth_email || '').trim().toLowerCase();
          if (uCheck.ok && uObj?.id && (!configuredAdminEmail || uMail === configuredAdminEmail || candidateEmails.has(uMail))) {
            targetUid = uObj.id;
            if (uMail && !uMail.endsWith('.local')) targetEmail = uMail;
            break;
          }
        }
      }

      // 2) Nếu chưa có trong profiles -> thử tạo mới; nếu đã tồn tại thì phân trang tìm qua tất cả trang của auth.users
      if (!targetUid) {
        const created = await supaFetch('/auth/v1/admin/users', {
          method: 'POST',
          body: {
            email: targetEmail,
            password: pw,
            email_confirm: true,
            user_metadata: { role: 'admin', full_name: 'Giáo viên Quản trị' },
          },
        });
        targetUid = created.data?.id || created.data?.user?.id || null;
      }

      if (!targetUid) {
        for (let page = 1; page <= 10 && !targetUid; page++) {
          const listed = await supaFetch(`/auth/v1/admin/users?page=${page}&per_page=1000`, { method: 'GET' });
          const usersArr = Array.isArray(listed.data?.users) ? listed.data.users : [];
          if (!usersArr.length) break;
          const existing = usersArr.find((u) => candidateEmails.has(String(u.email || '').trim().toLowerCase()));
          if (existing?.id) {
            targetUid = existing.id;
            const exMail = String(existing.email || '').trim().toLowerCase();
            if (exMail && !exMail.endsWith('.local')) targetEmail = exMail;
            break;
          }
          if (usersArr.length < 1000) break;
        }
      }

      if (targetUid) {
        const upd = await supaFetch(`/auth/v1/admin/users/${targetUid}`, {
          method: 'PUT',
          body: {
            email: targetEmail,
            password: pw,
            email_confirm: true,
            user_metadata: { role: 'admin', full_name: 'Giáo viên Quản trị' },
          },
        });
        const finalAuthEmail = String((upd.data?.user || upd.data)?.email || targetEmail).trim().toLowerCase();
        const existingProf = await supaFetch(`/rest/v1/profiles?id=eq.${targetUid}&select=id`);
        if (existingProf.ok && Array.isArray(existingProf.data) && existingProf.data.length > 0) {
          await supaFetch(`/rest/v1/profiles?id=eq.${targetUid}`, {
            method: 'PATCH',
            body: {
              role: 'admin',
              auth_email: finalAuthEmail,
              approved: true,
              locked: false,
            },
          });
        } else {
          await supaFetch('/rest/v1/profiles', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            body: {
              id: targetUid,
              role: 'admin',
              full_name: 'Giáo viên Quản trị',
              ho_ten_chuan_hoa: `admin_${String(targetUid).slice(0, 8)}`,
              class_name: 'ADMIN',
              auth_email: finalAuthEmail,
              approved: true,
              locked: false,
            },
          });
        }
        loginEmail = finalAuthEmail;
        r = await supaFetch('/auth/v1/token?grant_type=password', {
          method: 'POST',
          useServiceRole: false,
          body: { email: loginEmail, password: pw },
        });
      }

      if (!r.ok || !r.data?.access_token) {
        let token;
        try {
          token = signSessionToken({ userId: 'admin_root', role: 'admin', email: targetEmail });
        } catch (err) {
          if (err?.message === 'MISSING_AUTH_TOKEN_SECRET') {
            return { ok: false, status: 503, message: 'Thiếu biến môi trường AUTH_TOKEN_SECRET trên production, từ chối cấp token quản trị cục bộ.' };
          }
          throw err;
        }
        const profile = { id: 'admin_root', role: 'admin', full_name: 'Giáo viên Quản trị', class_name: 'THCS Hiệp Phước', email: targetEmail };
        const bundle = await loadUserCloudData('admin_root');
        return { ok: true, token, refresh_token: null, profile, ...bundle };
      }
    }

    if (!r.ok || !r.data?.access_token || !r.data?.user?.id) {
      return { ok: false, status: 401, message: 'Sai email hoặc mật khẩu giáo viên' };
    }
    const uid = r.data.user.id;
    const pr = await supaFetch(`/rest/v1/profiles?id=eq.${uid}&select=*`);
    const profile = Array.isArray(pr.data) ? pr.data[0] : null;
    if (!profile || profile.role !== 'admin') {
      return { ok: false, status: 403, message: 'Tài khoản không có quyền Quản trị viên.' };
    }
    await supaFetch(`/rest/v1/profiles?id=eq.${uid}`, { method: 'PATCH', body: { last_login_at: new Date().toISOString() } });
    await supaFetch('/rest/v1/activity_log', { method: 'POST', body: { user_id: uid, event_type: 'admin_login', summary: 'Đăng nhập quản trị' } });
    const bundle = await loadUserCloudData(uid);
    return { ok: true, token: r.data.access_token, refresh_token: r.data.refresh_token || null, profile, ...bundle };
  }

  const expectedPw = process.env.ADMIN_PASSWORD || 'hiepphuoc2026';
  const expectedEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if ((!cleanEmail || (expectedEmail && cleanEmail !== 'admin' && cleanEmail !== expectedEmail)) || pw !== expectedPw) {
    return { ok: false, status: 401, message: 'Sai email hoặc mật khẩu giáo viên' };
  }
  let token;
  try {
    token = signSessionToken({ userId: 'admin_root', role: 'admin', email: resolvedEmail });
  } catch (err) {
    if (err?.message === 'MISSING_AUTH_TOKEN_SECRET') {
      return { ok: false, status: 503, message: 'Thiếu biến môi trường AUTH_TOKEN_SECRET trên production, từ chối cấp token quản trị cục bộ.' };
    }
    throw err;
  }
  const profile = { id: 'admin_root', role: 'admin', full_name: 'Giáo viên Quản trị', class_name: 'THCS Hiệp Phước', email: resolvedEmail };
  const bundle = await loadUserCloudData('admin_root');
  return { ok: true, token, profile, ...bundle };
}

// ==========================================
// REGISTER STUDENT (HỌ TÊN + LỚP + MẬT KHẨU) & ADMIN CREATE
// ==========================================
const DUPLICATE_NAME_MSG = 'Lớp em đã có bạn trùng họ tên đã đăng ký. Em thêm ký hiệu phân biệt sau tên, ví dụ: Nguyễn Văn An B, hoặc hỏi giáo viên nhé.';

export async function registerStudent({ fullName, className, password, approved = false }) {
  const { display, lookup } = normalizeVietnameseName(fullName);
  const cls = String(className || '').normalize('NFC').trim();
  const pw = String(password || '');

  if (!display || !cls || pw.length < 6) {
    return { ok: false, status: 400, message: 'Vui lòng nhập đủ Họ tên, Lớp và Mật khẩu tối thiểu 6 ký tự.' };
  }
  if (!isValidSchoolClass(cls)) {
    return {
      ok: false,
      status: 400,
      message: 'Tên lớp không hợp lệ. Chỉ chấp nhận các lớp từ 6/1–6/17, 7/1–7/17, 8/1–8/17, 9/1–9/17.',
    };
  }

  const authEmail = makeInternalStudentEmail(display, cls);

  if (isSupabaseConfigured()) {
    const dup = await supaFetch(`/rest/v1/profiles?role=eq.student&ho_ten_chuan_hoa=eq.${encodeURIComponent(lookup)}&class_name=eq.${encodeURIComponent(cls)}&select=id`);
    if (dup.ok && Array.isArray(dup.data) && dup.data.length > 0) {
      return { ok: false, status: 409, message: DUPLICATE_NAME_MSG };
    }
    const created = await supaFetch('/auth/v1/admin/users', {
      method: 'POST',
      body: { email: authEmail, password: pw, email_confirm: true, user_metadata: { full_name: display, class_name: cls, role: 'student' } },
    });
    if (!created.ok || !created.data?.id) {
      return { ok: false, status: 400, message: created.data?.msg || 'Không thể tạo tài khoản học sinh.' };
    }
    const uid = created.data.id;
    const profileRow = { id: uid, role: 'student', full_name: display, ho_ten_chuan_hoa: lookup, class_name: cls, auth_email: authEmail, approved: Boolean(approved), locked: false };
    await supaFetch('/rest/v1/profiles', { method: 'POST', body: profileRow });
    await supaFetch('/rest/v1/settings', { method: 'POST', body: { user_id: uid } });
    return { ok: true, profile: profileRow };
  }

  const store = readLocalCloud();
  const exists = (store.profiles || []).find((p) => {
    const pLookup = p.ho_ten_chuan_hoa || normalizeVietnameseName(p.full_name).lookup;
    return p.role === 'student' && pLookup === lookup && String(p.class_name || '').trim() === cls;
  });
  if (exists) {
    return { ok: false, status: 409, message: DUPLICATE_NAME_MSG };
  }
  const newUser = {
    id: 'hs_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
    role: 'student',
    full_name: display,
    ho_ten_chuan_hoa: lookup,
    class_name: cls,
    auth_email: authEmail,
    password_hash: hashPasswordScrypt(pw),
    approved: Boolean(approved),
    locked: false,
    created_at: new Date().toISOString(),
    last_login_at: null,
  };
  store.profiles.unshift(newUser);
  writeLocalCloud(store);
  const { password_hash: _, ...safeProfile } = newUser;
  return { ok: true, profile: safeProfile };
}

// ==========================================
// CLOUD DATA SYNC (SETTINGS, MESSAGES, PRACTICE, ACTIVITY)
// ==========================================
export async function loadBatchStudentReportData(userIds = []) {
  const ids = (Array.isArray(userIds) ? userIds : []).map((id) => String(id || '').trim()).filter(Boolean);
  const byUser = new Map(ids.map((id) => [id, { practice_results: [], activity_log: [] }]));
  if (ids.length === 0) return byUser;

  if (isSupabaseConfigured()) {
    const chunkSize = 25;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      const inList = chunk.map((id) => encodeURIComponent(id)).join(',');
      const [pRes, aRes] = await Promise.all([
        supaFetch(`/rest/v1/practice_results?user_id=in.(${inList})&order=created_at.desc&select=*`),
        supaFetch(`/rest/v1/activity_log?user_id=in.(${inList})&order=created_at.desc&select=*`),
      ]);
      for (const r of Array.isArray(pRes.data) ? pRes.data : []) {
        if (byUser.has(r.user_id)) byUser.get(r.user_id).practice_results.push(r);
      }
      for (const a of Array.isArray(aRes.data) ? aRes.data : []) {
        if (byUser.has(a.user_id)) byUser.get(a.user_id).activity_log.push(a);
      }
    }
    return byUser;
  }

  const store = readLocalCloud();
  for (const id of ids) {
    byUser.set(id, {
      practice_results: (store.practice_results?.[id] || []).slice(0, 30),
      activity_log: (store.activity_log?.[id] || []).slice(0, 50),
    });
  }
  return byUser;
}

export async function loadUserCloudData(userId) {
  if (isSupabaseConfigured()) {
    if (userId === 'admin_root') {
      const cfgRes = await supaFetch('/rest/v1/app_config?key=eq.admin_root_settings&select=value');
      const settings = (cfgRes.ok && Array.isArray(cfgRes.data) && cfgRes.data[0]?.value) || null;
      return { settings, messages: [], practice_results: [], activity_log: [] };
    }
    const [sRes, mRes, pRes, aRes] = await Promise.all([
      supaFetch(`/rest/v1/settings?user_id=eq.${userId}&select=*`),
      supaFetch(`/rest/v1/messages?user_id=eq.${userId}&order=created_at.asc&limit=40&select=*`),
      supaFetch(`/rest/v1/practice_results?user_id=eq.${userId}&order=created_at.desc&limit=30&select=*`),
      supaFetch(`/rest/v1/activity_log?user_id=eq.${userId}&order=created_at.desc&limit=50&select=*`),
    ]);
    return {
      settings: (Array.isArray(sRes.data) && sRes.data[0]) || null,
      messages: Array.isArray(mRes.data) ? mRes.data : [],
      practice_results: Array.isArray(pRes.data) ? pRes.data : [],
      activity_log: Array.isArray(aRes.data) ? aRes.data : [],
    };
  }
  const store = readLocalCloud();
  return {
    settings: store.settings[userId] || null,
    messages: store.messages[userId] || [],
    practice_results: store.practice_results[userId] || [],
    activity_log: store.activity_log[userId] || [],
  };
}

export async function syncUserCloudData(userId, payload = {}) {
  const { settings, newMessages, newPractice, practiceResult, newActivity } = payload;
  const practiceEntry = newPractice || practiceResult;

  if (isSupabaseConfigured()) {
    if (userId === 'admin_root') {
      if (settings) {
        await supaFetch('/rest/v1/app_config', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates' },
          body: {
            key: 'admin_root_settings',
            value: {
              lang_mode: settings.lang_mode || 'vi',
              selected_grade: Number(settings.selected_grade || 9),
              teacher_gender: settings.teacher_gender || 'co',
              sound_enabled: settings.sound_enabled !== false,
              sound_volume: Number(settings.sound_volume ?? 0.4),
            },
            updated_at: new Date().toISOString(),
          },
        });
      }
      return { ok: true };
    }
    if (settings) {
      await supaFetch('/rest/v1/settings', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: {
          user_id: userId,
          lang_mode: settings.lang_mode || 'vi',
          selected_grade: Number(settings.selected_grade || 9),
          teacher_gender: settings.teacher_gender || 'co',
          sound_enabled: settings.sound_enabled !== false,
          sound_volume: Number(settings.sound_volume ?? 0.4),
          updated_at: new Date().toISOString(),
        },
      });
    }
    if (Array.isArray(newMessages) && newMessages.length > 0) {
      const convRes = await supaFetch(`/rest/v1/conversations?user_id=eq.${userId}&order=created_at.desc&limit=1&select=id`);
      let convId = Array.isArray(convRes.data) && convRes.data[0]?.id;
      if (!convId) {
        const createdConv = await supaFetch('/rest/v1/conversations', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: { user_id: userId, grade: Number(settings?.selected_grade || 9), lang_mode: settings?.lang_mode || 'vi' },
        });
        convId = Array.isArray(createdConv.data) ? createdConv.data[0]?.id : null;
      }
      if (convId) {
        await supaFetch('/rest/v1/messages', {
          method: 'POST',
          body: newMessages.map((m) => ({
            conversation_id: convId,
            user_id: userId,
            role: m.role === 'model' ? 'model' : 'user',
            content: String(m.content || ''),
            grade: Number(m.grade || settings?.selected_grade || 9),
            lang_mode: m.lang_mode || settings?.lang_mode || 'vi',
          })),
        });
      }
    }
    if (practiceEntry) {
      const pDetails = {
        ...(practiceEntry.details && typeof practiceEntry.details === 'object' ? practiceEntry.details : {}),
      };
      if (practiceEntry.total !== undefined && pDetails.total === undefined) pDetails.total = practiceEntry.total;
      await supaFetch('/rest/v1/practice_results', {
        method: 'POST',
        body: {
          user_id: userId,
          title: String(practiceEntry.title || pDetails.summary || practiceEntry.practice_id || 'Luyện tập'),
          score: practiceEntry.score ?? null,
          details: pDetails,
        },
      });
    }
    if (newActivity) {
      await supaFetch('/rest/v1/activity_log', {
        method: 'POST',
        body: { user_id: userId, event_type: String(newActivity.event_type || 'activity'), summary: String(newActivity.summary || '') },
      });
    }
    return { ok: true };
  }

  const store = readLocalCloud();
  if (settings) {
    const prevGoal = store.settings[userId]?.weekly_goal;
    store.settings[userId] = { ...(prevGoal ? { weekly_goal: prevGoal } : {}), ...settings, updated_at: new Date().toISOString() };
  }
  if (Array.isArray(newMessages) && newMessages.length > 0) {
    store.messages[userId] = store.messages[userId] || [];
    newMessages.forEach((m) => store.messages[userId].push({ ...m, created_at: new Date().toISOString() }));
    if (store.messages[userId].length > 60) store.messages[userId] = store.messages[userId].slice(-60);
  }
  if (practiceEntry) {
    store.practice_results[userId] = store.practice_results[userId] || [];
    store.practice_results[userId].unshift({
      ...practiceEntry,
      title: String(practiceEntry.title || practiceEntry.details?.summary || practiceEntry.practice_id || 'Luyện tập'),
      created_at: practiceEntry.created_at || new Date().toISOString(),
    });
  }
  if (newActivity) {
    store.activity_log[userId] = store.activity_log[userId] || [];
    store.activity_log[userId].unshift({ ...newActivity, created_at: newActivity.created_at || new Date().toISOString() });
  }
  writeLocalCloud(store);
  return { ok: true };
}

// ==========================================
// PHẦN THƯỞNG & HUY HIỆU (bổ sung 13/12/2026)
// Đếm trên TOÀN BỘ lịch sử của học sinh (không bị giới hạn 50 dòng như loadUserCloudData).
// ==========================================
function vnDayKey(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function loadStudentRewardCounters(userId) {
  let acts = [];
  let prs = [];
  if (isSupabaseConfigured()) {
    if (userId === 'admin_root') return null;
    const [aRes, pRes] = await Promise.all([
      supaFetch(`/rest/v1/activity_log?user_id=eq.${userId}&select=event_type,summary,created_at&order=created_at.desc&limit=5000`),
      supaFetch(`/rest/v1/practice_results?user_id=eq.${userId}&select=score,details,created_at&order=created_at.desc&limit=5000`),
    ]);
    acts = Array.isArray(aRes.data) ? aRes.data : [];
    prs = Array.isArray(pRes.data) ? pRes.data : [];
  } else {
    const store = readLocalCloud();
    acts = store.activity_log?.[userId] || [];
    prs = store.practice_results?.[userId] || [];
  }

  let chatQuestions = 0;
  let gradedImages = 0;
  let gamesPlayed = 0;
  let gamesThreeStars = 0;
  const gameStarsByDay = new Map();
  const activeDays = new Set();
  for (const a of acts) {
    const type = String(a?.event_type || '');
    const day = vnDayKey(a?.created_at);
    if (type === 'chat_question') chatQuestions += 1;
    else if (type === 'grade_image') gradedImages += 1;
    else if (type === 'game_play') {
      gamesPlayed += 1;
      const m = String(a?.summary || '').match(/sao:\s*([0-3])/);
      const stars = m ? Number(m[1]) : 0;
      if (stars === 3) gamesThreeStars += 1;
      if (day) {
        if (!gameStarsByDay.has(day)) gameStarsByDay.set(day, []);
        gameStarsByDay.get(day).push(stars);
      }
    }
    if (day && !['login', 'logout'].includes(type)) activeDays.add(day);
  }
  // Điểm game: mỗi ngày chỉ tính 5 lượt cao nhất (tránh chơi lặp để "cày" điểm)
  let gameStarsCounted = 0;
  for (const arr of gameStarsByDay.values()) {
    gameStarsCounted += arr.sort((x, y) => y - x).slice(0, 5).reduce((s, v) => s + v, 0);
  }

  let practiceQuestions = 0;
  let practiceCorrect = 0;
  for (const r of prs) {
    const total = Number(r?.total ?? r?.details?.total);
    const score = Number(r?.score);
    if (Number.isFinite(total) && total > 0) {
      practiceQuestions += total;
      practiceCorrect += Number.isFinite(score) ? Math.max(0, Math.min(score, total)) : 0;
    }
    const day = vnDayKey(r?.created_at);
    if (day) activeDays.add(day);
  }

  // Chuỗi ngày học dài nhất từ trước đến nay
  const days = [...activeDays].sort();
  let longestStreak = 0;
  let run = 0;
  let prev = null;
  for (const d of days) {
    const t = Date.parse(`${d}T00:00:00Z`);
    run = prev !== null && t - prev === 86400000 ? run + 1 : 1;
    if (run > longestStreak) longestStreak = run;
    prev = t;
  }

  return {
    chatQuestions,
    gradedImages,
    practiceQuestions,
    practiceCorrect,
    gamesPlayed,
    gamesThreeStars,
    gameStarsCounted,
    activeDays: activeDays.size,
    longestStreak,
  };
}

export async function getStudentWeeklyGoal(userId) {
  const cleanId = String(userId || '').trim();
  if (!cleanId) return 3;
  if (isSupabaseConfigured()) {
    try {
      const r = await supaFetch(`/rest/v1/app_config?key=eq.${encodeURIComponent(`student_goal:${cleanId}`)}&select=value&limit=1`);
      const val = Array.isArray(r.data) && r.data[0]?.value?.weekly_goal;
      if ([2, 3, 5].includes(Number(val))) return Number(val);
    } catch {}
    return 3;
  }
  const store = readLocalCloud();
  const val = store.settings?.[cleanId]?.weekly_goal;
  return [2, 3, 5].includes(Number(val)) ? Number(val) : 3;
}

export async function setStudentWeeklyGoal(userId, rawGoal) {
  const cleanId = String(userId || '').trim();
  const goal = Number(rawGoal);
  if (!cleanId) return { ok: false, status: 401, message: 'Chưa đăng nhập' };
  if (![2, 3, 5].includes(goal)) {
    return { ok: false, status: 400, message: 'Mục tiêu tuần chỉ nhận 2, 3 hoặc 5 buổi.' };
  }
  if (isSupabaseConfigured()) {
    await supaFetch('/rest/v1/app_config', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: {
        key: `student_goal:${cleanId}`,
        value: { weekly_goal: goal },
        updated_at: new Date().toISOString(),
      },
    });
    return { ok: true, weeklyGoal: goal };
  }
  const store = readLocalCloud();
  store.settings[cleanId] = { ...(store.settings[cleanId] || {}), weekly_goal: goal, updated_at: new Date().toISOString() };
  writeLocalCloud(store);
  return { ok: true, weeklyGoal: goal };
}

export async function changeUserPassword(userId, newPassword, oldPassword = '') {
  if (!oldPassword || !String(oldPassword)) {
    return { ok: false, status: 400, message: 'Vui lòng nhập mật khẩu cũ để xác nhận.' };
  }
  if (!newPassword || String(newPassword).length < 6) {
    return { ok: false, status: 400, message: 'Mật khẩu mới phải có ít nhất 6 ký tự.' };
  }
  if (isSupabaseConfigured()) {
    const pr = await supaFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=auth_email&limit=1`);
    const authEmail = Array.isArray(pr.data) ? pr.data[0]?.auth_email : null;
    if (!authEmail) {
      return { ok: false, status: 400, message: 'Không xác minh được tài khoản.' };
    }
    const verifyRes = await supaFetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      useServiceRole: false,
      body: { email: authEmail, password: String(oldPassword) },
    });
    if (!verifyRes.ok || !verifyRes.data?.access_token) {
      return { ok: false, status: 401, message: 'Mật khẩu cũ không đúng.' };
    }
    const r = await supaFetch(`/auth/v1/admin/users/${userId}`, {
      method: 'PUT',
      body: { password: String(newPassword) },
    });
    return r.ok ? { ok: true } : { ok: false, status: 400, message: 'Không đổi được mật khẩu.' };
  }
  if (userId === 'admin_root') {
    return { ok: false, status: 400, message: 'Mật khẩu admin cục bộ đọc từ ADMIN_PASSWORD trong .env.' };
  }
  const store = readLocalCloud();
  const user = (store.profiles || []).find((p) => p.id === userId);
  if (!user) return { ok: false, status: 404, message: 'Không tìm thấy tài khoản.' };
  if (!verifyPasswordScrypt(String(oldPassword), user.password_hash)) {
    return { ok: false, status: 401, message: 'Mật khẩu cũ không đúng.' };
  }
  user.password_hash = hashPasswordScrypt(newPassword);
  writeLocalCloud(store);
  return { ok: true };
}

// ==========================================
// ADMIN MANAGEMENT (STUDENTS LIST, APPROVE, LOCK, RESET PW, DELETE)
// ==========================================
export async function adminListStudents() {
  if (isSupabaseConfigured()) {
    const [r, act] = await Promise.all([
      supaFetchAllRows('/rest/v1/profiles?role=eq.student&order=created_at.desc&select=*'),
      supaFetchAllRows('/rest/v1/activity_log?event_type=eq.chat_question&select=user_id&order=created_at.asc'),
    ]);
    const counts = {};
    (act.rows || []).forEach((a) => { counts[a.user_id] = (counts[a.user_id] || 0) + 1; });
    const list = (r.rows || []).map((p) => ({ ...p, questions_count: counts[p.id] || 0 }));
    return list;
  }
  const store = readLocalCloud();
  return (store.profiles || [])
    .filter((p) => p.role === 'student')
    .map(({ password_hash: _, ...p }) => {
      const logs = store.activity_log[p.id] || [];
      return { ...p, questions_count: logs.filter((a) => a.event_type === 'chat_question').length };
    });
}

export async function adminUpdateStudent(userId, patch) {
  const cleanPatch = { ...patch };
  if (cleanPatch.full_name) {
    const norm = normalizeVietnameseName(cleanPatch.full_name);
    cleanPatch.full_name = norm.display;
    cleanPatch.ho_ten_chuan_hoa = norm.lookup;
  }
  if (cleanPatch.class_name) {
    cleanPatch.class_name = String(cleanPatch.class_name).normalize('NFC').trim();
    if (!isValidSchoolClass(cleanPatch.class_name)) {
      return {
        ok: false,
        status: 400,
        message: 'Tên lớp không hợp lệ. Chỉ chấp nhận các lớp từ 6/1–6/17, 7/1–7/17, 8/1–8/17, 9/1–9/17.',
      };
    }
  }
  if (isSupabaseConfigured()) {
    const r = await supaFetch(`/rest/v1/profiles?id=eq.${userId}`, { method: 'PATCH', body: cleanPatch });
    if (!r.ok && String(r.data?.message || r.data?.code || '').includes('23505')) {
      return { ok: false, status: 409, message: 'Lớp này đã có học sinh trùng họ tên.' };
    }
    return { ok: r.ok };
  }
  const store = readLocalCloud();
  const user = (store.profiles || []).find((p) => p.id === userId);
  if (!user) return { ok: false };
  const nextLookup = cleanPatch.ho_ten_chuan_hoa || user.ho_ten_chuan_hoa || normalizeVietnameseName(user.full_name).lookup;
  const nextClass = cleanPatch.class_name || user.class_name;
  const dup = (store.profiles || []).find((p) =>
    p.id !== userId &&
    p.role !== 'admin' &&
    (p.ho_ten_chuan_hoa || normalizeVietnameseName(p.full_name).lookup) === nextLookup &&
    p.class_name === nextClass
  );
  if (dup) {
    return { ok: false, status: 409, message: 'Lớp này đã có học sinh trùng họ tên.' };
  }
  Object.assign(user, cleanPatch);
  writeLocalCloud(store);
  return { ok: true };
}

export async function adminSetStudentHidden(userId, hidden) {
  const flag = Boolean(hidden);
  if (isSupabaseConfigured()) {
    const r = await supaFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: { hidden_from_roster: flag },
    });
    return { ok: r.ok, hidden_from_roster: flag };
  }
  const store = readLocalCloud();
  const user = (store.profiles || []).find((p) => p.id === userId);
  if (!user) return { ok: false, status: 404, message: 'Không tìm thấy tài khoản.' };
  user.hidden_from_roster = flag;
  writeLocalCloud(store);
  return { ok: true, hidden_from_roster: flag };
}

export function normalizeDuplicateNameKey(fullName) {
  let s = String(fullName || '').normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ');
  s = s.replace(/\s+(?:[a-z]|[0-9]+)$/u, '').trim();
  s = s.replace(/[0-9]+$/u, '').trim();
  s = s.replace(/([\p{L}])\1+$/u, '$1');
  return s;
}

export function findDuplicateStudentGroups(students = [], attemptCountByStudent = {}) {
  const groupsMap = new Map();
  for (const s of (Array.isArray(students) ? students : [])) {
    if (!s || s.role === 'admin') continue;
    const cls = String(s.class_name || s.className || '').normalize('NFC').trim();
    const fullName = String(s.full_name || s.fullName || '').trim();
    if (!cls || !fullName) continue;
    const baseKey = normalizeDuplicateNameKey(fullName);
    if (!baseKey) continue;
    const mapKey = `${cls}::${baseKey}`;
    if (!groupsMap.has(mapKey)) {
      groupsMap.set(mapKey, { className: cls, baseName: baseKey, members: [] });
    }
    groupsMap.get(mapKey).members.push({
      id: s.id,
      full_name: fullName,
      class_name: cls,
      hidden_from_roster: Boolean(s.hidden_from_roster),
      attemptCount: Number(attemptCountByStudent[s.id] || 0),
      created_at: s.created_at || '',
    });
  }
  const out = [];
  for (const g of groupsMap.values()) {
    if (g.members.length >= 2) {
      g.members.sort((a, b) => (b.attemptCount - a.attemptCount) || String(a.created_at).localeCompare(String(b.created_at)));
      out.push(g);
    }
  }
  out.sort((a, b) => a.className.localeCompare(b.className, 'vi', { numeric: true }) || a.baseName.localeCompare(b.baseName, 'vi'));
  return out;
}

export async function adminDeleteStudent(userId) {
  if (isSupabaseConfigured()) {
    await supaFetch(`/auth/v1/admin/users/${userId}`, { method: 'DELETE' });
    return { ok: true };
  }
  const store = readLocalCloud();
  store.profiles = (store.profiles || []).filter((p) => p.id !== userId);
  delete store.settings[userId];
  delete store.messages[userId];
  delete store.practice_results[userId];
  delete store.activity_log[userId];
  writeLocalCloud(store);
  return { ok: true };
}

// Supabase REST chỉ trả tối đa 1000 dòng mỗi lần: đọc từng trang để không bỏ sót dữ liệu mới.
async function supaFetchAllRows(endpoint, { pageSize = 1000, maxPages = 200 } = {}) {
  const rows = [];
  const sep = endpoint.includes('?') ? '&' : '?';
  for (let page = 0; page < maxPages; page += 1) {
    const r = await supaFetch(`${endpoint}${sep}limit=${pageSize}&offset=${page * pageSize}`);
    if (!r.ok || !Array.isArray(r.data)) return { ok: rows.length > 0, rows, partial: true };
    rows.push(...r.data);
    if (r.data.length < pageSize) break;
  }
  return { ok: true, rows };
}

// Đếm số dòng thật trên Supabase (không tải dữ liệu về).
async function supaCountRows(filterQuery) {
  try {
    const url = `${process.env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${filterQuery}`;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const resp = await fetch(url, {
      method: 'GET',
      headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact', Range: '0-0', 'Range-Unit': 'items' },
      signal: AbortSignal.timeout(20_000),
    });
    const cr = resp.headers.get('content-range') || '';
    const total = Number(cr.split('/')[1]);
    return Number.isFinite(total) ? total : null;
  } catch {
    return null;
  }
}

// Thứ Hai 00:00 của tuần hiện tại theo giờ Việt Nam (UTC+7), trả về mốc thời gian UTC.
function vnWeekStartMs(nowMs = Date.now()) {
  const VN = 7 * 3600 * 1000;
  const vn = new Date(nowMs + VN);
  const dow = (vn.getUTCDay() + 6) % 7; // 0 = Thứ Hai
  const vnMidnight = Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()) - dow * 24 * 3600 * 1000;
  return vnMidnight - VN;
}

function buildWeeklyBuckets(rows, weekStart) {
  const weekly = [0, 0, 0, 0, 0, 0, 0]; // T2..CN
  const DAY = 24 * 3600 * 1000;
  for (const a of rows) {
    if (!a || !a.created_at) continue;
    const ts = new Date(a.created_at).getTime();
    if (!Number.isFinite(ts) || ts < weekStart) continue;
    const idx = Math.floor((ts - weekStart) / DAY);
    if (idx >= 0 && idx < 7) weekly[idx] += 1;
  }
  return weekly;
}

export async function getPublicDashboardStats() {
  const weekStart = vnWeekStartMs();
  if (!isSupabaseConfigured()) {
    // Chạy cục bộ: tính từ kho dữ liệu trên máy
    try {
      const store = readLocalCloud();
      const students = (store.profiles || []).filter((p) => p.role === 'student');
      const all = [];
      for (const arr of Object.values(store.activity_log || {})) if (Array.isArray(arr)) all.push(...arr);
      const cnt = (t) => all.filter((a) => a && a.event_type === t).length;
      return {
        ok: true, available: true,
        studentsCount: students.length,
        loginCount: cnt('login'),
        practiceCount: cnt('quiz_attempt'),
        questionsCount: cnt('chat_question'),
        weekly: buildWeeklyBuckets(all, weekStart),
        weekStart: new Date(weekStart).toISOString(),
      };
    } catch {
      return { ok: false, available: false };
    }
  }
  try {
    const sinceIso = new Date(weekStart).toISOString();
    const [studentsCount, loginCount, practiceCount, questionsCount, weekRes] = await Promise.all([
      supaCountRows('profiles?role=eq.student&select=id'),
      supaCountRows('activity_log?event_type=in.(login,student_login)&select=event_type'),
      supaCountRows('activity_log?event_type=eq.quiz_attempt&select=event_type'),
      supaCountRows('activity_log?event_type=eq.chat_question&select=event_type'),
      supaFetchAllRows(`/rest/v1/activity_log?created_at=gte.${encodeURIComponent(sinceIso)}&select=created_at&order=created_at.asc`),
    ]);
    if (studentsCount === null && questionsCount === null && !weekRes.ok) {
      return { ok: false, available: false };
    }
    return {
      ok: true,
      available: true,
      studentsCount: studentsCount || 0,
      loginCount: loginCount || 0,
      practiceCount: practiceCount || 0,
      questionsCount: questionsCount || 0,
      weekly: buildWeeklyBuckets(weekRes.rows || [], weekStart),
      weekStart: sinceIso,
    };
  } catch {
    return { ok: false, available: false };
  }
}

export async function getClassActivityStats() {
  let students = [];
  let logs = [];

  if (isSupabaseConfigured()) {
    const [profRes, actRes] = await Promise.all([
      supaFetchAllRows('/rest/v1/profiles?role=eq.student&select=id,class_name&order=id.asc'),
      supaFetchAllRows('/rest/v1/activity_log?select=user_id,event_type&order=created_at.asc'),
    ]);
    students = profRes.rows || [];
    logs = actRes.rows || [];
  } else {
    const store = readLocalCloud();
    students = (store.profiles || []).filter((p) => p.role === 'student');
    for (const [uid, arr] of Object.entries(store.activity_log || {})) {
      if (Array.isArray(arr)) {
        arr.forEach((a) => logs.push({ user_id: uid, event_type: a.event_type }));
      }
    }
  }

  const userClassMap = new Map();
  const classMap = new Map();
  const ensureClass = (cls) => {
    const key = String(cls || 'Chưa rõ').trim() || 'Chưa rõ';
    if (!classMap.has(key)) {
      classMap.set(key, {
        className: key,
        studentsCount: 0,
        loginCount: 0,
        chatCount: 0,
        gradeImageCount: 0,
        practiceCount: 0,
        totalTurns: 0,
      });
    }
    return classMap.get(key);
  };

  for (const s of students) {
    const cls = String(s.class_name || 'Chưa rõ').trim() || 'Chưa rõ';
    userClassMap.set(s.id, cls);
    ensureClass(cls).studentsCount += 1;
  }

  for (const l of logs) {
    const cls = userClassMap.get(l.user_id);
    if (!cls) continue;
    const row = ensureClass(cls);
    if (l.event_type === 'login' || l.event_type === 'student_login') row.loginCount += 1;
    else if (l.event_type === 'chat_question') { row.chatCount += 1; row.totalTurns += 1; }
    else if (l.event_type === 'grade_image') { row.gradeImageCount += 1; row.totalTurns += 1; }
    else if (l.event_type === 'quiz_attempt') { row.practiceCount += 1; row.totalTurns += 1; }
  }

  const classes = [...classMap.values()].sort((a, b) =>
    (b.totalTurns - a.totalTurns) || (b.loginCount - a.loginCount) || a.className.localeCompare(b.className, 'vi')
  );
  const totals = classes.reduce((acc, c) => {
    acc.totalLogins += c.loginCount;
    acc.totalChats += c.chatCount;
    acc.totalImages += c.gradeImageCount;
    acc.totalPractices += c.practiceCount;
    acc.totalTurns += c.totalTurns;
    return acc;
  }, { totalLogins: 0, totalChats: 0, totalImages: 0, totalPractices: 0, totalTurns: 0, activeClassesCount: classes.length });

  return { ok: true, totals, classes };
}
