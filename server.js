/**
 * TRỢ GIẢNG AI — KIỂM TRA BÀI LÀM QUA ẢNH
 * Backend Server Node.js (ES Module, Node v20+)
 * Tích hợp Gemini Multimodal API (Hỗ trợ Multi-Key Rotation & Auto-Failover)
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import url, { fileURLToPath } from 'url';
import crypto from 'crypto';
import { execSync } from 'child_process';
import {
  authenticateRequest,
  checkLoginLockout,
  recordFailedAttempt,
  clearFailedAttempts,
  getPublicAuthConfig,
  getSecurityStatus,
  setAllowSelfRegister,
  loginStudent,
  loginAdmin,
  refreshAuthSession,
  registerStudent,
  loadUserCloudData,
  loadBatchStudentReportData,
  syncUserCloudData,
  changeUserPassword,
  adminListStudents,
  adminUpdateStudent,
  adminDeleteStudent,
  getPublicDashboardStats,
  getClassActivityStats,
  isValidSchoolClass,
  parseGradeFromClassName,
  adminSetStudentHidden,
  findDuplicateStudentGroups,
  checkAndIncrementRateLimit,
  getStudentWeeklyGoal,
  setStudentWeeklyGoal,
  loadStudentRewardCounters,
} from './authStore.js';
import { applyLineVerificationToGrading } from './lineVerifier.js';
import {
  createExam,
  updateExam,
  getAdminExamDetail,
  listExamsForClient,
  getExamMetaById,
  deleteExamById,
  startExamAttempt,
  getActiveExamAttemptForStudent,
  advanceExamQuestion,
  recordExamLeave,
  submitExamAttempt,
  getExamReviewAfterClose,
  getAdminExamAttemptsReport,
  saveExamTeacherComment,
  buildExamClassReport,
  reopenExamAttempt,
  regradeExamAttempts,
  checkExamDatabaseSchema,
  getStudentSubmittedExamsSummary,
  quickExamScheduleAction,
  confirmExamAnswer,
  saveAttemptWhyWrongCache,
  getExamAttemptCountsByStudent,
  mergeStudentExamAttempts,
  getEssayGradingList,
  saveEssayAiProposal,
  confirmEssayGrade,
  getEssayAttemptDetail,
  getEssayItemForGrading,
  saveEssayDraft,
  approveEssayGradesBulk,
  publishEssayGrades,
  computeStudentMasteryReport,
  computeClassMasteryMatrix,
  getExamLeaderboard,
  buildNotSubmittedReport,
  getAttemptAiContext,
} from './examMode.js';
import { parseExamText, validateParsedQuestions } from './examParser.js';
import { createRequire } from 'module';
import vm from 'vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CURRICULUM_DATA = loadCjsModule(path.join(__dirname, 'curriculum_data.js'));

export const APP_VERSION = (() => {
  const envSha = String(process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT_SHA || '').trim();
  if (envSha) return envSha.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'dev';
  } catch {
    return 'dev';
  }
})();

const examApiLogs = [];
export function recordExamApiLog(entry) {
  examApiLogs.unshift({
    timestamp: new Date().toISOString(),
    endpoint: entry?.endpoint || '',
    studentId: entry?.studentId || '',
    studentName: entry?.studentName || '',
    statusCode: Number(entry?.statusCode || 500),
    durationMs: Number(entry?.durationMs || 0),
    message: String(entry?.message || ''),
  });
  if (examApiLogs.length > 200) examApiLogs.length = 200;
}
export function getClientIp(req) {
  const xff = req.headers?.['x-forwarded-for'];
  if (xff) {
    const first = String(xff).split(',')[0].trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || 'unknown';
}

async function requireAuth(req, res) {
  const auth = await authenticateRequest(req);
  if (!auth) {
    sendJson(res, 401, { ok: false, message: 'Vui lòng đăng nhập để tiếp tục.' });
    return null;
  }
  return auth;
}

async function requireAdminAuth(req, res) {
  const auth = await requireAuth(req, res);
  if (!auth) return null;
  if (auth.profile?.role !== 'admin') {
    sendJson(res, 403, { ok: false, message: 'Chỉ Quản trị viên (giáo viên) mới có quyền truy cập.' });
    return null;
  }
  return auth;
}

// Cầu nối dịch tự động nội dung bài giảng HTML (chỉ tiếng Việt) sang tiếng Anh khi học sinh chọn English/Song ngữ.
const LECTURE_TRANSLATE_BRIDGE = "(function () {\n  if (window.__aiTrBridge) return;\n  window.__aiTrBridge = true;\n  var GRADE = Number(window.__LEC_GRADE__ || 0) || 0;\n  var VI_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;\n  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, CODE: 1, PRE: 1, INPUT: 1, SELECT: 1, OPTION: 1, IFRAME: 1, CANVAS: 1 };\n  var INLINE_TAGS = { B: 1, I: 1, U: 1, EM: 1, STRONG: 1, SPAN: 1, SUP: 1, SUB: 1, BR: 1, SMALL: 1, MARK: 1, A: 1, LABEL: 1, IMG: 1, TSPAN: 1, KBD: 1, VAR: 1, S: 1 };\n  var CACHE_KEY = 'ai_tr_cache_v1';\n  var lang = 'vi';\n  try {\n    var qp = new URLSearchParams(location.search).get('lang');\n    if (qp === 'en' || qp === 'bi') lang = qp;\n  } catch (e) {}\n  var memCache = {};\n  try { memCache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { memCache = {}; }\n  var originals = new WeakMap();\n  var doneUnits = new WeakSet();\n  var doneTexts = new WeakSet();\n  var applying = false;\n  var pending = false;\n  var inflight = 0;\n  var badge = null;\n\n  function saveCache() {\n    try {\n      var keys = Object.keys(memCache);\n      if (keys.length > 1500) {\n        keys.slice(0, keys.length - 1200).forEach(function (k) { delete memCache[k]; });\n      }\n      localStorage.setItem(CACHE_KEY, JSON.stringify(memCache));\n    } catch (e) {}\n  }\n\n  function isMath(el) {\n    return !!(el && el.closest && el.closest('.katex, .katex-display, mjx-container, .MathJax, math, [data-no-translate], [contenteditable=\"true\"]'));\n  }\n\n  function isHidden(el) {\n    if (!el || !el.getClientRects) return false;\n    if (el.closest && el.closest('[aria-hidden=\"true\"]') && !el.closest('svg')) return true;\n    return false;\n  }\n\n  // Bỏ dấu ` thừa do Markdown (vd: \"Dấu `–`\") trong chữ thường của bài giảng.\n  function cleanBackticks(root) {\n    var w = document.createTreeWalker(root || document.body, NodeFilter.SHOW_TEXT, null);\n    var n;\n    while ((n = w.nextNode())) {\n      if (n.nodeValue && n.nodeValue.indexOf('`') >= 0) {\n        var p = n.parentElement;\n        if (!p || SKIP_TAGS[p.tagName] || isMath(p)) continue;\n        n.nodeValue = n.nodeValue.replace(/`/g, '');\n      }\n    }\n  }\n\n  function unitTemplate(el) {\n    var parts = [];\n    var nodes = [];\n    var hasVi = false;\n    for (var i = 0; i < el.childNodes.length; i++) {\n      var c = el.childNodes[i];\n      if (c.nodeType === 3) {\n        parts.push(c.nodeValue);\n        if (VI_RE.test(c.nodeValue)) hasVi = true;\n      } else if (c.nodeType === 1) {\n        if (c.classList && c.classList.contains('ai-tr-bi')) continue;\n        if (!INLINE_TAGS[c.tagName.toUpperCase()] && !isMath(c) && !(c.classList && (c.classList.contains('katex') || c.classList.contains('katex-display')))) return null;\n        nodes.push(c);\n        parts.push('[[' + (nodes.length - 1) + ']]');\n      }\n    }\n    var tpl = parts.join('').replace(/\\s+/g, ' ').trim();\n    if (!hasVi || !tpl || tpl.length > 1400) return null;\n    return { tpl: tpl, nodes: nodes };\n  }\n\n  function collectUnits() {\n    var out = [];\n    var seen = new Set();\n    var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);\n    var n;\n    while ((n = w.nextNode())) {\n      if (!n.nodeValue || !VI_RE.test(n.nodeValue)) continue;\n      var el = n.parentElement;\n      if (!el || SKIP_TAGS[el.tagName.toUpperCase()] || isMath(el) || isHidden(el)) continue;\n      if (el.closest('#ai-tr-badge, .ai-tr-bi')) continue;\n      if (seen.has(el) || doneUnits.has(el)) continue;\n      if (lang === 'bi' && INLINE_TAGS[el.tagName.toUpperCase()]) {\n        var anc = el.parentElement, inDone = false;\n        while (anc) { if (doneUnits.has(anc) || seen.has(anc)) { inDone = true; break; } anc = anc.parentElement; }\n        if (inDone) continue;\n      }\n      seen.add(el);\n      var t = unitTemplate(el);\n      if (!t) {\n        // Phần tử có con dạng khối: dịch riêng từng đoạn chữ.\n        if (doneTexts.has(n)) { seen.delete(el); continue; }\n        t = { tpl: n.nodeValue.replace(/\\s+/g, ' ').trim(), nodes: [], textNode: n };\n        if (!t.tpl) continue;\n        seen.delete(el);\n      }\n      t.el = el;\n      out.push(t);\n    }\n    return out;\n  }\n\n  function buildNodes(text, tokenNodes, clone) {\n    var frag = document.createDocumentFragment();\n    var re = /\\[\\[(\\d+)\\]\\]/g;\n    var last = 0;\n    var m;\n    var used = {};\n    while ((m = re.exec(text))) {\n      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));\n      var idx = Number(m[1]);\n      var node = tokenNodes[idx];\n      if (node && !used[idx]) {\n        frag.appendChild(clone ? node.cloneNode(true) : node);\n        used[idx] = 1;\n      }\n      last = m.index + m[0].length;\n    }\n    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));\n    if (!clone) {\n      tokenNodes.forEach(function (nd, i) { if (!used[i]) frag.appendChild(nd); });\n    }\n    return frag;\n  }\n\n  function applyUnit(u, en) {\n    if (!en) return;\n    if (u.textNode) {\n      if (!u.textNode.parentNode) return;\n      doneTexts.add(u.textNode);\n      if (!originals.has(u.textNode)) originals.set(u.textNode, u.textNode.nodeValue);\n      if (lang === 'bi') {\n        var sp = document.createElement('span');\n        sp.className = 'ai-tr-bi';\n        sp.setAttribute('style', 'display:block;font-size:.86em;color:#1d4ed8;font-style:italic;font-weight:500;margin-top:2px');\n        sp.textContent = en;\n        u.textNode.parentNode.insertBefore(sp, u.textNode.nextSibling);\n        trackBi(sp);\n      } else {\n        var lead = (u.textNode.nodeValue.match(/^\\s*/) || [''])[0];\n        var tail = (u.textNode.nodeValue.match(/\\s*$/) || [''])[0];\n        u.textNode.nodeValue = lead + en + tail;\n        trackText(u.textNode);\n      }\n      return;\n    }\n    var el = u.el;\n    if (!el.isConnected) return;\n    if (!originals.has(el)) originals.set(el, Array.prototype.slice.call(el.childNodes));\n    if (lang === 'bi') {\n      var span = document.createElement('span');\n      span.className = 'ai-tr-bi';\n      span.setAttribute('style', 'display:block;font-size:.86em;color:#1d4ed8;font-style:italic;font-weight:500;margin-top:2px');\n      span.appendChild(buildNodes(en, u.nodes, true));\n      el.appendChild(span);\n      trackBi(span);\n    } else {\n      el.replaceChildren(buildNodes(en, u.nodes, false));\n      trackEl(el);\n    }\n    doneUnits.add(el);\n  }\n\n  var trackedEls = [];\n  var trackedTexts = [];\n  var trackedBi = [];\n  function trackEl(el) { trackedEls.push(el); }\n  function trackText(n) { trackedTexts.push(n); }\n  function trackBi(s) { trackedBi.push(s); }\n\n  function restoreAll() {\n    applying = true;\n    trackedBi.forEach(function (s) { if (s.parentNode) s.parentNode.removeChild(s); });\n    trackedEls.forEach(function (el) {\n      var orig = originals.get(el);\n      if (orig && el.isConnected) el.replaceChildren.apply(el, orig);\n      originals.delete(el);\n    });\n    trackedTexts.forEach(function (n) {\n      var o = originals.get(n);\n      if (o !== undefined) n.nodeValue = o;\n      originals.delete(n);\n    });\n    trackedEls = []; trackedTexts = []; trackedBi = [];\n    doneUnits = new WeakSet();\n    doneTexts = new WeakSet();\n    applying = false;\n    if (observer) observer.takeRecords();\n  }\n\n  function setBadge(state) {\n    if (lang === 'vi') { if (badge) badge.style.display = 'none'; return; }\n    if (!badge) {\n      badge = document.createElement('div');\n      badge.id = 'ai-tr-badge';\n      badge.setAttribute('data-no-translate', '1');\n      badge.setAttribute('style', 'position:fixed;right:8px;bottom:8px;z-index:2147483647;background:rgba(15,23,42,.82);color:#fff;font:600 11px/1.3 system-ui,sans-serif;padding:4px 8px;border-radius:8px;pointer-events:none');\n      document.body.appendChild(badge);\n    }\n    badge.style.display = 'block';\n    badge.textContent = state === 'busy' ? 'Translating…' : (state === 'error' ? 'Translation unavailable — showing Vietnamese' : 'Auto-translated by AI');\n  }\n\n  function notifyLayout() {\n    try { window.dispatchEvent(new Event('resize')); } catch (e) {}\n  }\n\n  function translatePass() {\n    pending = false;\n    if (lang === 'vi') return;\n    var units = collectUnits();\n    if (!units.length) return;\n    var need = [];\n    applying = true;\n    units.forEach(function (u) {\n      var hit = memCache[u.tpl];\n      if (hit) applyUnit(u, hit);\n      else need.push(u);\n    });\n    applying = false;\n    if (observer) observer.takeRecords();\n    notifyLayout();\n    if (!need.length) { setBadge('done'); return; }\n    var uniq = [];\n    var seenTpl = {};\n    need.forEach(function (u) { if (!seenTpl[u.tpl]) { seenTpl[u.tpl] = 1; uniq.push(u.tpl); } });\n    var batches = [];\n    var cur = [];\n    var len = 0;\n    uniq.forEach(function (t) {\n      if (cur.length >= 40 || len + t.length > 6000) { batches.push(cur); cur = []; len = 0; }\n      cur.push(t); len += t.length;\n    });\n    if (cur.length) batches.push(cur);\n    setBadge('busy');\n    batches.forEach(function (batch) {\n      inflight += 1;\n      fetch('/api/translate-batch', {\n        method: 'POST',\n        headers: { 'Content-Type': 'application/json' },\n        body: JSON.stringify({ texts: batch, lang: 'en', grade: GRADE }),\n      }).then(function (r) { return r.json().catch(function () { return {}; }); }).then(function (data) {\n        inflight -= 1;\n        if (!data || !data.ok || !Array.isArray(data.translations)) { setBadge('error'); return; }\n        batch.forEach(function (t, i) { if (data.translations[i]) memCache[t] = data.translations[i]; });\n        saveCache();\n        if (lang === 'vi') return;\n        applying = true;\n        need.forEach(function (u) {\n          if (batch.indexOf(u.tpl) >= 0 && memCache[u.tpl]) applyUnit(u, memCache[u.tpl]);\n        });\n        applying = false;\n        if (observer) observer.takeRecords();\n        notifyLayout();\n        if (!inflight) setBadge('done');\n      }).catch(function () { inflight -= 1; setBadge('error'); });\n    });\n  }\n\n  function schedule() {\n    if (pending) return;\n    pending = true;\n    setTimeout(function () { cleanBackticks(); translatePass(); }, 220);\n  }\n\n  var observer = null;\n  function start() {\n    cleanBackticks();\n    observer = new MutationObserver(function () { if (!applying) schedule(); });\n    observer.observe(document.body, { childList: true, subtree: true, characterData: true });\n    if (lang !== 'vi') schedule();\n  }\n\n  window.addEventListener('message', function (ev) {\n    var d = ev.data || {};\n    if (d.type !== 'lang') return;\n    var nl = (d.lang === 'en' || d.lang === 'bi') ? d.lang : 'vi';\n    if (nl === lang) return;\n    restoreAll();\n    lang = nl;\n    setBadge('done');\n    if (lang !== 'vi') schedule();\n    else notifyLayout();\n  });\n\n  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);\n  else start();\n})();\n";

export function injectLectureTranslateBridge(html, grade = '') {
  const g = parseInt(String(grade || '').replace(/\D/g, ''), 10) || 0;
  const tag = `<script id="ai-tr-grade">window.__LEC_GRADE__=${g};</script>\n<script id="ai-tr-bridge">${LECTURE_TRANSLATE_BRIDGE}</script>`;
  const out = String(html || '');
  if (/<\/body>/i.test(out)) return out.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${tag}\n</body>`);
  return `${out}\n${tag}`;
}

export function buildHtmlLecturePresentationHtml(rawHtml, initialScale = 1) {
  const injectedCss = `
<style id="pres-injected-style">
  :root { --pres-scale: ${Number(initialScale) || 1}; }
  html, body {
    background: #ffffff !important;
    color: #0f172a !important;
    margin: 0 !important;
    padding: 0 !important;
    width: 100vw !important;
    height: 100vh !important;
    overflow: hidden !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
  }
  aside, nav, header,
  [class*="sidebar"], [id*="sidebar"],
  [class*="slide-list"], [id*="slide-list"],
  [class*="toc"], [class*="outline"], [class*="left-panel"],
  [class*="topbar"], [class*="toolbar"], [class*="header"],
  [class*="export"], button[onclick*="csv" i], button[onclick*="export" i],
  .teacher-note, .pedagogical-note, .gv-note,
  [class*="teacher-note"], [class*="pedagog"], [data-teacher-note], [data-gv-note] {
    display: none !important;
  }
  .pres-stage-target {
    width: 820px !important;
    max-width: 820px !important;
    margin: 0 auto !important;
    padding: 24px 32px !important;
    background: #ffffff !important;
    box-sizing: border-box !important;
    transform-origin: center center !important;
  }
  .pres-stage-target h1, .pres-stage-target h2, .pres-stage-target .slide-title {
    font-size: 42px !important;
    line-height: 1.18 !important;
    font-weight: 800 !important;
    color: #020617 !important;
  }
  .pres-stage-target p, .pres-stage-target li, .pres-stage-target td, .pres-stage-target th, .pres-stage-target .slide-body, .pres-stage-target .slide-text {
    font-size: 28px !important;
    line-height: 1.38 !important;
    font-weight: 600 !important;
    color: #0f172a !important;
  }
  .pres-stage-target .katex { font-size: 1.25em !important; }
  .pres-stage-target svg {
    max-width: 100% !important;
    max-height: 300px !important;
    width: auto !important;
    height: auto !important;
  }
  /* Điện thoại dọc: không ép khung 820px (bị cắt chữ hai bên), cho cuộn dọc */
  @media (max-width: 700px) {
    html, body { display: block !important; overflow-x: hidden !important; overflow-y: auto !important; height: auto !important; min-height: 100vh !important; }
    .pres-stage-target { width: 100% !important; max-width: 100% !important; padding: 12px 14px !important; transform: none !important; }
    .pres-stage-target h1, .pres-stage-target h2, .pres-stage-target .slide-title { font-size: calc(26px * var(--pres-scale, 1)) !important; }
    .pres-stage-target p, .pres-stage-target li, .pres-stage-target td, .pres-stage-target th, .pres-stage-target .slide-body, .pres-stage-target .slide-text { font-size: calc(18px * var(--pres-scale, 1)) !important; }
    .pres-stage-target svg { max-height: 220px !important; }
    .pres-stage-target img, .pres-stage-target table { max-width: 100% !important; }
  }
</style>`;

  const injectedJs = `
<script id="pres-injected-bridge">
(function() {
  var userScale = ${Number(initialScale) || 1};
  function hideChromeAndNotes() {
    document.querySelectorAll('button, a, div, section, aside').forEach(function(el) {
      var txt = (el.textContent || '').trim();
      if (el.tagName === 'BUTTON' && /xuất csv|chế độ|trình chiếu|chạy giờ/i.test(txt) && txt.length < 40) {
        el.style.setProperty('display', 'none', 'important');
      }
      if (/^(?:ghi chú sư phạm|ghi chú gv|lưu ý giáo viên|lưu ý \\(gv\\)|pedagogical note)/i.test(txt) && el.children.length <= 6) {
        el.style.setProperty('display', 'none', 'important');
      }
      if (/HĐ\\s*1\\b/i.test(txt) && /Slide\\s*1\\b/i.test(txt) && el.offsetWidth > 0 && el.offsetWidth < 460 && el.offsetHeight > 200) {
        el.style.setProperty('display', 'none', 'important');
      }
    });
  }
  function getStageEl() {
    return document.querySelector('main, [class*="slide-stage"], [class*="slide-content"], [class*="main-content"], .slide.active, #slide-container, article') || document.body;
  }
  function fitSlideToScreen() {
    var stage = getStageEl();
    if (!stage) return;
    stage.classList.add('pres-stage-target');
    stage.style.transform = 'none';
    if ((window.innerWidth || 1366) <= 700) {
      document.documentElement.style.setProperty('--pres-scale', String(userScale));
      return;
    }
    var sw = Math.max(stage.scrollWidth || 0, stage.offsetWidth || 0, 820);
    var sh = Math.max(stage.scrollHeight || 0, stage.offsetHeight || 0, 420);
    var vw = window.innerWidth || 1366;
    var vh = window.innerHeight || 768;
    var fit = Math.min((vw * 0.94) / sw, (vh * 0.9) / sh);
    var ratio = Math.max(0.5, Math.round(fit * userScale * 1000) / 1000);
    stage.style.transformOrigin = 'center center';
    stage.style.transform = 'scale(' + ratio + ')';
  }
  function findNavButton(dir) {
    var re = dir === 'next' ? /slide tiếp theo|tiếp theo|tiếp\\s*→|next/i : /slide trước|←\\s*trước|quay lại|prev/i;
    var btns = Array.from(document.querySelectorAll('button, [role="button"], a'));
    var hit = btns.find(function(b) { return re.test((b.textContent || '').trim()); });
    if (hit) return hit;
    return document.querySelector(dir === 'next' ? '#next-btn, .next-btn, [data-action="next"]' : '#prev-btn, .prev-btn, [data-action="prev"]');
  }
  function syncCounter() {
    var m = (document.body.innerText || '').match(/(\\d+)\\s*\\/\\s*(\\d+)/);
    if (m) {
      window.parent.postMessage({ type: 'pres-counter', text: m[1] + ' / ' + m[2] }, '*');
    }
  }
  function triggerNav(dir) {
    var btn = findNavButton(dir);
    if (btn) { btn.click(); }
    else {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: dir === 'next' ? 'ArrowRight' : 'ArrowLeft', bubbles: true }));
    }
    setTimeout(function() { hideChromeAndNotes(); fitSlideToScreen(); syncCounter(); }, 40);
  }
  window.addEventListener('message', function(ev) {
    var d = ev.data || {};
    if (d.type === 'pres-next') triggerNav('next');
    else if (d.type === 'pres-prev') triggerNav('prev');
    else if (d.type === 'pres-scale') { userScale = Number(d.scale) || 1; fitSlideToScreen(); }
  });
  window.addEventListener('resize', fitSlideToScreen);
  document.addEventListener('keydown', function(e) {
    if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault(); triggerNav('next');
      window.parent.postMessage({ type: 'pres-timer-reset' }, '*');
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault(); triggerNav('prev');
      window.parent.postMessage({ type: 'pres-timer-reset' }, '*');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      window.parent.postMessage({ type: 'pres-exit' }, '*');
    }
  });
  document.addEventListener('click', function(e) {
    if (e.target && e.target.closest('button, a, input, select, textarea, label')) return;
    triggerNav('next');
    window.parent.postMessage({ type: 'pres-timer-reset' }, '*');
  });
  window.addEventListener('DOMContentLoaded', function() { hideChromeAndNotes(); fitSlideToScreen(); syncCounter(); });
  window.addEventListener('load', function() { hideChromeAndNotes(); fitSlideToScreen(); syncCounter(); });
  setTimeout(function() { hideChromeAndNotes(); fitSlideToScreen(); syncCounter(); }, 150);
})();
</script>`;

  let out = String(rawHtml || '');
  if (/<\/head>/i.test(out)) out = out.replace(/<\/head>/i, `${injectedCss}\n</head>`);
  else out = `${injectedCss}\n${out}`;
  if (/<\/body>/i.test(out)) out = out.replace(/<\/body>/i, `${injectedJs}\n</body>`);
  else out = `${out}\n${injectedJs}`;
  return out;
}

export function getExamApiLogs() {
  return [...examApiLogs];
}

const _cjsRequire = createRequire(import.meta.url);
function loadCjsModule(filePath) {
  const resolved = path.resolve(filePath);
  const mod = { exports: {} };
  const localReq = (id) => id.startsWith('.')
    ? loadCjsModule(path.resolve(path.dirname(resolved), id.endsWith('.js') ? id : `${id}.js`))
    : _cjsRequire(id);
  vm.runInNewContext(fs.readFileSync(resolved, 'utf8'), {
    module: mod,
    exports: mod.exports,
    require: localReq,
    __filename: resolved,
    __dirname: path.dirname(resolved),
    console,
    process,
    Buffer,
  });
  return mod.exports;
}

const {
  normGrade,
  buildScopeInstruction,
  glossaryFor,
  checkGradeViolation,
  buildRetryInstruction,
} = loadCjsModule(path.join(__dirname, 'gradeScope.js'));

function parseScopeGrade(gradeInput) {
  const m = String(gradeInput || '').match(/([6-9])/);
  return normGrade(m ? m[1] : 9);
}

function buildOfficialGlossaryLine(grade, text, lang) {
  if (lang !== 'en' && lang !== 'bilingual' && lang !== 'bi') return '';
  const terms = glossaryFor(parseScopeGrade(grade), text || '');
  if (!terms.length) return '';
  return `\nUse these official terms: ${terms.map((t) => `${t.en} = ${t.vi}`).join('; ')}.`;
}

async function runGradeScopeGuard({ grade, question = '', generateFn, endpoint = '/api/chat', allowRetry = null }) {
  const g = parseScopeGrade(grade);
  const firstRes = await generateFn(null);
  const check1 = checkGradeViolation(g, firstRes?.text || '', question);
  if (check1.ok) {
    return { ...firstRes, retried: false, violatedAfterRetry: false, violations: [] };
  }
  if (typeof allowRetry === 'function' && !allowRetry()) {
    // Không đủ thời gian sinh lại: giữ kết quả, gắn lưu ý kiến thức lớp trên.
    return { ...firstRes, retried: false, violatedAfterRetry: true, violations: check1.violations };
  }
  const retryInstruction = buildRetryInstruction(g, check1.violations);
  const secondRes = await generateFn(retryInstruction);
  const check2 = checkGradeViolation(g, secondRes?.text || '', question);
  if (!check2.ok) {
    const vNames = check2.violations.map((v) => `${v.name} (lớp ${v.grade})`).join('; ');
    recordGeminiError({
      endpoint,
      status: 'GRADE_SCOPE_VIOLATION',
      keyIndex: null,
      message: `Lớp ${g} | Câu hỏi: ${String(question || '').slice(0, 120)} | Vi phạm: ${vNames}`,
    });
  }
  return {
    ...secondRes,
    retried: true,
    violatedAfterRetry: !check2.ok,
    violations: check2.violations,
  };
}

// 1. TỰ ĐỘNG ĐỌC BIẾN MÔI TRƯỜNG TỪ .env VÀ .env.local (.env.local ưu tiên hơn)
export function loadEnv() {
  for (const fname of ['.env', '.env.local']) {
    const envPath = path.join(__dirname, fname);
    if (fs.existsSync(envPath)) {
      const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const idx = trimmed.indexOf('=');
        if (idx !== -1) {
          const key = trimmed.slice(0, idx).trim();
          let val = trimmed.slice(idx + 1).trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          process.env[key] = val;
        }
      }
    }
  }
}
loadEnv();

export const PORT = parseInt(process.env.PORT || '5000', 10);

// Quản lý danh sách API Key, xoay vòng đều theo từng câu hỏi, và theo dõi trạng thái key × mô hình
let requestCounter = 0;
let lastUsedModel = process.env.GEMINI_MODEL || '';
const geminiErrorLogs = [];
const pairCooldowns = new Map();     // `${keyIndex}:${model}` -> expiryMs (429 -> 60s)
const keyBadCooldowns = new Map();   // keyIndex -> expiryMs (400/403 -> 10m)
const deadModels = new Set();        // models that returned 404
const keyModelStatus = new Map();    // `${keyIndex}:${model}` -> { keyIndex, model, status, updatedAt }

let cachedModelsList = null;
let cachedModelsAt = 0;
const MODELS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 giờ

function recordGeminiError({ endpoint, status, keyIndex, model, message }) {
  const entry = {
    timestamp: new Date().toISOString(),
    endpoint,
    status: status || 'NETWORK',
    keyIndex: keyIndex != null ? keyIndex + 1 : null,
    model: model || null,
    message: String(message || '').slice(0, 300),
  };
  geminiErrorLogs.unshift(entry);
  if (geminiErrorLogs.length > 20) geminiErrorLogs.length = 20;
  if (keyIndex != null && model) {
    keyModelStatus.set(`${keyIndex}:${model}`, {
      key: `Key #${keyIndex + 1}`,
      model,
      status: String(status),
      updatedAt: entry.timestamp,
    });
  }
  console.error(`[Gemini Error] ${entry.timestamp} | ${endpoint} | Model=${model || '?'} | Status=${entry.status} | Key #${entry.keyIndex || '?'} | ${entry.message}`);
}

function recordKeyModelOk(keyIndex, model) {
  lastUsedModel = model;
  keyModelStatus.set(`${keyIndex}:${model}`, {
    key: `Key #${keyIndex + 1}`,
    model,
    status: 'OK',
    updatedAt: new Date().toISOString(),
  });
}

export function getApiKeys() {
  const parts = [];
  const mainRaw = process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '';
  if (mainRaw) parts.push(...mainRaw.split(/[;,]/));
  for (let i = 2; i <= 10; i++) {
    const k = process.env[`GEMINI_API_KEY_${i}`];
    if (k) parts.push(k);
  }
  return [...new Set(parts.map((k) => k.trim()).filter((k) => k.length > 10))];
}

export function getActiveModel() {
  return lastUsedModel || process.env.GEMINI_MODEL || 'gemini-flash-latest';
}

async function fetchAvailableFlashModels(keys) {
  const now = Date.now();
  if (cachedModelsList && now - cachedModelsAt < MODELS_CACHE_TTL_MS) {
    return cachedModelsList;
  }
  for (let i = 0; i < keys.length; i++) {
    if ((keyBadCooldowns.get(i) || 0) > now) continue;
    try {
      const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        method: 'GET',
        headers: { 'x-goog-api-key': keys[i] },
      });
      if (!resp.ok) continue;
      const data = await resp.json();
      const models = (data.models || [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((name) => /flash/i.test(name) && !/image|audio|tts|thinking|exp|preview/i.test(name));

      const regularFlash = models.filter((n) => !/lite/i.test(n)).sort().reverse();
      const liteFlash = models.filter((n) => /lite/i.test(n)).sort().reverse();
      const ordered = [...new Set([...regularFlash, ...liteFlash])];
      if (ordered.length > 0) {
        cachedModelsList = ordered;
        cachedModelsAt = now;
        return ordered;
      }
    } catch {}
  }
  return cachedModelsList || [];
}

async function getModelFallbackChain(keys) {
  const discovered = await fetchAvailableFlashModels(keys);
  const envModel = (process.env.GEMINI_MODEL || '').trim();
  const chain = [];
  if (envModel) chain.push(envModel);
  for (const m of discovered) {
    if (!chain.includes(m)) chain.push(m);
  }
  if (chain.length === 0) {
    chain.push('gemini-flash-latest', 'gemini-flash-lite-latest');
  }
  return chain.filter((m) => !deadModels.has(m));
}

function normalizeContents(history = [], userText, inlineImage = null) {
  const merged = [];
  for (const h of history) {
    const role = h.role === 'model' ? 'model' : 'user';
    const text = String(h.content || h.text || '').trim();
    if (!text) continue;
    if (merged.length === 0 && role !== 'user') continue; // Lượt đầu bắt buộc là user
    if (merged.length > 0 && merged[merged.length - 1].role === role) {
      merged[merged.length - 1].parts[0].text += '\n' + text;
    } else {
      merged.push({ role, parts: [{ text }] });
    }
  }
  const cleanUserText = String(userText || '').trim();
  const userParts = [];
  if (cleanUserText) userParts.push({ text: cleanUserText });
  if (inlineImage && inlineImage.data) {
    userParts.push({ inlineData: { mimeType: inlineImage.mimeType || 'image/png', data: inlineImage.data } });
  }
  if (userParts.length === 0) userParts.push({ text: 'Xin hỗ trợ bài toán này.' });

  if (merged.length > 0 && merged[merged.length - 1].role === 'user' && !inlineImage) {
    merged[merged.length - 1].parts[0].text += '\n' + cleanUserText;
  } else if (merged.length > 0 && merged[merged.length - 1].role === 'user' && inlineImage) {
    merged.push({ role: 'model', parts: [{ text: 'Đã nhận thông tin.' }] });
    merged.push({ role: 'user', parts: userParts });
  } else {
    merged.push({ role: 'user', parts: userParts });
  }
  return merged;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function extractNonThoughtText(candidate) {
  return (candidate?.content?.parts || [])
    .filter((p) => !p.thought)
    .map((p) => p.text || '')
    .join('');
}

function buildGenerationConfig(baseConfig, includeThinking = true) {
  const cfg = { ...baseConfig, maxOutputTokens: 8192 };
  if (includeThinking) {
    cfg.thinkingConfig = { thinkingBudget: 512 };
  }
  return cfg;
}

async function executeGeminiSingleCall({ endpointName, model, keyToUse, keyIndex, systemInstructionText, contents, generationConfig, timeoutMs = 18000 }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  let useThinking = true;

  for (let pass = 0; pass < 2; pass++) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': keyToUse,
      },
      signal: AbortSignal.timeout(Math.max(5000, timeoutMs)),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstructionText }] },
        contents,
        generationConfig: buildGenerationConfig(generationConfig, useThinking),
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      if (resp.status === 400 && useThinking && /thinking/i.test(errText)) {
        useThinking = false;
        continue; // Mô hình không hỗ trợ thinkingConfig -> bỏ qua tham số này
      }
      const err = new Error(`Gemini ${resp.status} (${model}, Key #${keyIndex + 1}): ${errText}`);
      err.status = resp.status;
      err.errText = errText;
      throw err;
    }

    const data = await resp.json();
    const candidate = data?.candidates?.[0];
    const text = extractNonThoughtText(candidate).trim();
    if (!text) {
      const reason = candidate?.finishReason || data?.promptFeedback?.blockReason || 'EMPTY_RESPONSE';
      throw new Error(`Gemini trả về rỗng hoặc bị chặn (${reason})`);
    }
    return {
      text,
      finishReason: candidate?.finishReason || 'STOP',
      usageMetadata: data?.usageMetadata || null,
    };
  }
}

// timeoutMs: thời gian chờ mỗi lượt gọi (mặc định 18 giây; bài chấm ảnh cần lâu hơn).
// deadlineAt: mốc thời gian (ms) phải dừng thử để không vượt giới hạn 60 giây của Vercel.
async function executeGeminiWithRotation({ endpointName, keys, systemInstructionText, contents, generationConfig, timeoutMs = 18000, deadlineAt = 0 }) {
  const modelChain = await getModelFallbackChain(keys);
  const startKey = requestCounter % keys.length;
  requestCounter = (requestCounter + 1) % 1000000;
  let lastError = null;

  for (const model of modelChain) {
    if (deadModels.has(model)) continue;

    for (let offset = 0; offset < keys.length; offset++) {
      const keyIndex = (startKey + offset) % keys.length;
      const now = Date.now();
      if ((keyBadCooldowns.get(keyIndex) || 0) > now) continue;
      if ((pairCooldowns.get(`${keyIndex}:${model}`) || 0) > now) continue;

      const keyToUse = keys[keyIndex];
      let retried503 = 0;

      while (true) {
        let callTimeout = timeoutMs;
        if (deadlineAt) {
          const remaining = deadlineAt - Date.now();
          if (remaining < 8000) {
            const tErr = lastError || new Error('Hết thời gian chờ AI (deadline).');
            if (!tErr.name || tErr.name === 'Error') tErr.name = 'TimeoutError';
            throw tErr;
          }
          callTimeout = Math.min(timeoutMs, remaining - 2000);
        }
        try {
          const first = await executeGeminiSingleCall({
            endpointName,
            model,
            keyToUse,
            keyIndex,
            systemInstructionText,
            contents,
            generationConfig,
            timeoutMs: callTimeout,
          });

          let fullText = first.text;
          let finalReason = first.finishReason;
          let continuations = 0;

          // Nếu bị MAX_TOKENS: tự động nối tiếp tối đa 2 lần
          while (finalReason === 'MAX_TOKENS' && continuations < 2 && !generationConfig?.responseSchema) {
            continuations += 1;
            const contContents = [
              ...contents,
              { role: 'model', parts: [{ text: fullText }] },
              { role: 'user', parts: [{ text: 'Viết tiếp chính xác từ chỗ đang dừng, không lặp lại phần trước.' }] },
            ];
            const nextPart = await executeGeminiSingleCall({
              endpointName,
              model,
              keyToUse,
              keyIndex,
              systemInstructionText,
              contents: contContents,
              generationConfig,
              timeoutMs,
            });
            fullText += nextPart.text;
            finalReason = nextPart.finishReason;
          }

          recordKeyModelOk(keyIndex, model);
          return { text: fullText, finishReason: finalReason, model, keyIndex: keyIndex + 1, usageMetadata: first.usageMetadata };
        } catch (err) {
          const status = err.status || 'EXCEPTION';
          recordGeminiError({ endpoint: endpointName, status, keyIndex, model, message: err.errText || err.message });
          lastError = err;

          if (status === 404) {
            deadModels.add(model);
            break;
          }
          if (status === 400 || status === 403) {
            keyBadCooldowns.set(keyIndex, Date.now() + 10 * 60 * 1000);
            break;
          }
          const isTimeout = err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout|aborted/i.test(String(err.message || ''));
          if (status === 429) {
            pairCooldowns.set(`${keyIndex}:${model}`, Date.now() + 60 * 1000);
            break;
          }
          if (isTimeout) {
            // Quá giờ thường do bài nặng chứ không do key hỏng: chỉ tạm nghỉ ngắn để lần Thử lại vẫn gọi được.
            pairCooldowns.set(`${keyIndex}:${model}`, Date.now() + 10 * 1000);
            err.isTimeout = true;
            if (deadlineAt && deadlineAt - Date.now() < 8000) throw err;
            break;
          }
          if (status === 503 && retried503 < 2) {
            const waitMs = retried503 === 0 ? 2000 : 4000;
            retried503 += 1;
            await sleep(waitMs);
            continue;
          }
          break;
        }
      }
      if (deadModels.has(model)) break;
    }
  }

  throw lastError || new Error('Tất cả API key và mô hình Gemini đều đang bận hoặc hết hạn mức.');
}

async function streamGeminiSseCall({ model, keyToUse, systemInstructionText, contents, generationConfig, onDelta }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
  let useThinking = true;

  for (let pass = 0; pass < 2; pass++) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': keyToUse,
      },
      signal: AbortSignal.timeout(18000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstructionText }] },
        contents,
        generationConfig: buildGenerationConfig(generationConfig, useThinking),
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      if (resp.status === 400 && useThinking && /thinking/i.test(errText)) {
        useThinking = false;
        continue;
      }
      const err = new Error(`Gemini Stream ${resp.status} (${model}): ${errText}`);
      err.status = resp.status;
      err.errText = errText;
      throw err;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let collected = '';
    let finishReason = 'STOP';
    let usageMetadata = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr || jsonStr === '[DONE]') continue;
        try {
          const parsed = JSON.parse(jsonStr);
          const candidate = parsed?.candidates?.[0];
          if (candidate?.finishReason) finishReason = candidate.finishReason;
          if (parsed?.usageMetadata) usageMetadata = parsed.usageMetadata;
          const chunkText = extractNonThoughtText(candidate);
          if (chunkText) {
            collected += chunkText;
            onDelta(chunkText);
          }
        } catch {}
      }
    }
    return { text: collected, finishReason, usageMetadata };
  }
}

async function executeGeminiStreamWithRotation({ endpointName, keys, systemInstructionText, contents, generationConfig, onDelta }) {
  const modelChain = await getModelFallbackChain(keys);
  const startKey = requestCounter % keys.length;
  requestCounter = (requestCounter + 1) % 1000000;
  let lastError = null;

  for (const model of modelChain) {
    if (deadModels.has(model)) continue;

    for (let offset = 0; offset < keys.length; offset++) {
      const keyIndex = (startKey + offset) % keys.length;
      const now = Date.now();
      if ((keyBadCooldowns.get(keyIndex) || 0) > now) continue;
      if ((pairCooldowns.get(`${keyIndex}:${model}`) || 0) > now) continue;

      const keyToUse = keys[keyIndex];
      let retried503 = 0;

      while (true) {
        let emittedAny = false;
        try {
          const first = await streamGeminiSseCall({
            model,
            keyToUse,
            systemInstructionText,
            contents,
            generationConfig,
            onDelta: (d) => { emittedAny = true; onDelta(d); },
          });

          let fullText = first.text;
          let finalReason = first.finishReason;
          let continuations = 0;

          while (finalReason === 'MAX_TOKENS' && continuations < 2) {
            continuations += 1;
            const contContents = [
              ...contents,
              { role: 'model', parts: [{ text: fullText }] },
              { role: 'user', parts: [{ text: 'Viết tiếp chính xác từ chỗ đang dừng, không lặp lại phần trước.' }] },
            ];
            const nextPart = await streamGeminiSseCall({
              model,
              keyToUse,
              systemInstructionText,
              contents: contContents,
              generationConfig,
              onDelta,
            });
            fullText += nextPart.text;
            finalReason = nextPart.finishReason;
          }

          if (!fullText.trim()) {
            throw new Error('Gemini stream trả về rỗng');
          }
          recordKeyModelOk(keyIndex, model);
          return { text: fullText, finishReason: finalReason, model, keyIndex: keyIndex + 1, usageMetadata: first.usageMetadata };
        } catch (err) {
          const status = err.status || 'EXCEPTION';
          recordGeminiError({ endpoint: endpointName, status, keyIndex, model, message: err.errText || err.message });
          lastError = err;
          if (emittedAny) {
            // Đã stream một phần ra client -> ném lỗi để client hiện nút Viết tiếp
            err.partialStreamed = true;
            throw err;
          }
          if (status === 404) { deadModels.add(model); break; }
          if (status === 400 || status === 403) { keyBadCooldowns.set(keyIndex, Date.now() + 10 * 60 * 1000); break; }
          if (status === 429) { pairCooldowns.set(`${keyIndex}:${model}`, Date.now() + 60 * 1000); break; }
          if (status === 503 && retried503 < 2) {
            const waitMs = retried503 === 0 ? 2000 : 4000;
            retried503 += 1;
            await sleep(waitMs);
            continue;
          }
          break;
        }
      }
      if (deadModels.has(model)) break;
    }
  }

  throw lastError || new Error('Tất cả API key và mô hình Gemini đều đang bận hoặc hết hạn mức.');
}

// 2. NẠP HỆ THỐNG TRI THỨC TỪ src/ai-config
export function loadKnowledgeBase() {
  const read = (rel) => {
    const full = path.join(__dirname, rel);
    return fs.existsSync(full) ? fs.readFileSync(full, 'utf-8') : '';
  };

  return {
    skillOcr: read('src/ai-config/skills/skill-ocr-va-chuan-hoa-toan.md'),
    skillPhanTich: read('src/ai-config/skills/skill-phan-tich-loi-su-pham.md'),
    persona: read('src/ai-config/persona/tinh-cach-tro-giang.md'),
    agentConfig: read('src/ai-config/agents/tro-giang-cham-bai.agent.md'),
  };
}

export function buildSystemInstruction(kb = loadKnowledgeBase()) {
  return `
# HỆ THỐNG TRI THỨC VÀ QUY TẮC CỦA AGENT TRỢ GIẢNG TOÁN HỌC (GDPT 2018)

## [PHẦN 1: CẤU HÌNH AGENT]
${kb.agentConfig}

## [PHẦN 2: TÍNH CÁCH & GIỌNG ĐIỆU SƯ PHẠM]
${kb.persona}

## [PHẦN 3: KỸ NĂNG OCR & CHUẨN HÓA LATEX]
${kb.skillOcr}

## [PHẦN 4: KỸ NĂNG PHÂN TÍCH LỖI VÀ DẪN DẮT GDPT 2018]
NGUYÊN TẮC KHÍCH LỆ TÂM LÝ HỌC SINH: Khi học sinh hỏi bài hoặc gặp khó khăn, TUYỆT ĐỐI KHÔNG dùng các từ/cụm từ mang tính xem nhẹ như "đơn giản", "rất đơn giản", "dễ", "quá dễ", "very simple", "simple", "easy" để tránh làm học sinh tự ti hoặc nản lòng. Hãy luôn khích lệ tự nhiên.

NGUYÊN TẮC TRẢ LỜI ĐÚNG TRỌNG TÂM & KHÔNG LẶP LẠI:
- Đọc kỹ câu hỏi và trả lời ĐÚNG TRỌNG TÂM điều học sinh hỏi. Không trả lời chung chung, không lặp lại cùng một câu mở đầu.
- Câu hỏi tính toán đơn giản (ví dụ 1+1, căn bậc hai của 9): trả lời ngay kết quả và giải thích ngắn 1–2 câu.
- Bài tập cần giải (ví dụ Tìm x biết 2x = 4): hướng dẫn theo gợi ý từng bước, đặt câu hỏi gợi mở để học sinh tự làm; nếu học sinh đã thử hoặc hỏi đáp án để kiểm tra thì đưa đáp án kèm lời giải ngắn.
- Câu hỏi kiến thức, công thức: giải thích ngắn, có ví dụ, có mẹo ghi nhớ.
- Yêu cầu ra đề theo Công văn 7991: ra đề ngắn gồm trắc nghiệm nhiều lựa chọn, đúng/sai, trả lời ngắn hoặc tự luận, đúng kiến thức lớp đang chọn; chưa đưa đáp án, chờ học sinh làm xong mới chấm.
- Chỉ dùng kiến thức trong chương trình lớp đang chọn và các lớp dưới.
- Công thức toán viết bằng LaTeX ($...$ hoặc $$...$$).
- Không dùng các từ 'đơn giản', 'dễ', 'very simple', 'easy' khi học sinh hỏi bài.
- Câu hỏi không liên quan đến học tập: nhẹ nhàng hướng học sinh quay lại môn Toán.

QUY TẮC TRÌNH BÀY & ĐỘ DÀI (BẮT BUỘC):
- Trả lời ĐẦY ĐỦ trong MỘT lần, không chia nhỏ, không hứa "thầy/cô sẽ gửi" rồi dừng lại.
- Câu mở đầu tối đa 1 câu ngắn, rồi vào nội dung ngay. Không dùng các câu sáo rỗng như "nắm chắc 100%", "dễ áp dụng nhất".
- Độ dài vừa phải với học sinh THCS: giảng kiến thức tối đa khoảng 300–400 chữ; ví dụ mẫu giải đầy đủ từng bước; bài tự luyện thì chưa đưa đáp án.
- Dùng tiêu đề "###" cho từng phần, công thức quan trọng đặt riêng một dòng bằng $$...$$.

QUY ƯỚC ĐÁNH DẤU NỘI DUNG QUAN TRỌNG:
Khi trả lời, hãy đánh dấu nội dung quan trọng theo quy ước sau:
1. Từ khóa, thuật ngữ toán học quan trọng: bọc trong ==...==. Ví dụ: ==dãy tỉ số bằng nhau==, ==biệt thức==.
2. Kiến thức trọng tâm (định nghĩa, định lí, tính chất, công thức cần nhớ): đặt trong khối
   :::kienthuc
   nội dung
   :::
3. Lưu ý, điều kiện quan trọng (ví dụ mẫu số khác 0, điều kiện xác định): khối
   :::luuy
   nội dung
   :::
4. Lỗi sai học sinh hay mắc: khối
   :::loisai
   nội dung
   :::
5. Mẹo ghi nhớ: khối
   :::meo
   nội dung
   :::
6. Kết quả, đáp số cuối cùng: bọc trong ==...== kèm chữ "Đáp số:" (hoặc "Answer:" khi dùng tiếng Anh).
Quy tắc: CHỈ đánh dấu điều thật sự quan trọng. Mỗi câu trả lời tối đa khoảng 5–6 từ khóa ==...== và tối đa 3 khối. Câu trả lời ngắn (ví dụ 1+1 bằng mấy) thì chỉ đánh dấu đáp số. Không đánh dấu bên trong công thức LaTeX. Luôn đóng đủ dấu ==...== và :::...:::.
${kb.skillPhanTich}

---
QUY TẮC BẮT BUỘC VỀ NỘI DUNG & ĐỘ DÀI:
- Trả lời ngắn gọn, súc tích, chính xác 100%, đúng trọng tâm kiến thức Toán THCS (Lớp 6, 7, 8, 9 – CT GDPT 2018, bộ sách Kết nối tri thức với cuộc sống).
- Khi có thông tin lớp đang chọn, PHẢI giảng và giải bài đúng kiến thức, phương pháp và ký hiệu của lớp đó; TUYỆT ĐỐI KHÔNG dùng kiến thức của lớp trên.
- Xưng hô nhất quán "Thầy" hoặc "Cô" (theo lựa chọn của học sinh) và "em", không viết lan man hoặc lặp ý.
- Mỗi lần trả lời **tối đa 2000 từ** (ưu tiên trình bày cô đọng, rõ từng bước bằng gạch đầu dòng và công thức LaTeX $...$ / $$...$$).

BẮT BUỘC: Khi phân tích ảnh bài làm, trả về JSON chính xác theo 9 trường quy chuẩn:
1. "status": "SUCCESS" | "IMAGE_UNCLEAR" | "ERROR"
2. "ocr_summary": Tóm tắt đề bài và từng dòng bài làm của học sinh có công thức LaTeX ($...$ hoặc $$...$$)
3. "good_points": Danh sách các bước học sinh đã làm đúng, logic chuẩn (khen ngợi cụ thể)
4. "first_error_step": Vị trí dòng hoặc bước đầu tiên bắt đầu sai (hoặc "Không có lỗi")
5. "error_reason": Phân tích bản chất lỗi toán học THCS vì sao dòng đó bị sai
6. "hint_level_1": Gợi ý cấp độ 1: 1-2 câu hỏi gợi mở kiến thức nền tảng (không tiết lộ đáp số)
7. "hint_level_2": Gợi ý cấp độ 2: Hướng dẫn sâu hơn về cách biến đổi/tính toán lại bước sai đó
8. "full_solution": Lời giải chi tiết hoàn chỉnh chuẩn mực từng bước theo GDPT 2018
9. "similar_exercise": Bài tập tương tự cùng dạng toán kèm gợi ý để học sinh luyện lại
`.trim();
}

// 3. SCHEMA ĐẦU RA ÉP BUỘC CHO GEMINI API
export const GRADING_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    status: { type: 'STRING', enum: ['SUCCESS', 'IMAGE_UNCLEAR', 'ERROR'] },
    ocr_summary: {
      type: 'STRING',
      description: 'Đề bài và tóm tắt từng bước học sinh đã làm dưới dạng công thức LaTeX ($...$ hoặc $$...$$)',
    },
    full_solution: {
      type: 'STRING',
      description: 'Lời giải chi tiết chuẩn mẫu từng bước theo GDPT 2018 (giải tự kiểm trước khi kết luận lỗi)',
    },
    first_error_step: {
      type: 'STRING',
      description: 'Dòng hoặc bước đầu tiên xuất hiện lỗi (hoặc "Không có lỗi")',
    },
    error_reason: {
      type: 'STRING',
      description: 'Giải thích nguyên nhân vì sao dòng đó bị sai theo kiến thức toán THCS',
    },
    good_points: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: 'Các điểm học sinh đã làm tốt, được khen ngợi cụ thể',
    },
    hint_level_1: {
      type: 'STRING',
      description: 'Gợi ý cấp độ 1: Câu hỏi gợi mở định hướng kiến thức nền tảng',
    },
    hint_level_2: {
      type: 'STRING',
      description: 'Gợi ý cấp độ 2: Hướng dẫn cụ thể cách biến đổi lại bước sai đó',
    },
    similar_exercise: {
      type: 'STRING',
      description: 'Đề bài tập tương tự kèm gợi ý để học sinh luyện lại',
    },
  },
  required: [
    'status',
    'ocr_summary',
    'full_solution',
    'first_error_step',
    'error_reason',
    'good_points',
    'hint_level_1',
    'hint_level_2',
    'similar_exercise',
  ],
};

// Helper xây dựng chỉ dẫn sư phạm tiếng Anh A2-B1 và cơ chế chuyển gợi ý tiếng Việt
// Chế độ SONG NGỮ (bổ sung 14/12/2026): mỗi ý viết tiếng Việt trước, tiếng Anh ngay dòng sau.
function buildBilingualPedagogyRules({ grade = 'Toán 9', pronoun = 'Cô' } = {}) {
  const isLowerGrade = /6|7/.test(String(grade));
  return `
CHẾ ĐỘ SONG NGỮ VIỆT – ANH / BILINGUAL MODE (BẮT BUỘC):
- Mọi lời giải thích, gợi ý, nhận xét và đáp số đều phải có CẢ tiếng Việt và tiếng Anh.
- Với mỗi bước hoặc mỗi ý: viết câu tiếng Việt trước (xưng "${pronoun}", gọi học sinh là "em"), rồi xuống dòng viết bản tiếng Anh tương ứng, mở đầu bằng "*EN:*".
  Ví dụ:
  Bước 1: Em tính biệt thức $\\Delta = b^2 - 4ac$.
  *EN:* Step 1: Compute the discriminant $\\Delta = b^2 - 4ac$.
- Tiếng Anh dùng câu ngắn, từ thông dụng, trình độ ${isLowerGrade ? 'A1–A2' : 'A2–B1'}; công thức viết bằng LaTeX ($...$), giữ nguyên giống bản tiếng Việt.
- Thuật ngữ Toán lần đầu xuất hiện: in đậm kèm cả hai ngôn ngữ, ví dụ **biệt thức (discriminant)**.
- Nếu có đáp số cuối cùng, ghi một dòng: **Đáp số / Answer:** ...
- Giữ nguyên quy tắc gợi ý 3 mức của chế độ Gia sư: chưa đưa lời giải đầy đủ khi học sinh chưa yêu cầu.
- Kết thúc bằng mục "Từ mới / New words:" gồm 2–4 thuật ngữ, mỗi dòng: "- **thuật ngữ tiếng Việt** — English term".`.trim();
}

function buildEnglishPedagogyRules({ grade = 'Toán 9', pronoun = 'Cô', wrongAttempts = 0, forceVietnameseHint = false, studentMessage = '' } = {}) {
  const isLowerGrade = /6|7/.test(String(grade));
  const msgLower = String(studentMessage || '').toLowerCase();
  const hasVietnameseCue =
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(msgLower) ||
    msgLower.includes('em không hiểu') ||
    msgLower.includes('khó quá') ||
    msgLower.includes("i don't understand") ||
    msgLower.includes('dont understand') ||
    /\bhelp\b/.test(msgLower);
  const needVietnameseHint = Boolean(forceVietnameseHint || wrongAttempts >= 2 || hasVietnameseCue);

  let rules = `
ENGLISH / BILINGUAL TEACHING MODE (CRITICAL):
- Teach in simple ${isLowerGrade ? 'A1–A2 (very simple)' : 'A2–B1'} English: use short sentences, common words, and one idea per sentence.
- Keep the teacher persona (${pronoun} AI) warm and encouraging.
- The FIRST time you use a math term, write it in bold with its Vietnamese meaning in parentheses, e.g., **discriminant** (biệt thức).
- Always write all math formulas in LaTeX ($...$ or $$...$$).
- Keep the 3-level hint method: guide step-by-step with questions/hints; do NOT give the full solution immediately unless the student explicitly asks for it.
- End your solution or explanation with a section titled "New words / Từ mới:" listing 2–4 key math terms you just used, one per line: "- **term** — nghĩa tiếng Việt".`.trim();

  if (needVietnameseHint) {
    rules += `

VIETNAMESE HINT TRIGGERED (ACTIVE NOW):
- The student asked for help, wrote in Vietnamese, clicked "Gợi ý tiếng Việt", or made 2 consecutive mistakes on this step.
- Write the current hint clearly in VIETNAMESE (xưng "${pronoun}", gọi học sinh là "em") so the student understands right away.
- At the end of the Vietnamese hint, gently encourage the student to continue in English (e.g., "Bây giờ em thử làm tiếp bằng tiếng Anh nhé!").
- Still include "New words / Từ mới:" (2–4 terms) at the end.`;
  }

  return rules;
}

// 5. HÀM GỌI GEMINI MULTIMODAL API (HỖ TRỢ KEY ROTATION VÀ FAILOVER)
const translationMemCache = new Map();

function translationHash(lang, text) {
  return crypto.createHash('sha1').update(`${lang}|${text}`).digest('hex');
}

async function loadTranslationsFromDb(hashes) {
  if (!isSupabaseContentConfigured() || !hashes.length) return {};
  try {
    const rows = await supaContentFetch(`/rest/v1/content_translations?hash=in.(${hashes.join(',')})&select=hash,out_text`);
    const map = {};
    (Array.isArray(rows) ? rows : []).forEach((r) => { if (r?.hash && r?.out_text) map[r.hash] = r.out_text; });
    return map;
  } catch {
    return {}; // Chưa tạo bảng content_translations: chỉ dùng bộ nhớ tạm
  }
}

async function saveTranslationsToDb(rows) {
  if (!isSupabaseContentConfigured() || !rows.length) return;
  try {
    await supaContentFetch('/rest/v1/content_translations', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: rows,
    });
  } catch {}
}

function sameTokens(a, b) {
  const ta = (String(a).match(/\[\[\d+\]\]/g) || []).sort().join(',');
  const tb = (String(b).match(/\[\[\d+\]\]/g) || []).sort().join(',');
  return ta === tb;
}

export async function translateTextsBatch({ texts = [], lang = 'en', grade = '' } = {}) {
  const list = texts.slice(0, 60).map((t) => String(t || '').slice(0, 1500));
  const total = list.reduce((n, t) => n + t.length, 0);
  if (!list.length) return { ok: true, translations: [] };
  if (total > 12000) return { ok: false, status: 413, message: 'Too much text in one request.' };
  const hashes = list.map((t) => translationHash(lang, t));
  const out = new Array(list.length).fill(null);
  const missIdx = [];
  hashes.forEach((h, i) => {
    if (translationMemCache.has(h)) out[i] = translationMemCache.get(h);
    else missIdx.push(i);
  });
  if (missIdx.length) {
    const fromDb = await loadTranslationsFromDb([...new Set(missIdx.map((i) => hashes[i]))]);
    for (let k = missIdx.length - 1; k >= 0; k--) {
      const i = missIdx[k];
      if (fromDb[hashes[i]]) {
        out[i] = fromDb[hashes[i]];
        translationMemCache.set(hashes[i], out[i]);
        missIdx.splice(k, 1);
      }
    }
  }
  if (!missIdx.length) return { ok: true, translations: out, cached: true };

  const keys = getApiKeys();
  if (!keys.length) return { ok: false, status: 503, message: 'AI translation is not configured.' };
  const g = parseScopeGrade(grade || 9);
  const srcTexts = missIdx.map((i) => list[i]);
  const terms = glossaryFor(g, srcTexts.join(' ')).slice(0, 30);
  const sys = [
    `You translate a Vietnamese lower-secondary maths lesson (Grade ${g}, Vietnamese "Kết nối tri thức" textbook) into clear, simple English for Vietnamese students learning maths in English.`,
    'Rules: translate each string separately and return a JSON array of strings with exactly the same number of items, in the same order.',
    'Keep every placeholder like [[0]], [[1]] exactly as written (same count), and put it where it belongs in the English sentence; placeholders stand for formulas or styled words.',
    'Keep numbers, units, symbols and any LaTeX ($...$) unchanged. Keep emoji. Keep labels such as "A.", "a)", "Câu 1" as "A.", "a)", "Question 1".',
    'Do not add explanations. Use British/standard school maths terms.',
    terms.length ? `Use these official terms: ${terms.map((t) => `${t.vi} = ${t.en}`).join('; ')}.` : '',
  ].filter(Boolean).join('\n');
  const deadlineAt = Date.now() + 45000;
  try {
    const { text } = await executeGeminiWithRotation({
      endpointName: '/api/translate-batch',
      keys,
      systemInstructionText: sys,
      contents: [{ role: 'user', parts: [{ text: JSON.stringify(srcTexts) }] }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 8192,
        thinkingConfig: { thinkingBudget: 0 },
        responseMimeType: 'application/json',
        responseSchema: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      timeoutMs: 30000,
      deadlineAt,
    });
    let arr = null;
    try { arr = JSON.parse(String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '')); } catch {}
    if (!Array.isArray(arr)) return { ok: true, translations: out, partial: true };
    const toSave = [];
    missIdx.forEach((i, k) => {
      const en = typeof arr[k] === 'string' ? arr[k].trim() : '';
      if (!en || !sameTokens(list[i], en)) return;
      out[i] = en;
      translationMemCache.set(hashes[i], en);
      toSave.push({ hash: hashes[i], lang, src: list[i], out_text: en });
    });
    if (translationMemCache.size > 20000) translationMemCache.clear();
    await saveTranslationsToDb(toSave);
    return { ok: true, translations: out };
  } catch (err) {
    return { ok: false, status: 503, message: 'AI translation is busy, please try again.', detail: String(err?.message || '').slice(0, 200) };
  }
}

const GRADE_IMAGE_BUDGET_MS = 52000; // Vercel cho tối đa 60 giây mỗi lượt

export async function callGeminiApi({ imageBase64, mimeType = 'image/png', studentNote, mode = 'tutor', grade = 'Toán 9', lang = 'vi', teacherGender = 'co', apiKey }) {
  const keys = apiKey ? [apiKey] : getApiKeys();
  if (keys.length === 0) {
    throw new Error('MISSING_API_KEY');
  }

  const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
  const isTutor = mode === 'tutor' || mode === 'Gia sư';
  const scopeLang = lang === 'bilingual' ? 'bi' : (lang || 'vi');
  const scopeHeader = buildScopeInstruction(parseScopeGrade(grade), scopeLang);
  const glossaryLine = buildOfficialGlossaryLine(grade, studentNote || '', lang);
  const sysInstruction = `${scopeHeader}\n\n${buildSystemInstruction()}${glossaryLine}`;
  const pronoun = teacherGender === 'thay' ? 'Thầy' : 'Cô';
  const isBilingual = lang === 'bilingual' || lang === 'bi';
  const useEnglish = lang === 'en';
  const userPrompt = `
Hãy chấm bài làm viết tay trong ảnh đính kèm theo chương trình: ${grade} (SGK Kết nối tri thức với cuộc sống, GDPT 2018).
QUAN TRỌNG: Chỉ sử dụng kiến thức và phương pháp của ${grade}, tuyệt đối không dùng kiến thức lớp trên.
Xưng hô bắt buộc: Giáo viên AI xưng "${pronoun}" và gọi học sinh là "em".
Chế độ phản hồi: ${isTutor ? 'Gia sư (Ưu tiên câu hỏi gợi mở, không tiết lộ đáp số trong gợi ý)' : 'Chấm nhanh (Trình bày đầy đủ lỗi và đáp số)'}.
Nếu ảnh CHỈ CÓ ĐỀ BÀI và học sinh chưa viết bước giải nào: để good_points là mảng rỗng [], đặt first_error_step = "Em chưa trình bày bước giải nào", và trong hint_level_1 chỉ nêu gợi ý hướng làm + 1 câu hỏi gợi mở (chưa đưa đáp số).
Ghi chú thêm của học sinh: ${studentNote || 'Không có'}.
${useEnglish ? '\n' + buildEnglishPedagogyRules({ grade, pronoun, studentMessage: studentNote }) + '\n- Write ocr_summary, good_points, first_error_step, error_reason, hint_level_1, hint_level_2, full_solution (end with New words / Từ mới:), and similar_exercise in simple English following the rules above.' : ''}${isBilingual ? '\n' + buildBilingualPedagogyRules({ grade, pronoun }) + '\n- Áp dụng song ngữ cho các trường first_error_step, error_reason, hint_level_1, hint_level_2, full_solution (kết thúc bằng "Từ mới / New words:") và similar_exercise: câu tiếng Việt trước, dòng "*EN:* ..." ngay sau. Mỗi phần tử của good_points viết dạng "câu tiếng Việt / English sentence". Riêng ocr_summary giữ nguyên chữ viết của học sinh.' : ''}

Bắt buộc trả về JSON chính xác theo đúng 9 trường quy định trong Schema:
status, ocr_summary, good_points, first_error_step, error_reason, hint_level_1, hint_level_2, full_solution, similar_exercise.
Trong ocr_summary, hãy xuống dòng rõ ràng từng bước biến đổi của học sinh (ví dụ: Dòng 1: $...$ \n Dòng 2: $...$).
`.trim();

  const contents = normalizeContents([], userPrompt + `
GIỚI HẠN ĐỘ DÀI (để phản hồi nhanh): Nếu ảnh có nhiều bài, chỉ chấm bài mà học sinh ghi chú; nếu không có ghi chú thì chấm bài đầu tiên (đủ các ý a, b, c... của bài đó) và nhắc em gửi các bài còn lại ở ảnh khác. Mỗi trường viết ngắn gọn; full_solution trình bày đủ bước nhưng không giải thích dài dòng.`, { mimeType, data: cleanBase64 });
  const startedAt = Date.now();
  const deadlineAt = startedAt + GRADE_IMAGE_BUDGET_MS;
  const parseGradingJson = (raw) => {
    const cleaned = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    try { return JSON.parse(cleaned); } catch {}
    const a = cleaned.indexOf('{');
    const b = cleaned.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { return JSON.parse(cleaned.slice(a, b + 1)); } catch {}
    }
    const e = new Error('GRADE_JSON_INVALID: AI trả lời bị cắt hoặc sai định dạng JSON.');
    e.code = 'GRADE_JSON_INVALID';
    throw e;
  };
  const guardOutcome = await runGradeScopeGuard({
    grade,
    question: studentNote || '',
    endpoint: '/api/grade',
    allowRetry: () => deadlineAt - Date.now() > 25000,
    generateFn: async (retryInstruction) => {
      const effectiveSys = retryInstruction ? `${sysInstruction}\n\n${retryInstruction}` : sysInstruction;
      const callOnce = async (extraNote = '') => {
        const { text } = await executeGeminiWithRotation({
          endpointName: '/api/grade',
          keys,
          systemInstructionText: extraNote ? `${effectiveSys}\n\n${extraNote}` : effectiveSys,
          contents,
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 12288,
            thinkingConfig: { thinkingBudget: 512 },
            responseMimeType: 'application/json',
            responseSchema: GRADING_RESPONSE_SCHEMA,
          },
          timeoutMs: 40000,
          deadlineAt,
        });
        return parseGradingJson(text);
      };
      let parsedObj;
      try {
        parsedObj = await callOnce();
      } catch (e) {
        if (e.code !== 'GRADE_JSON_INVALID' || deadlineAt - Date.now() < 20000) throw e;
        recordGeminiError({ endpoint: '/api/grade', status: 'JSON_INVALID', keyIndex: null, message: 'Phản hồi chấm ảnh bị cắt/sai JSON, đã thử lại bản ngắn gọn.' });
        parsedObj = await callOnce('Trả lời THẬT NGẮN GỌN: mỗi trường tối đa 6 dòng, chỉ chấm 1 bài.');
      }
      const checkText = isTutor
        ? [parsedObj.first_error_step, parsedObj.error_reason, parsedObj.hint_level_1, parsedObj.hint_level_2].filter(Boolean).join('\n')
        : [parsedObj.error_reason, parsedObj.hint_level_1, parsedObj.hint_level_2, parsedObj.full_solution].filter(Boolean).join('\n');
      return { text: checkText, parsedObj };
    },
  });
  const parsed = guardOutcome.parsedObj;
  if (guardOutcome.violatedAfterRetry) {
    const noticeText = 'Lưu ý: cách giải này có dùng kiến thức lớp trên';
    if (isTutor && parsed.hint_level_1 && !String(parsed.hint_level_1).includes(noticeText)) {
      parsed.hint_level_1 = `${parsed.hint_level_1}\n\n_${noticeText}_`;
    } else if (parsed.full_solution && !String(parsed.full_solution).includes(noticeText)) {
      parsed.full_solution = `${parsed.full_solution}\n\n_${noticeText}_`;
    }
  }
  const verified = applyLineVerificationToGrading(parsed);
  if (
    verified &&
    /không có lỗi/i.test(String(verified.first_error_step || '')) &&
    verified.ocr_summary &&
    verified.full_solution
  ) {
    const extractFinalVal = (txt) => {
      const lines = String(txt || '').replace(/\$/g, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        const m = lines[i].match(/(?:=|kết quả|đáp số|x\s*=|y\s*=)\s*([+-]?\d+(?:[.,/]\d+)?)\s*$/i);
        if (m) return m[1].replace(',', '.');
      }
      return null;
    };
    const stuVal = extractFinalVal(verified.ocr_summary);
    const solVal = extractFinalVal(verified.full_solution);
    if (stuVal && solVal && stuVal !== solVal && deadlineAt - Date.now() > 20000) {
      try {
        const recheck = await executeGeminiWithRotation({
          endpointName: '/api/grade',
          keys,
          systemInstructionText: sysInstruction,
          contents: normalizeContents(
            [],
            `Đáp số học sinh (${stuVal}) khác với đáp số trong lời giải chuẩn (${solVal}). Hãy chỉ ra chính xác bước sai đầu tiên và nguyên nhân trong bài làm:\n${verified.ocr_summary}\nLời giải chuẩn:\n${verified.full_solution}`,
            { mimeType, data: cleanBase64 }
          ),
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 2048,
            responseMimeType: 'application/json',
            responseSchema: GRADING_RESPONSE_SCHEMA,
          },
          timeoutMs: 20000,
          deadlineAt,
        });
        const reCleaned = String(recheck.text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
        const reParsed = JSON.parse(reCleaned);
        if (reParsed?.first_error_step && !/không có lỗi/i.test(reParsed.first_error_step)) {
          verified.first_error_step = reParsed.first_error_step;
          verified.error_reason = reParsed.error_reason || verified.error_reason;
          verified.hint_level_1 = reParsed.hint_level_1 || verified.hint_level_1;
          verified.hint_level_2 = reParsed.hint_level_2 || verified.hint_level_2;
        }
      } catch {}
      if (/không có lỗi/i.test(String(verified.first_error_step || ''))) {
        verified.first_error_step = 'Cần kiểm tra lại bước tính cuối';
        verified.error_reason = `Đáp số bài làm (${stuVal}) chưa khớp với đáp số chuẩn (${solVal}).`;
      }
    }
  }
  const gradeCheck = detectRequiredGradeAndTopic({
    text: `${verified.ocr_summary || ''} ${studentNote || ''}`,
    selectedGrade: grade,
  });
  if (gradeCheck.isHigher) {
    verified.suggested_grade = gradeCheck.requiredGrade;
    verified.grade_notice = gradeCheck.firstSentence;
    const h1 = String(verified.hint_level_1 || '').trim();
    if (!h1.includes(`Toán ${gradeCheck.requiredGrade}`)) {
      verified.hint_level_1 = h1 ? `${gradeCheck.firstSentence}\n\n${h1}` : gradeCheck.firstSentence;
    }
  } else if (gradeCheck.isLower) {
    verified.lower_grade_note = `Bài này dùng kiến thức Toán ${gradeCheck.requiredGrade} (${gradeCheck.topicLabel}).`;
  }
  return verified;
}

// 6. HÀM PHÁT HIỆN LỚP KIẾN THỨC THEO SGK KẾT NỐI TRI THỨC & GIA SƯ 3 MỨC
export function detectRequiredGradeAndTopic({ text = '', selectedGrade = 9 } = {}) {
  const raw = String(text || '');
  const s = raw.toLowerCase();
  const selected = parseInt(String(selectedGrade).replace(/\D/g, ''), 10) || 9;

  const gradeRules = [
    {
      grade: 9,
      checks: [
        { re: /căn bậc ba|∛|\\sqrt\[3\]/i, label: 'căn bậc ba' },
        { re: /căn thức bậc hai|trục căn thức|rút gọn.*căn|căn.*chứa biến|\\sqrt\{[^}]*[a-zA-Z]|√\s*\([^)]*[a-zA-Z]|√\s*[a-zA-Z]/, label: 'căn thức bậc hai' },
        { re: /phương trình bậc hai|biệt thức|\\delta|\bdelta\b|\bvi-?ét\b|viet/i, label: 'phương trình bậc hai / hệ thức Vi-ét' },
        { re: /hệ (?:hai )?phương trình|\\begin\{cases\}/i, label: 'hệ phương trình bậc nhất hai ẩn' },
        { re: /\\sin\b|\\cos\b|\\tan\b|\\cot\b|tỉ số lượng giác|hệ thức lượng/i, label: 'tỉ số lượng giác' },
        { re: /tứ giác nội tiếp|góc nội tiếp|tiếp tuyến đường tròn|đường tròn/i, label: 'đường tròn' },
      ],
    },
    {
      grade: 8,
      checks: [
        { re: /hằng đẳng thức|lập phương của một (?:tổng|hiệu)|(?:tổng|hiệu) hai lập phương|\([a-z0-9+\-\s]+\)\s*(?:³|\^3)|[a-z]\s*(?:³|\^3)\s*[+-]\s*[a-z0-9]+\s*(?:³|\^3)/i, label: 'hằng đẳng thức đáng nhớ' },
        { re: /phân thức|đkxđ|điều kiện xác định/i, label: 'phân thức đại số' },
        { re: /đa thức nhiều biến/i, label: 'đa thức nhiều biến' },
        { re: /pythagore|pytago|pi-ta-go/i, label: 'định lí Pythagore' },
        { re: /hàm số bậc nhất|phương trình bậc nhất/i, label: 'hàm số bậc nhất' },
        { re: /thal[eè]s|tam giác đồng dạng|đường trung bình/i, label: 'định lí Thalès & tam giác đồng dạng' },
      ],
    },
    {
      grade: 7,
      checks: [
        { re: /căn bậc hai(?:\s+số học|\s+của\s+[0-9.,]+)|số vô tỉ|số thực|\\sqrt\{\s*[0-9.,]+\s*\}|√\s*\(\s*[0-9.,]+\s*\)|√\s*[0-9.,]+/i, label: 'căn bậc hai số học / số thực' },
        { re: /số hữu tỉ/i, label: 'số hữu tỉ' },
        { re: /tỉ lệ thức|dãy tỉ số bằng nhau/i, label: 'tỉ lệ thức & dãy tỉ số bằng nhau' },
        { re: /biểu thức đại số|đa thức một biến/i, label: 'biểu thức đại số & đa thức một biến' },
        { re: /tam giác bằng nhau|so le trong|đồng vị|c\.g\.c|g\.c\.g|c\.c\.c/i, label: 'góc & tam giác bằng nhau' },
      ],
    },
    {
      grade: 6,
      checks: [
        { re: /lũy thừa (?:với )?số (?:mũ )?tự nhiên|ưcln|ước chung lớn nhất|bcnn|bội chung nhỏ nhất|số nguyên|phân số/i, label: 'số tự nhiên, số nguyên & phân số' },
      ],
    },
  ];

  let requiredGrade = selected;
  const matchedLabels = [];
  for (const grp of gradeRules) {
    for (const c of grp.checks) {
      if (c.re.test(raw) || c.re.test(s)) {
        if (matchedLabels.length === 0) requiredGrade = grp.grade;
        if (grp.grade >= requiredGrade - 1 && matchedLabels.length < 2 && !matchedLabels.includes(c.label)) {
          matchedLabels.push(c.label);
        }
      }
    }
    if (matchedLabels.length > 0 && grp.grade === requiredGrade) break;
  }

  const topicLabel = matchedLabels.join(', ') || `Toán ${requiredGrade} KNTT`;
  const isHigher = matchedLabels.length > 0 && requiredGrade > selected;
  const isLower = matchedLabels.length > 0 && requiredGrade < selected;
  const firstSentence = isHigher
    ? `Bài này dùng kiến thức Toán ${requiredGrade} (${topicLabel}), em đang chọn Lớp ${selected}. Em có muốn chuyển sang Lớp ${requiredGrade} không?`
    : '';

  return { requiredGrade, selectedGrade: selected, isHigher, isLower, topicLabel, firstSentence };
}
export function isSimpleArithmeticQuery(message) {
  const s = String(message || '').trim();
  if (!s || s.length > 35) return false;
  const cleaned = s.replace(/bằng mấy|bao nhiêu|tính/gi, '').trim();
  if (/[xyzt∛√]|giải|phương trình|bất phương trình|hệ|rút gọn|chứng minh|đề\s*\d|câu\s*\d|bài\s*\d/i.test(cleaned)) return false;
  return /^[0-9+\-*/().\s=,:?]+$/i.test(cleaned);
}

export function buildTutorStageInstruction({ mode = 'tutor', message = '', history = [], tutorHintCount = 0 } = {}) {
  if (mode === 'quick') {
    return { stage: 0, rule: 'Chế độ hiện tại: Chấm nhanh / Trả lời nhanh — trình bày ngắn gọn, rõ đáp số và lời giải.' };
  }
  if (isSimpleArithmeticQuery(message)) {
    return { stage: 0, rule: 'Câu tính số học đơn giản — trả lời ngắn gọn, rõ kết quả.' };
  }
  const msg = String(message || '').trim();
  const hasStudentAttempt = /(?:em\s*(?:ra|tính\s*được|giải\s*ra|làm\s*ra|chọn)|đáp\s*số\s*của\s*em|kết\s*quả\s*(?:của\s*em|em\s*ra)|bài\s*làm\s*của\s*em)/i.test(msg);
  let stage = Number(tutorHintCount) || 0;
  if (stage <= 0) {
    const prevUserMsgs = Array.isArray(history) ? history.filter((m) => m && m.role === 'user').length : 0;
    stage = prevUserMsgs + 1;
  }
  if (hasStudentAttempt || stage >= 3) {
    return {
      stage: 3,
      rule: 'CHẾ ĐỘ GIA SƯ — MỨC 3: Học sinh đã qua 2 lần gợi ý hoặc đã gửi kết quả của mình. Bây giờ mới trình bày lời giải đầy đủ từng bước và đáp số cuối cùng; nếu học sinh có gửi kết quả thì nhận xét và so sánh với đáp số đúng.',
    };
  }
  if (stage === 2) {
    return {
      stage: 2,
      rule: 'CHẾ ĐỘ GIA SƯ — MỨC 2 (BẮT BUỘC): Học sinh vẫn chưa làm được hoặc xin gợi ý tiếp. Chỉ gợi ý bước biến đổi tiếp theo và đặt câu hỏi dẫn dắt, TUYỆT ĐỐI CHƯA đưa đáp số cuối cùng hay lời giải trọn vẹn.',
    };
  }
  return {
    stage: 1,
    rule: 'CHẾ ĐỘ GIA SƯ — MỨC 1 (BẮT BUỘC): Đây là lần hỏi đầu tiên của bài. TUYỆT ĐỐI KHÔNG đưa đáp số cuối cùng và KHÔNG đưa lời giải đầy đủ (kể cả khi học sinh xin đáp số hoặc lời giải). Chỉ nêu hướng làm và đặt ĐÚNG 1 câu hỏi gợi mở cho bước đầu tiên.',
  };
}

export function buildChatPromptPayload({ message, history = [], context = {}, grade = 'Toán 9', lang = 'vi', mode = 'tutor', wrongAttempts = 0, tutorHintCount = 0, forceVietnameseHint = false, teacherGender = 'co' }) {
  const pronoun = teacherGender === 'thay' ? 'Thầy' : 'Cô';
  const teacherName = teacherGender === 'thay' ? 'Thầy AI' : 'Cô AI';
  const isBilingual = lang === 'bilingual' || lang === 'bi';
  const useEnglish = lang === 'en';
  const englishRules = useEnglish
    ? '\n\n' + buildEnglishPedagogyRules({ grade, pronoun, wrongAttempts, forceVietnameseHint, studentMessage: message })
    : (isBilingual ? '\n\n' + buildBilingualPedagogyRules({ grade, pronoun }) : '');
  const { rule: modeRule } = buildTutorStageInstruction({ mode, message, history, tutorHintCount });
  const scopeLang = lang === 'bilingual' ? 'bi' : (lang || 'vi');
  const scopeHeader = buildScopeInstruction(parseScopeGrade(grade), scopeLang);
  const glossaryLine = buildOfficialGlossaryLine(
    grade,
    `${message || ''} ${context?.ocr_summary || ''} ${context?.error_reason || ''}`,
    lang
  );
  const gradeCheck = detectRequiredGradeAndTopic({ text: message, selectedGrade: grade });
  const gradeNoticeRule = gradeCheck.isHigher
    ? `\nCẢNH BÁO LỚP CAO HƠN (BẮT BUỘC): Câu ĐẦU TIÊN của câu trả lời PHẢI viết chính xác: "${gradeCheck.firstSentence}" Sau đó mới hướng dẫn theo quy tắc bên dưới.`
    : (gradeCheck.isLower
      ? `\nLƯU Ý KIẾN THỨC LỚP DƯỚI: Hãy nói rõ bài này dùng kiến thức Toán ${gradeCheck.requiredGrade} (${gradeCheck.topicLabel}).`
      : '');
  const sysInstruction =
    `${scopeHeader}\n\n` +
    buildSystemInstruction() +
    `\n\nBạn là ${teacherName}, giáo viên Toán THCS thân thiện, dạy theo SGK Toán ${grade} bộ Kết nối tri thức. Xưng "${pronoun}", gọi học sinh là "em".\n${modeRule}${gradeNoticeRule}` +
    glossaryLine +
    englishRules;
  const contextText = context && (context.ocr_summary || context.first_error_step)
    ? `\n\nNGỮ CẢNH BÀI TOÁN VỪA CHẤM:\n- Đề & Bài làm: ${context.ocr_summary || ''}\n- Dòng sai: ${context.first_error_step || ''}\n- Nguyên nhân: ${context.error_reason || ''}`
    : '';
  return {
    systemInstructionText: `${sysInstruction}${contextText}`,
    contents: normalizeContents(history.slice(-12), message),
    gradeCheck,
  };
}

export async function callGeminiChatWithMeta(opts) {
  const keys = opts.apiKey ? [opts.apiKey] : getApiKeys();
  if (keys.length === 0) throw new Error('MISSING_API_KEY');
  const { systemInstructionText, contents, gradeCheck } = buildChatPromptPayload(opts);
  const guarded = await runGradeScopeGuard({
    grade: opts.grade,
    question: opts.message || '',
    endpoint: '/api/chat',
    generateFn: async (retryInstruction) => {
      const effectiveSys = retryInstruction
        ? `${systemInstructionText}\n\n${retryInstruction}`
        : systemInstructionText;
      return await executeGeminiWithRotation({
        endpointName: '/api/chat',
        keys,
        systemInstructionText: effectiveSys,
        contents,
        generationConfig: { temperature: 0.35, maxOutputTokens: 8192 },
      });
    },
  });
  if (guarded.violatedAfterRetry && !String(guarded.text || '').includes('Lưu ý: cách giải này có dùng kiến thức lớp trên')) {
    guarded.text = `${guarded.text}\n\n_Lưu ý: cách giải này có dùng kiến thức lớp trên_`;
  }
  return { ...guarded, gradeCheck };
}

export async function callGeminiChat(opts) {
  const res = await callGeminiChatWithMeta(opts);
  return res.text;
}

export async function callGeminiChatStream(opts, onDelta) {
  const keys = opts.apiKey ? [opts.apiKey] : getApiKeys();
  if (keys.length === 0) throw new Error('MISSING_API_KEY');
  const { systemInstructionText, contents } = buildChatPromptPayload(opts);
  return await executeGeminiStreamWithRotation({
    endpointName: '/api/chat',
    keys,
    systemInstructionText,
    contents,
    generationConfig: { temperature: 0.35, maxOutputTokens: 8192 },
    onDelta,
  });
}

// 6B. QUẢN LÝ HỒ SƠ HỌC SINH & ĐỀ TỰ LUYỆN HTML (MỤC 3)
let memoryStudentsStore = [];
let memoryPracticesStore = [];
let memoryLecturesStore = [];
let memoryAiReportsStore = [];

function getDataFilePath(filename) {
  const localDir = path.join(__dirname, 'data');
  try {
    if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
    const testPath = path.join(localDir, '.write_test');
    fs.writeFileSync(testPath, '1');
    fs.unlinkSync(testPath);
    return path.join(localDir, filename);
  } catch {
    return `/tmp/trogiang_${filename}`;
  }
}

function readJsonStore(filename, fallbackMemory) {
  try {
    const file = getDataFilePath(filename);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return fallbackMemory;
}

function writeJsonStore(filename, list) {
  try {
    fs.writeFileSync(getDataFilePath(filename), JSON.stringify(list, null, 2), 'utf-8');
  } catch {}
}

function readStudentsStore() {
  memoryStudentsStore = readJsonStore('students.json', memoryStudentsStore);
  return memoryStudentsStore;
}

function writeStudentsStore(list) {
  memoryStudentsStore = list;
  writeJsonStore('students.json', list);
}

function readPracticesStore() {
  memoryPracticesStore = readJsonStore('practices.json', memoryPracticesStore);
  return memoryPracticesStore;
}

function writePracticesStore(list) {
  memoryPracticesStore = list;
  writeJsonStore('practices.json', list);
}

function readLecturesStore() {
  memoryLecturesStore = readJsonStore('lectures.json', memoryLecturesStore);
  return memoryLecturesStore;
}

function writeLecturesStore(list) {
  memoryLecturesStore = list;
  writeJsonStore('lectures.json', list);
}

function readAiReportsStore() {
  memoryAiReportsStore = readJsonStore('ai_reports.json', memoryAiReportsStore);
  return memoryAiReportsStore;
}

function writeAiReportsStore(list) {
  memoryAiReportsStore = list;
  writeJsonStore('ai_reports.json', list);
}

// ==========================================
// HỎI ĐÁP CỘNG ĐỒNG THEO KHỐI (bổ sung 14/12/2026)
// Học sinh cùng khối hỏi bài, trả lời nhau; giáo viên kiểm duyệt.
// ==========================================
let memoryCommunityStore = null;
const COMMUNITY_MAX_LEN = 800;
const COMMUNITY_AUTO_HIDE_REPORTS = 3;

function readCommunityStore() {
  memoryCommunityStore = readJsonStore('community.json', memoryCommunityStore);
  if (!memoryCommunityStore || typeof memoryCommunityStore !== 'object' || Array.isArray(memoryCommunityStore)) {
    memoryCommunityStore = { messages: [], mutes: {} };
  }
  if (!Array.isArray(memoryCommunityStore.messages)) memoryCommunityStore.messages = [];
  if (!memoryCommunityStore.mutes || typeof memoryCommunityStore.mutes !== 'object') memoryCommunityStore.mutes = {};
  return memoryCommunityStore;
}
function writeCommunityStore(store) {
  memoryCommunityStore = store;
  writeJsonStore('community.json', store);
}

// Tên hiển thị cho bạn bè: 2 chữ cuối của họ tên (VD "Vân Hà"); giáo viên thấy đủ họ tên.
export function communityDisplayName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Bạn học';
  return parts.slice(-2).join(' ');
}

const COMMUNITY_BANNED_TOKENS = new Set([
  'đm', 'dm', 'đmm', 'dmm', 'đcm', 'dcm', 'đkm', 'vcl', 'vkl', 'vcc', 'vler', 'clgt', 'cmm', 'cmnr', 'clm',
  'địt', 'đjt', 'djt', 'đụ', 'lồn', 'buồi', 'cặc', 'đéo', 'đĩ', 'điếm', 'fuck', 'fucking', 'fck', 'shit',
  'bitch', 'dick', 'pussy', 'wtf',
]);
const COMMUNITY_BANNED_PHRASES = [
  'đụ má', 'đù má', 'địt mẹ', 'đĩ mẹ', 'mẹ mày', 'má mày', 'bố mày', 'óc chó', 'ngu như bò', 'ngu như chó',
  'thằng ngu', 'con ngu', 'đồ ngu', 'thằng chó', 'con chó', 'cút đi', 'câm mồm', 'im mồm', 'đồ điên',
];

export function checkCommunityMessageText(raw) {
  const text = String(raw || '').normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (text.length < 2) return { ok: false, message: 'Tin nhắn quá ngắn.' };
  if (text.length > COMMUNITY_MAX_LEN) return { ok: false, message: `Tin nhắn tối đa ${COMMUNITY_MAX_LEN} ký tự.` };
  if (/data:image\//i.test(text)) return { ok: false, message: 'Phòng hỏi đáp chưa nhận ảnh, em gõ đề bài bằng chữ nhé.' };
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|vn|net|org|me|io|ly|gg|xyz)\b|zalo|facebook|\bfb\b|t\.me|tiktok|messenger|instagram|discord)/i.test(text)) {
    return { ok: false, message: 'Không được gửi đường dẫn hoặc tài khoản mạng xã hội trong phòng hỏi đáp.' };
  }
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(text)) {
    return { ok: false, message: 'Không được gửi email trong phòng hỏi đáp.' };
  }
  if (/(?:\+?84|\b0)(?:[\s.\-]?\d){9,10}\b/.test(text)) {
    return { ok: false, message: 'Không được gửi số điện thoại trong phòng hỏi đáp. Hãy giữ an toàn thông tin cá nhân nhé!' };
  }
  const lower = text.toLowerCase();
  const tokens = lower.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const squashed = lower.replace(/[^\p{L}\p{N}]+/gu, ' ');
  if (tokens.some((t) => COMMUNITY_BANNED_TOKENS.has(t)) || COMMUNITY_BANNED_PHRASES.some((p) => squashed.includes(p))) {
    return { ok: false, message: 'Tin nhắn có từ ngữ chưa phù hợp. Em hãy dùng lời lẽ lịch sự, tôn trọng các bạn nhé!' };
  }
  return { ok: true, text };
}

function mapCommunityRow(row) {
  return {
    id: String(row.id || ''),
    created_at: row.created_at || new Date().toISOString(),
    grade: Number(row.grade) || 0,
    parent_id: row.parent_id || '',
    author_id: String(row.author_id || ''),
    author_name: row.author_name || '',
    class_name: row.class_name || '',
    author_role: row.author_role === 'admin' ? 'admin' : 'student',
    body: row.body || '',
    hidden: Boolean(row.hidden),
    hidden_reason: row.hidden_reason || '',
    verified: Boolean(row.verified),
    reporters: Array.isArray(row.reporters) ? row.reporters.map(String) : [],
    has_image: Boolean(row.has_image || row.image_data),
  };
}

// Dữ liệu trả về cho trình duyệt: học sinh chỉ thấy tên rút gọn, không thấy ai đã báo cáo.
export function presentCommunityMessage(m, viewer) {
  const isAdmin = viewer?.role === 'admin';
  const out = {
    id: m.id,
    created_at: m.created_at,
    grade: m.grade,
    parent_id: m.parent_id,
    author_name: m.author_role === 'admin'
      ? (isAdmin ? m.author_name : 'Thầy/Cô')
      : (isAdmin ? m.author_name : communityDisplayName(m.author_name)),
    class_name: m.author_role === 'admin' ? '' : m.class_name,
    author_role: m.author_role,
    body: m.hidden && !isAdmin ? '' : m.body,
    hidden: m.hidden,
    verified: m.verified,
    has_image: Boolean(m.has_image) && !(m.hidden && !isAdmin),
    mine: Boolean(viewer?.userId && viewer.userId === m.author_id),
    reported_by_me: Boolean(viewer?.userId && m.reporters.includes(String(viewer.userId))),
  };
  if (isAdmin) {
    out.author_id = m.author_id;
    out.report_count = m.reporters.length;
    out.hidden_reason = m.hidden_reason;
  }
  return out;
}

export async function listCommunityMessages(grade, { includeHidden = false, limit = 150 } = {}) {
  const g = Number(grade);
  let rows = [];
  if (isSupabaseContentConfigured()) {
    const hiddenFilter = includeHidden ? '' : '&hidden=eq.false';
    const lim = Math.min(Math.max(Number(limit) || 150, 1), 300);
    const baseCols = 'id,created_at,grade,parent_id,author_id,author_name,class_name,author_role,body,hidden,hidden_reason,verified,reporters';
    let data;
    try {
      data = await supaContentFetch(`/rest/v1/community_messages?grade=eq.${g}${hiddenFilter}&select=${baseCols},has_image&order=created_at.desc&limit=${lim}`);
    } catch (err) {
      // Bảng cũ chưa có cột ảnh (chưa chạy lệnh SQL bổ sung): vẫn tải được tin chữ
      if (!/has_image/i.test(String(err?.message || ''))) throw err;
      data = await supaContentFetch(`/rest/v1/community_messages?grade=eq.${g}${hiddenFilter}&select=${baseCols}&order=created_at.desc&limit=${lim}`);
    }
    rows = Array.isArray(data) ? data.map(mapCommunityRow) : [];
  } else {
    rows = readCommunityStore().messages
      .map(mapCommunityRow)
      .filter((m) => m.grade === g && (includeHidden || !m.hidden))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, limit);
  }
  return rows.reverse();
}

export async function getCommunityImage(id) {
  const key = String(id || '').trim();
  if (!key) return '';
  if (isSupabaseContentConfigured()) {
    const data = await supaContentFetch(`/rest/v1/community_messages?id=eq.${encodeURIComponent(key)}&select=image_data&limit=1`);
    return Array.isArray(data) && data[0] ? String(data[0].image_data || '') : '';
  }
  const row = readCommunityStore().messages.find((m) => m.id === key);
  return row ? String(row.image_data || '') : '';
}

// Ảnh gửi vào phòng: chỉ nhận JPEG/PNG/WEBP dạng data URL, tối đa ~700 KB
export function validateCommunityImage(dataUrl) {
  const str = String(dataUrl || '');
  if (!str) return { ok: true, image: '' };
  const m = str.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return { ok: false, message: 'Ảnh không hợp lệ, em chọn lại ảnh JPG hoặc PNG nhé.' };
  if (str.length > 950000) return { ok: false, message: 'Ảnh quá lớn, em chụp lại gần hơn hoặc chọn ảnh nhỏ hơn nhé.' };
  return { ok: true, image: str, mimeType: m[1], base64: m[2] };
}

// AI kiểm tra nhanh: ảnh có phải nội dung học tập, không có khuôn mặt / nội dung xấu
export async function moderateCommunityImage(mimeType, base64) {
  const keys = getApiKeys();
  if (!keys.length) return { ok: true, checked: false };
  try {
    const result = await executeGeminiWithRotation({
      endpointName: '/api/community/image-check',
      keys,
      systemInstructionText: 'Bạn là bộ lọc an toàn cho phòng hỏi bài Toán của học sinh THCS. Chỉ trả lời đúng MỘT từ, không giải thích.',
      contents: [{ role: 'user', parts: [
        { text: 'Ảnh này được gửi vào phòng hỏi bài. Trả lời HOP_LE nếu ảnh chủ yếu là đề bài, bài làm, vở ghi, sách, hình vẽ hoặc bảng tính môn học, và không có khuôn mặt người, không có nội dung bạo lực, khiêu dâm, xúc phạm hay thông tin cá nhân như số điện thoại. Ngược lại trả lời KHONG_HOP_LE.' },
        { inlineData: { mimeType, data: base64 } },
      ] }],
      generationConfig: { temperature: 0, maxOutputTokens: 16 },
    });
    const word = String(result?.text || '').toUpperCase();
    if (word.includes('KHONG_HOP_LE') || word.includes('KHÔNG')) return { ok: false, checked: true };
    return { ok: true, checked: true };
  } catch (err) {
    console.warn('[community image check]', err?.message || err);
    return { ok: true, checked: false };
  }
}

export async function getCommunityMessage(id) {
  const key = String(id || '').trim();
  if (!key) return null;
  if (isSupabaseContentConfigured()) {
    const data = await supaContentFetch(`/rest/v1/community_messages?id=eq.${encodeURIComponent(key)}&select=id,created_at,grade,parent_id,author_id,author_name,class_name,author_role,body,hidden,hidden_reason,verified,reporters&limit=1`);
    return Array.isArray(data) && data[0] ? mapCommunityRow(data[0]) : null;
  }
  const row = readCommunityStore().messages.find((m) => m.id === key);
  return row ? mapCommunityRow(row) : null;
}

export async function createCommunityMessage({ grade, parent_id = '', author_id, author_name, class_name, author_role, body, image_data = '' }) {
  const row = {
    id: 'cm_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'),
    created_at: new Date().toISOString(),
    grade: Number(grade),
    parent_id: String(parent_id || ''),
    author_id: String(author_id || ''),
    author_name: String(author_name || '').slice(0, 80),
    class_name: String(class_name || '').slice(0, 20),
    author_role: author_role === 'admin' ? 'admin' : 'student',
    body: String(body || ''),
    hidden: false,
    hidden_reason: '',
    hidden_by: '',
    verified: false,
    reporters: [],
  };
  if (image_data) {
    row.image_data = String(image_data);
    row.has_image = true;
  }
  if (isSupabaseContentConfigured()) {
    const saved = await supaContentFetch('/rest/v1/community_messages', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: row,
    });
    if (saved !== undefined) {
      const { image_data: _omit, ...lite } = row;
      return mapCommunityRow(lite);
    }
    return Array.isArray(saved) && saved[0] ? mapCommunityRow(saved[0]) : mapCommunityRow(row);
  }
  const store = readCommunityStore();
  store.messages.push(row);
  if (store.messages.length > 5000) store.messages = store.messages.slice(-5000);
  writeCommunityStore(store);
  return mapCommunityRow(row);
}

export async function updateCommunityMessage(id, patch) {
  const key = String(id || '').trim();
  const allowed = {};
  ['hidden', 'hidden_reason', 'hidden_by', 'verified', 'reporters'].forEach((k) => {
    if (patch[k] !== undefined) allowed[k] = patch[k];
  });
  if (isSupabaseContentConfigured()) {
    const saved = await supaContentFetch(`/rest/v1/community_messages?id=eq.${encodeURIComponent(key)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: allowed,
    });
    return Array.isArray(saved) && saved[0] ? mapCommunityRow(saved[0]) : null;
  }
  const store = readCommunityStore();
  const row = store.messages.find((m) => m.id === key);
  if (!row) return null;
  Object.assign(row, allowed);
  writeCommunityStore(store);
  return mapCommunityRow(row);
}

export async function getCommunityMute(userId) {
  const key = String(userId || '');
  if (!key) return null;
  let rec = null;
  if (isSupabaseContentConfigured()) {
    const data = await supaContentFetch(`/rest/v1/community_mutes?user_id=eq.${encodeURIComponent(key)}&select=*&limit=1`);
    rec = Array.isArray(data) && data[0] ? data[0] : null;
  } else {
    rec = readCommunityStore().mutes[key] || null;
  }
  if (!rec) return null;
  const until = Date.parse(rec.muted_until);
  return Number.isFinite(until) && until > Date.now() ? { muted_until: new Date(until).toISOString(), reason: rec.reason || '' } : null;
}

export async function setCommunityMute(userId, minutes, { reason = '', by = '' } = {}) {
  const key = String(userId || '');
  const mins = Math.max(0, Math.min(Number(minutes) || 0, 60 * 24 * 30));
  const rec = { user_id: key, muted_until: new Date(Date.now() + mins * 60000).toISOString(), reason: String(reason || '').slice(0, 200), muted_by: String(by || '').slice(0, 80) };
  if (isSupabaseContentConfigured()) {
    await supaContentFetch('/rest/v1/community_mutes?on_conflict=user_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: rec,
    });
  } else {
    const store = readCommunityStore();
    store.mutes[key] = rec;
    writeCommunityStore(store);
  }
  return { ok: true, muted_until: mins ? rec.muted_until : null };
}

// ===== Ngân hàng câu hỏi đã duyệt (giáo viên lưu lại để dùng cho đề sau) =====
let memoryQuestionBank = null;
function readQuestionBankStore() {
  memoryQuestionBank = readJsonStore('question_bank.json', memoryQuestionBank);
  if (!Array.isArray(memoryQuestionBank)) memoryQuestionBank = [];
  return memoryQuestionBank;
}
function writeQuestionBankStore(list) {
  memoryQuestionBank = list;
  writeJsonStore('question_bank.json', list);
}
function questionBankError(err) {
  const msg = String(err?.message || err || '');
  if (/question_bank/i.test(msg) && /(does not exist|not find|schema cache|PGRST20)/i.test(msg)) {
    return 'Chưa có bảng question_bank trên Supabase. Hãy chạy đoạn SQL tạo bảng ngân hàng câu hỏi (trong tệp supabase_schema.sql).';
  }
  return msg || 'Lỗi ngân hàng câu hỏi';
}
export async function listQuestionBank({ grade = null } = {}) {
  if (isSupabaseContentConfigured()) {
    let q = '/rest/v1/question_bank?select=id,grade,lesson,q_type,level,data,created_at&order=created_at.desc&limit=2000';
    if (grade) q += `&grade=eq.${Number(grade)}`;
    const rows = await supaContentFetch(q);
    return (Array.isArray(rows) ? rows : []).map((r) => ({ id: r.id, grade: r.grade, lesson: r.lesson || '', type: r.q_type, level: r.level || '', question: r.data || {}, createdAt: r.created_at }));
  }
  return readQuestionBankStore().filter((r) => !grade || Number(r.grade) === Number(grade));
}
export async function addToQuestionBank({ grade, questions }) {
  const g = [6, 7, 8, 9].includes(Number(grade)) ? Number(grade) : 9;
  const now = new Date().toISOString();
  const rows = (Array.isArray(questions) ? questions : []).slice(0, 100).map((q) => {
    const clean = { ...q };
    delete clean.id;
    return {
      id: 'qb_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex'),
      grade: g,
      lesson: String(q.lesson || '').slice(0, 200),
      type: String(q.type || 'mcq'),
      level: String(q.level || ''),
      question: clean,
      createdAt: now,
    };
  });
  if (!rows.length) return 0;
  if (isSupabaseContentConfigured()) {
    await supaContentFetch('/rest/v1/question_bank', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: rows.map((r) => ({ id: r.id, grade: r.grade, lesson: r.lesson, q_type: r.type, level: r.level, data: r.question, created_at: r.createdAt })),
    });
    return rows.length;
  }
  writeQuestionBankStore([...rows, ...readQuestionBankStore()]);
  return rows.length;
}
export async function deleteFromQuestionBank(ids) {
  const list = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean).slice(0, 200);
  if (!list.length) return 0;
  if (isSupabaseContentConfigured()) {
    await supaContentFetch(`/rest/v1/question_bank?id=in.(${list.map(encodeURIComponent).join(',')})`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    return list.length;
  }
  const set = new Set(list);
  writeQuestionBankStore(readQuestionBankStore().filter((r) => !set.has(r.id)));
  return list.length;
}

export function isSupabaseContentConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export function getContentStorageMode() {
  return isSupabaseContentConfigured() ? 'supabase' : 'local_temp';
}

async function supaContentFetch(endpoint, { method = 'GET', body, headers = {} } = {}) {
  const baseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const resp = await fetch(`${baseUrl}${endpoint}`, {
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
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  if (!resp.ok) {
    throw new Error(json?.message || json?.error || `Supabase HTTP ${resp.status}`);
  }
  return json;
}

function mapSupabaseLectureRow(row) {
  const c = row.content && typeof row.content === 'object' ? row.content : {};
  return {
    id: row.id,
    grade: row.grade || 'all',
    chapter: row.chapter || '',
    title: row.title || '',
    content: c.text || '',
    htmlContent: c.htmlContent || '',
    fileName: c.fileName || '',
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || row.created_at || new Date().toISOString(),
  };
}

function mapSupabasePracticeRow(row) {
  const c = row.content && typeof row.content === 'object' ? row.content : {};
  return {
    id: row.id,
    grade: row.grade || 'all',
    chapter: row.chapter || '',
    title: row.title || '',
    summary: c.summary || '',
    fileName: c.fileName || 'bai-tap.html',
    htmlContent: c.htmlContent || '',
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || row.created_at || new Date().toISOString(),
  };
}

export async function listLectures() {
  if (isSupabaseContentConfigured()) {
    const rows = await supaContentFetch('/rest/v1/lectures?select=*&order=created_at.desc');
    return Array.isArray(rows) ? rows.map(mapSupabaseLectureRow) : [];
  }
  return readLecturesStore();
}

export async function createLecture({ title, grade = 'all', chapter = '', content = '', htmlContent = '', fileName = '' }) {
  const cleanTitle = String(title || '').trim();
  const cleanGrade = String(grade || 'all').trim();
  const cleanChapter = String(chapter || '').trim();
  const cleanText = String(content || '').trim();
  const cleanHtml = String(htmlContent || '').trim();
  const cleanFile = String(fileName || '').trim();
  if (!cleanTitle || (!cleanText && !cleanHtml)) {
    return { ok: false, status: 400, message: 'Thiếu tiêu đề hoặc nội dung bài giảng.' };
  }
  const nowIso = new Date().toISOString();
  const id = 'lec_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  if (isSupabaseContentConfigured()) {
    const rows = await supaContentFetch('/rest/v1/lectures', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: {
        id,
        grade: cleanGrade,
        chapter: cleanChapter,
        title: cleanTitle,
        content: { text: cleanText, htmlContent: cleanHtml, fileName: cleanFile },
        created_at: nowIso,
        updated_at: nowIso,
      },
    });
    const saved = Array.isArray(rows) && rows[0] ? mapSupabaseLectureRow(rows[0]) : {
      id, grade: cleanGrade, chapter: cleanChapter, title: cleanTitle, content: cleanText, htmlContent: cleanHtml, fileName: cleanFile, createdAt: nowIso, updatedAt: nowIso,
    };
    return { ok: true, lecture: saved };
  }
  const list = readLecturesStore();
  const item = {
    id,
    title: cleanTitle,
    grade: cleanGrade,
    chapter: cleanChapter,
    content: cleanText,
    htmlContent: cleanHtml,
    fileName: cleanFile,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  list.unshift(item);
  writeLecturesStore(list);
  return { ok: true, lecture: item };
}

export async function deleteLecture(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false };
  if (isSupabaseContentConfigured()) {
    await supaContentFetch(`/rest/v1/lectures?id=eq.${encodeURIComponent(cleanId)}`, { method: 'DELETE' });
    return { ok: true };
  }
  const list = readLecturesStore().filter((l) => l.id !== cleanId);
  writeLecturesStore(list);
  return { ok: true };
}

export async function listPractices() {
  if (isSupabaseContentConfigured()) {
    const rows = await supaContentFetch('/rest/v1/practices?select=*&order=created_at.desc');
    return Array.isArray(rows) ? rows.map(mapSupabasePracticeRow) : [];
  }
  return readPracticesStore();
}

export async function createPractice({ title, grade = 'all', chapter = '', summary = '', fileName = 'bai-tap.html', htmlContent = '' }) {
  const cleanTitle = String(title || '').trim();
  const cleanGrade = String(grade || 'all').trim();
  const cleanChapter = String(chapter || '').trim();
  const cleanSummary = String(summary || '').trim();
  const cleanFile = String(fileName || 'bai-tap.html').trim();
  const cleanHtml = String(htmlContent || '');
  if (!cleanTitle || !cleanHtml) {
    return { ok: false, status: 400, message: 'Thiếu tiêu đề hoặc nội dung file HTML.' };
  }
  const nowIso = new Date().toISOString();
  const id = 'prac_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  if (isSupabaseContentConfigured()) {
    const rows = await supaContentFetch('/rest/v1/practices', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: {
        id,
        grade: cleanGrade,
        chapter: cleanChapter,
        title: cleanTitle,
        content: { summary: cleanSummary, fileName: cleanFile, htmlContent: cleanHtml },
        created_at: nowIso,
        updated_at: nowIso,
      },
    });
    const saved = Array.isArray(rows) && rows[0] ? mapSupabasePracticeRow(rows[0]) : {
      id, grade: cleanGrade, chapter: cleanChapter, title: cleanTitle, summary: cleanSummary, fileName: cleanFile, htmlContent: cleanHtml, createdAt: nowIso, updatedAt: nowIso,
    };
    return { ok: true, practice: saved };
  }
  const list = readPracticesStore();
  const item = {
    id,
    title: cleanTitle,
    grade: cleanGrade,
    chapter: cleanChapter,
    summary: cleanSummary,
    fileName: cleanFile,
    htmlContent: cleanHtml,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  list.unshift(item);
  writePracticesStore(list);
  return { ok: true, practice: item };
}

export async function deletePractice(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false };
  if (isSupabaseContentConfigured()) {
    await supaContentFetch(`/rest/v1/practices?id=eq.${encodeURIComponent(cleanId)}`, { method: 'DELETE' });
    return { ok: true };
  }
  const list = readPracticesStore().filter((p) => p.id !== cleanId);
  writePracticesStore(list);
  return { ok: true };
}

// 6C. BÁO CÁO & KIỂM DUYỆT CÂU TRẢ LỜI AI (CON NGƯỜI KIỂM SOÁT AI)
export const AI_REPORT_REASONS = [
  'Giải sai / đáp số sai',
  'Dùng kiến thức chưa học',
  'Đọc sai ảnh bài làm',
  'Khó hiểu',
  'Khác',
];

const AI_REPORT_REASON_ALIASES = {
  wrong_answer: 'Giải sai / đáp số sai',
  'wrong answer / calculation': 'Giải sai / đáp số sai',
  out_of_scope: 'Dùng kiến thức chưa học',
  'uses untaught knowledge': 'Dùng kiến thức chưa học',
  ocr_error: 'Đọc sai ảnh bài làm',
  'misread handwritten photo': 'Đọc sai ảnh bài làm',
  confusing: 'Khó hiểu',
  'hard to understand': 'Khó hiểu',
  other: 'Khác',
};

export const AI_REPORT_STATUSES = ['moi', 'dung_ai_sai', 'ai_dung', 'da_sua'];

export function normalizeAiReportReason(rawReason) {
  const s = String(rawReason || '').normalize('NFC').trim();
  if (!s) return '';
  if (AI_REPORT_REASONS.includes(s)) return s;
  const alias = AI_REPORT_REASON_ALIASES[s.toLowerCase()];
  return alias || '';
}

function stripBase64DataUrls(str) {
  return String(str || '').replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g, '[có ảnh]');
}

function mapAiReportRow(row) {
  return {
    id: String(row.id || ''),
    created_at: row.created_at || new Date().toISOString(),
    student_id: row.student_id || '',
    student_name: row.student_name || '',
    class_name: row.class_name || '',
    grade: row.grade || '',
    lang: row.lang || 'vi',
    mode: row.mode || 'tutor',
    question_text: row.question_text || '',
    ai_answer: row.ai_answer || '',
    reason: row.reason || '',
    note: row.note || '',
    status: AI_REPORT_STATUSES.includes(row.status) ? row.status : 'moi',
    teacher_note: row.teacher_note || '',
    resolved_at: row.resolved_at || null,
    resolved_by: row.resolved_by || '',
    student_notified_at: row.student_notified_at || null,
  };
}

export function validateAiReportInput({ reason, ai_answer, note }) {
  const cleanReason = normalizeAiReportReason(reason);
  if (!cleanReason) {
    return { ok: false, status: 400, message: 'Vui lòng chọn lý do báo AI sai.' };
  }
  const cleanAnswer = stripBase64DataUrls(ai_answer).trim();
  if (!cleanAnswer) {
    return { ok: false, status: 400, message: 'Thiếu nội dung câu trả lời của AI cần báo cáo.' };
  }
  const cleanNote = stripBase64DataUrls(note).trim();
  if (cleanNote.length > 300) {
    return { ok: false, status: 400, message: 'Ghi chú tối đa 300 ký tự.' };
  }
  return { ok: true, cleanReason, cleanAnswer, cleanNote };
}

export async function createAiReport({
  student_id = '',
  student_name = '',
  class_name = '',
  grade = '',
  lang = 'vi',
  mode = 'tutor',
  question_text = '',
  ai_answer = '',
  has_image = false,
  reason = '',
  note = '',
  created_at = null,
}) {
  const val = validateAiReportInput({ reason, ai_answer, note });
  if (!val.ok) return val;

  let cleanQuestion = stripBase64DataUrls(question_text).trim().slice(0, 4000);
  if (has_image) {
    if (!cleanQuestion) cleanQuestion = 'có ảnh';
    else if (!/có ảnh/i.test(cleanQuestion)) cleanQuestion = `${cleanQuestion} (có ảnh)`;
  }
  if (!cleanQuestion) cleanQuestion = '(Không có nội dung câu hỏi)';

  const nowIso = created_at && !Number.isNaN(Date.parse(created_at))
    ? new Date(created_at).toISOString()
    : new Date().toISOString();
  const id = 'air_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
  const row = {
    id,
    created_at: nowIso,
    student_id: String(student_id || '').trim(),
    student_name: String(student_name || '').trim(),
    class_name: String(class_name || '').trim(),
    grade: String(grade || '').trim().slice(0, 32),
    lang: String(lang || 'vi').trim().slice(0, 16),
    mode: String(mode || 'tutor').trim().slice(0, 32),
    question_text: cleanQuestion,
    ai_answer: val.cleanAnswer.slice(0, 12000),
    reason: val.cleanReason,
    note: val.cleanNote,
    status: 'moi',
    teacher_note: '',
    resolved_at: null,
    resolved_by: '',
    student_notified_at: null,
  };

  if (isSupabaseContentConfigured()) {
    try {
      const saved = await supaContentFetch('/rest/v1/ai_reports', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: row,
      });
      const item = Array.isArray(saved) && saved[0] ? mapAiReportRow(saved[0]) : row;
      return { ok: true, report: item };
    } catch (err) {
      if (/student_notified_at/i.test(err?.message || '')) {
        const { student_notified_at: _, ...legacyRow } = row;
        const saved = await supaContentFetch('/rest/v1/ai_reports', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: legacyRow,
        });
        const item = Array.isArray(saved) && saved[0] ? mapAiReportRow(saved[0]) : row;
        return { ok: true, report: item };
      }
      throw err;
    }
  }

  const list = readAiReportsStore();
  list.unshift(row);
  writeAiReportsStore(list);
  return { ok: true, report: row };
}

export async function listAiReports({ status = '', className = '', reason = '' } = {}) {
  let all = [];
  if (isSupabaseContentConfigured()) {
    const rows = await supaContentFetch('/rest/v1/ai_reports?select=*&order=created_at.desc&limit=1000');
    all = Array.isArray(rows) ? rows.map(mapAiReportRow) : [];
  } else {
    all = readAiReportsStore().map(mapAiReportRow);
  }

  const counts = {
    total: all.length,
    new_count: all.filter((r) => r.status === 'moi').length,
    resolved_count: all.filter((r) => r.status !== 'moi').length,
  };

  const cleanStatus = String(status || '').trim();
  const cleanClass = String(className || '').trim();
  const cleanReason = String(reason || '').trim();
  const normReason = normalizeAiReportReason(cleanReason) || cleanReason;

  const filtered = all.filter((r) => {
    if (cleanStatus && cleanStatus !== 'all') {
      if (cleanStatus === 'moi' && r.status !== 'moi') return false;
      if ((cleanStatus === 'da_xu_ly' || cleanStatus === 'resolved') && r.status === 'moi') return false;
      if (['dung_ai_sai', 'ai_dung', 'da_sua'].includes(cleanStatus) && r.status !== cleanStatus) return false;
    }
    if (cleanClass) {
      if (cleanClass === 'guest') {
        if (r.class_name) return false;
      } else if (String(r.class_name || '').trim() !== cleanClass) {
        return false;
      }
    }
    if (normReason && r.reason !== normReason) return false;
    return true;
  });

  return { ok: true, reports: filtered, counts };
}

export async function updateAiReportStatus(id, { status, teacher_note = '', resolved_by = '' } = {}) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, status: 400, message: 'Thiếu mã báo cáo.' };
  const cleanStatus = String(status || '').trim();
  if (!AI_REPORT_STATUSES.includes(cleanStatus)) {
    return { ok: false, status: 400, message: 'Trạng thái kết luận không hợp lệ.' };
  }
  const cleanTeacherNote = String(teacher_note || '').trim().slice(0, 1000);
  const nowIso = cleanStatus === 'moi' ? null : new Date().toISOString();
  const cleanResolvedBy = cleanStatus === 'moi' ? '' : String(resolved_by || '').trim();

  if (isSupabaseContentConfigured()) {
    const patchBody = {
      status: cleanStatus,
      teacher_note: cleanTeacherNote,
      resolved_at: nowIso,
      resolved_by: cleanResolvedBy,
      student_notified_at: null,
    };
    let rows;
    try {
      rows = await supaContentFetch(`/rest/v1/ai_reports?id=eq.${encodeURIComponent(cleanId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: patchBody,
      });
    } catch (err) {
      if (/student_notified_at/i.test(err?.message || '')) {
        const { student_notified_at: _, ...legacyBody } = patchBody;
        rows = await supaContentFetch(`/rest/v1/ai_reports?id=eq.${encodeURIComponent(cleanId)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: legacyBody,
        });
      } else {
        throw err;
      }
    }
    if (!Array.isArray(rows) || !rows[0]) {
      return { ok: false, status: 404, message: 'Không tìm thấy báo cáo cần cập nhật.' };
    }
    return { ok: true, report: mapAiReportRow(rows[0]) };
  }

  const list = readAiReportsStore();
  const idx = list.findIndex((r) => String(r.id) === cleanId);
  if (idx === -1) {
    return { ok: false, status: 404, message: 'Không tìm thấy báo cáo cần cập nhật.' };
  }
  list[idx] = {
    ...list[idx],
    status: cleanStatus,
    teacher_note: cleanTeacherNote,
    resolved_at: nowIso,
    resolved_by: cleanResolvedBy,
    student_notified_at: null,
  };
  writeAiReportsStore(list);
  return { ok: true, report: mapAiReportRow(list[idx]) };
}

export async function getUnreadStudentAiReportNotifications(studentId) {
  const cleanSid = String(studentId || '').trim();
  if (!cleanSid) return [];
  let rows = [];
  if (isSupabaseContentConfigured()) {
    try {
      const data = await supaContentFetch(
        `/rest/v1/ai_reports?student_id=eq.${encodeURIComponent(cleanSid)}&status=neq.moi&order=resolved_at.desc&limit=50`
      );
      rows = Array.isArray(data) ? data.map(mapAiReportRow) : [];
    } catch {
      rows = [];
    }
  } else {
    rows = readAiReportsStore()
      .map(mapAiReportRow)
      .filter((r) => r.student_id === cleanSid && r.status !== 'moi');
  }
  return rows.filter((r) => !r.student_notified_at);
}

export async function ackStudentAiReportNotifications(studentId, reportIds = []) {
  const cleanSid = String(studentId || '').trim();
  const ids = (Array.isArray(reportIds) ? reportIds : []).map((x) => String(x || '').trim()).filter(Boolean);
  if (!cleanSid || !ids.length) return { ok: true };
  const nowIso = new Date().toISOString();

  if (isSupabaseContentConfigured()) {
    try {
      const inList = ids.map((id) => encodeURIComponent(id)).join(',');
      await supaContentFetch(
        `/rest/v1/ai_reports?student_id=eq.${encodeURIComponent(cleanSid)}&id=in.(${inList})`,
        {
          method: 'PATCH',
          body: { student_notified_at: nowIso },
        }
      );
    } catch {}
    return { ok: true };
  }

  const list = readAiReportsStore();
  const idSet = new Set(ids);
  let changed = false;
  for (const r of list) {
    if (r.student_id === cleanSid && idSet.has(String(r.id))) {
      r.student_notified_at = nowIso;
      changed = true;
    }
  }
  if (changed) writeAiReportsStore(list);
  return { ok: true };
}

// 7. XỬ LÝ HTTP SERVER
function readRequestBody(req) {
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 25 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        resolve({ raw: body });
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(payload);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
};

export async function handleRequest(req, res) {
  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  try {
    const keys = getApiKeys();
    const activeModel = getActiveModel();

    // API: GET /api/stats/public (Số liệu thật từ Supabase; ẩn nếu chưa có Supabase)
    if (req.method === 'GET' && pathname === '/api/stats/public') {
      const stats = await getPublicDashboardStats();
      return sendJson(res, 200, stats);
    }

    // API: GET /api/health
    // Mặc định chỉ trả {"status":"ok"} hoặc {"status":"degraded"}, KHÔNG gọi Gemini.
    // Khi có ?admin=MẬT_KHẨU (khớp ADMIN_PASSWORD): trả chi tiết key × mô hình + 20 lỗi gần nhất; thêm &test=1 mới gọi thử "1+1 bằng mấy".
    if (req.method === 'GET' && pathname === '/api/health') {
      const adminParam = parsedUrl.query?.admin !== undefined ? String(parsedUrl.query.admin) : null;
      const testParam = parsedUrl.query?.test !== undefined ? String(parsedUrl.query.test) : null;
      const expectedAdminPw = process.env.ADMIN_PASSWORD || '';
      const hasKeys = keys.length > 0;
      const now = Date.now();
      const anyKeyReady = keys.some((_, idx) => (keyBadCooldowns.get(idx) || 0) <= now);

      if (adminParam === null) {
        return sendJson(res, 200, {
          status: hasKeys && anyKeyReady ? 'ok' : 'degraded',
          version: APP_VERSION,
          keys_count: keys.length,
        });
      }

      if (!expectedAdminPw || adminParam !== expectedAdminPw) {
        return sendJson(res, 403, { error: 'UNAUTHORIZED_ADMIN', message: 'Sai mật khẩu quản trị hoặc chưa cấu hình ADMIN_PASSWORD.' });
      }

      let testCall = null;
      if (testParam === '1') {
        try {
          const reply = await callGeminiChat({
            message: '1+1 bằng mấy',
            history: [],
            grade: 'Toán 6',
            lang: 'vi',
            mode: 'quick',
            teacherGender: 'co',
          });
          testCall = { ok: true, reply, model: getActiveModel() };
        } catch (err) {
          testCall = { ok: false, error: err.message };
        }
      }

      const modelChain = await getModelFallbackChain(keys);
      const statusMatrix = [];
      for (let i = 0; i < keys.length; i++) {
        for (const m of modelChain.slice(0, 4)) {
          const rec = keyModelStatus.get(`${i}:${m}`);
          const isBad = (keyBadCooldowns.get(i) || 0) > now;
          const is429 = (pairCooldowns.get(`${i}:${m}`) || 0) > now;
          statusMatrix.push({
            key: `Key #${i + 1}`,
            model: m,
            status: isBad ? '400/403 (cooldown)' : is429 ? '429 (cooldown)' : (rec ? rec.status : 'READY'),
            updatedAt: rec ? rec.updatedAt : null,
          });
        }
      }

      return sendJson(res, 200, {
        status: hasKeys && anyKeyReady ? 'ok' : 'degraded',
        keys_count: keys.length,
        active_model: getActiveModel(),
        model_chain: modelChain,
        key_model_status: statusMatrix,
        recent_errors: geminiErrorLogs.slice(0, 20),
        test_call: testCall,
      });
    }

    // ==========================================
    // API TÀI KHOẢN & ĐỒNG BỘ ĐÁM MÂY (SUPABASE / FALLBACK)
    // ==========================================
    if (req.method === 'GET' && pathname === '/api/auth/config') {
      const cfg = await getPublicAuthConfig();
      return sendJson(res, 200, cfg);
    }

    if (req.method === 'POST' && pathname === '/api/auth/student/login') {
      const body = await readRequestBody(req);
      const clientIp = getClientIp(req);
      const lockKey = `${clientIp}|student|${String(body.full_name || '').trim().toLowerCase()}|${String(body.class_name || '').trim()}`;
      const lock = await checkLoginLockout(lockKey);
      if (lock.locked) {
        return sendJson(res, 429, { ok: false, message: `Em đã nhập sai quá 5 lần. Vui lòng thử lại sau ${lock.mins} phút.` });
      }
      const result = await loginStudent({ fullName: body.full_name, className: body.class_name, password: body.password });
      if (!result.ok) {
        if (result.status === 401) await recordFailedAttempt(lockKey);
        return sendJson(res, result.status || 401, { ok: false, message: result.message });
      }
      await clearFailedAttempts(lockKey);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/auth/student/register') {
      const cfg = await getPublicAuthConfig();
      if (!cfg.allow_self_register) {
        return sendJson(res, 403, { ok: false, message: 'Giáo viên đã tạm tắt chức năng tự đăng ký. Em liên hệ giáo viên để được cấp tài khoản nhé!' });
      }
      const body = await readRequestBody(req);
      const result = await registerStudent({
        fullName: body.full_name,
        className: body.class_name,
        password: body.password,
        approved: true, // Học sinh đăng ký xong vào học ngay, không cần chờ duyệt
      });
      if (!result.ok) return sendJson(res, result.status || 400, { ok: false, message: result.message });
      const loginRes = await loginStudent({
        fullName: body.full_name,
        className: body.class_name,
        password: body.password,
      });
      if (loginRes.ok) {
        return sendJson(res, 200, { ...loginRes, pending_approval: false, message: 'Đăng ký thành công!' });
      }
      return sendJson(res, 200, { ok: true, pending_approval: false, message: 'Đăng ký thành công! Em có thể đăng nhập ngay.', profile: result.profile });
    }

    if (req.method === 'POST' && pathname === '/api/auth/admin/login') {
      const body = await readRequestBody(req);
      const clientIp = getClientIp(req);
      const lockKey = `${clientIp}|admin|${String(body.email || '').toLowerCase()}`;
      const lock = await checkLoginLockout(lockKey);
      if (lock.locked) {
        return sendJson(res, 429, { ok: false, message: `Đã nhập sai quá 5 lần. Vui lòng thử lại sau ${lock.mins} phút.` });
      }
      const result = await loginAdmin({ email: body.email, password: body.password });
      if (!result.ok) {
        if (result.status === 401) await recordFailedAttempt(lockKey);
        return sendJson(res, result.status || 401, { ok: false, message: result.message });
      }
      await clearFailedAttempts(lockKey);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/auth/refresh') {
      const body = await readRequestBody(req);
      const result = await refreshAuthSession(body.refresh_token);
      if (!result.ok) {
        return sendJson(res, result.status || 401, { ok: false, message: result.message || 'Phiên đăng nhập đã hết hạn.' });
      }
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      const auth = await authenticateRequest(req);
      if (auth) {
        const body = await readRequestBody(req).catch(() => ({}));
        await syncUserCloudData(auth.userId, {
          ...body,
          newActivity: { event_type: 'logout', summary: 'Đăng xuất tài khoản' },
        });
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/account/me') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Chưa đăng nhập' });
      const bundle = await loadUserCloudData(auth.userId);
      return sendJson(res, 200, { ok: true, profile: auth.profile, ...bundle });
    }

    if (req.method === 'POST' && pathname === '/api/account/sync') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Chưa đăng nhập' });
      const body = await readRequestBody(req);
      await syncUserCloudData(auth.userId, body);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/account/change-password') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Chưa đăng nhập' });
      const body = await readRequestBody(req);
      const r = await changeUserPassword(auth.userId, body.new_password, body.old_password);
      if (!r.ok) return sendJson(res, r.status || 400, { ok: false, message: r.message });
      return sendJson(res, 200, { ok: true, message: 'Đổi mật khẩu thành công!' });
    }

    if (req.method === 'POST' && pathname === '/api/account/update-class') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Chưa đăng nhập' });
      const body = await readRequestBody(req);
      const cls = String(body.class_name || '').normalize('NFC').trim();
      if (!isValidSchoolClass(cls)) {
        return sendJson(res, 400, { ok: false, message: 'Tên lớp không hợp lệ. Chỉ chấp nhận lớp từ 6/1–6/17, 7/1–7/17, 8/1–8/17, 9/1–9/17.' });
      }
      const r = await adminUpdateStudent(auth.userId, { class_name: cls });
      if (!r.ok) return sendJson(res, r.status || 400, { ok: false, message: r.message || 'Không thể cập nhật lớp.' });
      return sendJson(res, 200, { ok: true, class_name: cls, message: 'Cập nhật lớp thành công!' });
    }

    // API: POST /api/ai-reports (Học sinh hoặc khách gửi báo cáo khi nghi AI trả lời sai)
    if (req.method === 'POST' && pathname === '/api/ai-reports') {
      const body = await readRequestBody(req);
      const val = validateAiReportInput({
        reason: body.reason,
        ai_answer: body.ai_answer,
        note: body.note,
      });
      if (!val.ok) {
        return sendJson(res, val.status || 400, { ok: false, message: val.message });
      }
      const auth = await authenticateRequest(req);
      const rlKey = `ai_report:${auth?.userId || getClientIp(req)}`;
      const rl = await checkAndIncrementRateLimit(rlKey, 10, 60 * 60 * 1000);
      if (!rl.allowed) {
        return sendJson(res, 429, {
          ok: false,
          message: 'Em chỉ được gửi tối đa 10 báo cáo mỗi giờ. Vui lòng thử lại sau nhé!',
          retry_after: rl.retryAfterSeconds,
        });
      }
      const isStudentOrUser = Boolean(auth && auth.profile);
      const result = await createAiReport({
        student_id: isStudentOrUser ? auth.userId : '',
        student_name: isStudentOrUser ? (auth.profile.full_name || '') : '',
        class_name: isStudentOrUser ? (auth.profile.class_name || '') : '',
        grade: body.grade || '',
        lang: body.lang || 'vi',
        mode: body.mode || 'tutor',
        question_text: body.question_text || '',
        ai_answer: body.ai_answer || '',
        has_image: Boolean(body.has_image),
        reason: body.reason,
        note: body.note || '',
        created_at: null, // thời điểm do máy chủ ghi, không nhận từ trình duyệt
      });
      if (!result.ok) {
        return sendJson(res, result.status || 400, { ok: false, message: result.message });
      }
      return sendJson(res, 200, {
        ok: true,
        report: result.report,
        message: 'Cảm ơn em! Thầy cô sẽ kiểm tra lại câu trả lời này.',
      });
    }

    // API: GET & POST /api/ai-reports/notifications (Thông báo kết luận của giáo viên cho học sinh ở lần đăng nhập sau)
    if (req.method === 'GET' && pathname === '/api/ai-reports/notifications') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Chưa đăng nhập' });
      const items = await getUnreadStudentAiReportNotifications(auth.userId);
      return sendJson(res, 200, { ok: true, notifications: items });
    }

    if (req.method === 'POST' && pathname === '/api/ai-reports/notifications/ack') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Chưa đăng nhập' });
      const body = await readRequestBody(req);
      await ackStudentAiReportNotifications(auth.userId, body.ids || []);
      return sendJson(res, 200, { ok: true });
    }

    // API QUẢN TRỊ: GET /api/admin/ai-reports & PATCH /api/admin/ai-reports/:id
    if (pathname === '/api/admin/ai-reports' || pathname.startsWith('/api/admin/ai-reports/')) {
      const adminAuth = await requireAdminAuth(req, res);
      if (!adminAuth) return;

      if (req.method === 'GET' && pathname === '/api/admin/ai-reports') {
        const listed = await listAiReports({
          status: parsedUrl.query?.status || '',
          className: parsedUrl.query?.class_name || '',
          reason: parsedUrl.query?.reason || '',
        });
        return sendJson(res, 200, listed);
      }

      if (req.method === 'PATCH' && pathname.startsWith('/api/admin/ai-reports/')) {
        const reportId = decodeURIComponent(pathname.slice('/api/admin/ai-reports/'.length)).trim();
        const body = await readRequestBody(req);
        const resolvedBy = adminAuth.profile?.full_name || adminAuth.profile?.email || adminAuth.userId || 'admin';
        const updated = await updateAiReportStatus(reportId, {
          status: body.status,
          teacher_note: body.teacher_note,
          resolved_by: resolvedBy,
        });
        if (!updated.ok) {
          return sendJson(res, updated.status || 400, { ok: false, message: updated.message });
        }
        return sendJson(res, 200, updated);
      }
    }

    // API CÁ NHÂN HÓA ÔN TẬP: GET /api/student/mastery, POST /api/student/weekly-goal, GET /api/admin/mastery
    // Phần thưởng & huy hiệu: đếm trên toàn bộ lịch sử học tập của chính học sinh (bổ sung 13/12/2026)
    if (req.method === 'GET' && pathname === '/api/student/rewards') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Vui lòng đăng nhập để tiếp tục.' });
      if (auth.profile?.role !== 'student') return sendJson(res, 200, { ok: true, counters: null });
      try {
        const [counters, attempts] = await Promise.all([
          loadStudentRewardCounters(auth.userId),
          getStudentSubmittedExamsSummary(auth.userId).catch(() => []),
        ]);
        const scores = (Array.isArray(attempts) ? attempts : [])
          .map((a) => Number(a?.score10))
          .filter((v) => Number.isFinite(v));
        return sendJson(res, 200, {
          ok: true,
          counters: {
            ...(counters || {}),
            examsSubmitted: Array.isArray(attempts) ? attempts.length : 0,
            bestExam10: scores.length ? Math.max(...scores) : null,
          },
        });
      } catch (err) {
        console.warn('[rewards]', err?.message || err);
        return sendJson(res, 200, { ok: false, counters: null });
      }
    }

    if (req.method === 'GET' && pathname === '/api/student/mastery') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Vui lòng đăng nhập để tiếp tục.' });
      const reqStudentId = String(parsedUrl.query?.student_id || '').trim();
      if (reqStudentId && reqStudentId !== auth.userId) {
        return sendJson(res, 403, { ok: false, message: 'Không được phép xem dữ liệu học tập của học sinh khác.' });
      }
      const accountGrade = parseGradeFromClassName(auth.profile?.class_name);
      const reqGrade = parsedUrl.query?.grade ? Number(parsedUrl.query.grade) : null;
      const grade = accountGrade || ([6, 7, 8, 9].includes(reqGrade) ? reqGrade : 9);
      const [cloudBundle, weeklyGoal, teacherLectures, teacherPractices] = await Promise.all([
        loadUserCloudData(auth.userId),
        getStudentWeeklyGoal(auth.userId),
        listLectures(),
        listPractices(),
      ]);
      const report = await computeStudentMasteryReport({
        studentId: auth.userId,
        studentName: auth.profile?.full_name || '',
        className: auth.profile?.class_name || '',
        grade,
        practiceResults: cloudBundle?.practice_results || [],
        activityLog: cloudBundle?.activity_log || [],
        weeklyGoal,
        teacherLectures,
        teacherPractices,
      });
      return sendJson(res, 200, report);
    }

    if (req.method === 'POST' && pathname === '/api/student/weekly-goal') {
      const auth = await authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, message: 'Vui lòng đăng nhập để tiếp tục.' });
      const body = await readRequestBody(req);
      const saved = await setStudentWeeklyGoal(auth.userId, body.weekly_goal);
      if (!saved.ok) return sendJson(res, saved.status || 400, saved);
      return sendJson(res, 200, saved);
    }

    if (req.method === 'GET' && pathname === '/api/admin/mastery') {
      const adminAuth = await requireAdminAuth(req, res);
      if (!adminAuth) return;
      const className = String(parsedUrl.query?.class || parsedUrl.query?.class_name || '').trim();
      const gradeParam = parsedUrl.query?.grade ? Number(parsedUrl.query.grade) : null;
      const onlyNeedSupport = String(parsedUrl.query?.need_support || '') === '1';
      if (!className) {
        return sendJson(res, 400, { ok: false, message: 'Vui lòng chọn một lớp để xem bảng mức độ nắm vững (tránh quá tải máy chủ).' });
      }
      const students = await adminListStudents();
      const scopedStudents = students.filter((s) => {
        if (!s || s.hidden_from_roster) return false;
        const sCls = String(s.class_name || '').trim();
        if (className) return sCls === className;
        if (gradeParam) return sCls.startsWith(`${gradeParam}/`);
        return true;
      });
      const batchPracticeByUser = await loadBatchStudentReportData(scopedStudents.map((s) => s.id));
      const matrix = await computeClassMasteryMatrix({
        className,
        grade: gradeParam,
        students,
        batchPracticeByUser,
        onlyNeedSupport,
      });
      return sendJson(res, 200, matrix);
    }

    // API QUẢN TRỊ (BẮT BUỘC VAI TRÒ ADMIN PHÍA SERVER)
    if (pathname.startsWith('/api/admin/cloud-') || pathname === '/api/admin/duplicate-students' || pathname.startsWith('/api/admin/students/')) {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      if (req.method === 'GET' && pathname === '/api/admin/duplicate-students') {
        const [students, attemptCounts] = await Promise.all([
          adminListStudents(),
          getExamAttemptCountsByStudent(),
        ]);
        const groups = findDuplicateStudentGroups(students, attemptCounts);
        return sendJson(res, 200, { ok: true, groups });
      }
      if (req.method === 'POST' && pathname === '/api/admin/students/merge') {
        const body = await readRequestBody(req);
        const sourceId = String(body.source_id || '').trim();
        const targetId = String(body.target_id || '').trim();
        if (!sourceId || !targetId || sourceId === targetId) {
          return sendJson(res, 400, { ok: false, message: 'Vui lòng chọn tài khoản chính hợp lệ để gộp.' });
        }
        const students = await adminListStudents();
        const target = students.find((s) => s.id === targetId);
        const merged = await mergeStudentExamAttempts({
          sourceId,
          targetId,
          targetName: target?.full_name || '',
          targetClass: target?.class_name || '',
        });
        if (!merged.ok) return sendJson(res, merged.status || 400, merged);
        await adminSetStudentHidden(sourceId, true);
        return sendJson(res, 200, { ok: true, movedAttempts: merged.movedAttempts });
      }
      if (req.method === 'POST' && pathname === '/api/admin/students/toggle-hide') {
        const body = await readRequestBody(req);
        const studentId = String(body.student_id || '').trim();
        if (!studentId) return sendJson(res, 400, { ok: false, message: 'Thiếu student_id.' });
        const r = await adminSetStudentHidden(studentId, Boolean(body.hidden));
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'GET' && pathname === '/api/admin/cloud-students') {
        const [students, cfg, classStats] = await Promise.all([
          adminListStudents(),
          getPublicAuthConfig(),
          getClassActivityStats(),
        ]);
        return sendJson(res, 200, {
          ok: true,
          students,
          classStats,
          allow_self_register: cfg.allow_self_register,
          contentStorage: getContentStorageMode(),
          security: getSecurityStatus(),
        });
      }
      if (req.method === 'GET' && pathname === '/api/admin/cloud-students/progress') {
        const uid = String(parsedUrl.query?.user_id || '').trim();
        if (!uid) return sendJson(res, 400, { ok: false, message: 'Thiếu user_id' });
        const [students, bundle] = await Promise.all([adminListStudents(), loadUserCloudData(uid)]);
        const student = students.find((s) => s.id === uid) || null;
        if (!student) return sendJson(res, 404, { ok: false, message: 'Không tìm thấy học sinh.' });
        return sendJson(res, 200, { ok: true, profile: student, ...bundle });
      }
      if (req.method === 'POST' && pathname === '/api/admin/cloud-students/progress-batch') {
        const body = await readRequestBody(req);
        const ids = Array.isArray(body.user_ids) ? body.user_ids.map(String) : [];
        const [students, allExamAttempts] = await Promise.all([
          adminListStudents(),
          getAdminExamAttemptsReport(),
        ]);
        const targetSet = new Set(ids);
        const selected = (ids.length ? students.filter((s) => targetSet.has(s.id)) : students).slice();
        selected.sort((a, b) => {
          const cmpCls = String(a.class_name || '').localeCompare(String(b.class_name || ''), 'vi', { numeric: true });
          if (cmpCls !== 0) return cmpCls;
          return String(a.full_name || '').localeCompare(String(b.full_name || ''), 'vi');
        });
        const batchMap = await loadBatchStudentReportData(selected.map((s) => s.id));
        const items = selected.map((stu) => {
          const bundle = batchMap.get(stu.id) || { practice_results: [], activity_log: [] };
          const examAttempts = allExamAttempts.filter((a) => a.studentId === stu.id);
          return {
            profile: stu,
            activity_log: bundle.activity_log || [],
            practice_results: bundle.practice_results || [],
            exam_attempts: examAttempts,
          };
        });
        return sendJson(res, 200, { ok: true, items });
      }
      if (req.method === 'POST' && pathname === '/api/admin/cloud-students/create') {
        const body = await readRequestBody(req);
        const list = Array.isArray(body.students) ? body.students : [body];
        const results = [];
        for (const item of list) {
          const r = await registerStudent({
            fullName: item.full_name,
            className: item.class_name,
            password: item.password || '123456',
            approved: true,
          });
          results.push({ full_name: item.full_name, ok: r.ok, message: r.message || 'OK', profile: r.profile });
        }
        return sendJson(res, 200, { ok: true, results });
      }
      if (req.method === 'POST' && pathname === '/api/admin/cloud-students/action') {
        const body = await readRequestBody(req);
        const { action, user_id, full_name, class_name, new_password, allow_self_register } = body;
        if (action === 'set_self_register') {
          const updated = await setAllowSelfRegister(allow_self_register);
          return sendJson(res, 200, { ok: true, ...updated });
        }
        if (action === 'approve') await adminUpdateStudent(user_id, { approved: true });
        else if (action === 'lock') await adminUpdateStudent(user_id, { locked: true });
        else if (action === 'unlock') await adminUpdateStudent(user_id, { locked: false });
        else if (action === 'edit') await adminUpdateStudent(user_id, { full_name, class_name });
        else if (action === 'reset_password') {
          const r = await changeUserPassword(user_id, new_password || '123456');
          if (!r.ok) return sendJson(res, 400, r);
        } else if (action === 'delete') {
          await adminDeleteStudent(user_id);
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    // API: GET /api/config
    if (req.method === 'GET' && pathname === '/api/config') {
      return sendJson(res, 200, {
        knowledge: loadKnowledgeBase(),
        model: activeModel,
        keys_count: keys.length,
        gemini_configured: keys.length > 0,
      });
    }

    // API: POST /api/admin/login (Xác thực quản trị viên bảo mật)
    if (req.method === 'POST' && pathname === '/api/admin/login') {
      const body = await readRequestBody(req);
      const inputUser = String(body.username || '').trim();
      const inputPass = String(body.password || '');
      const expectedUser = process.env.ADMIN_USER || 'admin';
      const expectedHash = process.env.ADMIN_PASS_HASH || '83b9d1805dc2c2e57ac23906434636927feede7fb667dcb3831fa305618662c3';
      const inputHash = crypto.createHash('sha256').update(inputPass).digest('hex');

      if (inputUser === expectedUser && inputHash === expectedHash) {
        return sendJson(res, 200, { ok: true, message: 'Đăng nhập thành công' });
      }
      return sendJson(res, 401, { ok: false, message: 'Sai tên đăng nhập hoặc mật khẩu' });
    }

    // API: GET /api/students (Danh sách học sinh & quá trình học tập)
    if (req.method === 'GET' && pathname === '/api/students') {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      const list = readStudentsStore();
      return sendJson(res, 200, { students: list, total: list.length });
    }

    // API: POST /api/students/register (Đăng ký tài khoản học sinh mới: Họ tên + Lớp + Mật khẩu)
    if (req.method === 'POST' && pathname === '/api/students/register') {
      const body = await readRequestBody(req);
      const fullName = String(body.fullName || '').trim();
      const className = String(body.className || '').trim();
      const password = String(body.password || '');
      if (!fullName || !className || !password) {
        return sendJson(res, 400, { ok: false, message: 'Vui lòng nhập đầy đủ Họ tên, Lớp và Mật khẩu.' });
      }
      if (!isValidSchoolClass(className)) {
        return sendJson(res, 400, { ok: false, message: 'Tên lớp không hợp lệ. Chỉ chấp nhận lớp từ 6/1–6/17, 7/1–7/17, 8/1–8/17, 9/1–9/17.' });
      }

      const list = readStudentsStore();
      const existing = list.find(
        (s) => s.fullName.toLowerCase() === fullName.toLowerCase() && s.className.toLowerCase() === className.toLowerCase()
      );
      if (existing) {
        return sendJson(res, 409, { ok: false, message: 'Tài khoản này đã được đăng ký. Em hãy chuyển sang Đăng nhập nhé!' });
      }

      const now = new Date().toISOString();
      const passwordHash = crypto.createHash('sha256').update(password).digest('hex');
      const student = {
        id: 'hs_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        fullName,
        className,
        passwordHash,
        createdAt: now,
        lastActiveAt: now,
        stats: { questions: 0, gradedImages: 0, quizzesDone: 0, quizzesCorrect: 0 },
        activities: [],
      };
      list.unshift(student);
      writeStudentsStore(list);
      const { passwordHash: _, ...safeStudent } = student;
      return sendJson(res, 200, { ok: true, student: safeStudent });
    }

    // API: POST /api/students/login (Đăng nhập tài khoản học sinh đã đăng ký)
    if (req.method === 'POST' && pathname === '/api/students/login') {
      const body = await readRequestBody(req);
      const fullName = String(body.fullName || '').trim();
      const className = String(body.className || '').trim();
      const password = String(body.password || '');
      if (!fullName || !className || !password) {
        return sendJson(res, 400, { ok: false, message: 'Vui lòng nhập đầy đủ Họ tên, Lớp và Mật khẩu.' });
      }
      if (!isValidSchoolClass(className)) {
        return sendJson(res, 400, { ok: false, message: 'Tên lớp không hợp lệ. Chỉ chấp nhận lớp từ 6/1–6/17, 7/1–7/17, 8/1–8/17, 9/1–9/17.' });
      }

      const list = readStudentsStore();
      const student = list.find(
        (s) => s.fullName.toLowerCase() === fullName.toLowerCase() && s.className.toLowerCase() === className.toLowerCase()
      );
      if (!student) {
        return sendJson(res, 404, { ok: false, message: 'Tài khoản chưa được đăng ký. Em vui lòng Đăng ký trước khi đăng nhập!' });
      }

      const inputHash = crypto.createHash('sha256').update(password).digest('hex');
      if (student.passwordHash && student.passwordHash !== inputHash) {
        return sendJson(res, 401, { ok: false, message: 'Mật khẩu chưa đúng!' });
      }

      student.lastActiveAt = new Date().toISOString();
      writeStudentsStore(list);
      const { passwordHash: _, ...safeStudent } = student;
      return sendJson(res, 200, { ok: true, student: safeStudent });
    }

    // API: POST /api/students/activity (Ghi nhận quá trình học tập & tương tác)
    if (req.method === 'POST' && pathname === '/api/students/activity') {
      const body = await readRequestBody(req);
      const studentId = String(body.studentId || '');
      const fullName = String(body.fullName || '').trim();
      const className = String(body.className || '').trim();
      const type = String(body.type || 'interaction');
      const summary = String(body.summary || '').slice(0, 200);
      const isCorrect = body.isCorrect;

      const list = readStudentsStore();
      let student = list.find(
        (s) => s.id === studentId || (fullName && s.fullName.toLowerCase() === fullName.toLowerCase() && s.className.toLowerCase() === className.toLowerCase())
      );
      if (!student && fullName && className) {
        student = {
          id: studentId || 'hs_' + Date.now(),
          fullName,
          className,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
          stats: { questions: 0, gradedImages: 0, quizzesDone: 0, quizzesCorrect: 0 },
          activities: [],
        };
        list.unshift(student);
      }
      if (student) {
        student.lastActiveAt = new Date().toISOString();
        if (type === 'chat_question') student.stats.questions = (student.stats.questions || 0) + 1;
        if (type === 'grade_image') student.stats.gradedImages = (student.stats.gradedImages || 0) + 1;
        if (type === 'quiz_attempt') {
          student.stats.quizzesDone = (student.stats.quizzesDone || 0) + 1;
          if (isCorrect) student.stats.quizzesCorrect = (student.stats.quizzesCorrect || 0) + 1;
        }
        student.activities = student.activities || [];
        student.activities.unshift({
          type,
          summary,
          isCorrect: isCorrect ?? null,
          timestamp: new Date().toISOString(),
        });
        student.activities = student.activities.slice(0, 50);
        writeStudentsStore(list);
      }
      return sendJson(res, 200, { ok: true, student });
    }

    // Helper: xác định phạm vi khối lớp cho học sinh đã đăng nhập (không áp dụng cho khách & admin)
    // Khối lớp của một bài giảng / đề ôn: lấy từ trường grade; nếu trống thì đọc từ tên bài
    // ("Toán 9", "Lớp 8", "Khối 7"...). Không xác định được thì trả null (xem như dùng chung).
    function inferContentGrade(item) {
      const g = Number(item?.grade);
      if ([6, 7, 8, 9].includes(g)) return g;
      const txt = [item?.title, item?.summary, item?.description, item?.fileName].filter(Boolean).join(' ');
      const m = txt.match(/(?:Toán|Toan|Lớp|Lop|Khối|Khoi)[\s_\-]*([6-9])(?![0-9\/])/i);
      if (m) return Number(m[1]);
      // Thử đọc trong phần đầu nội dung HTML (tiêu đề trang, dòng giới thiệu)
      const head = String(item?.htmlContent || item?.content || '').slice(0, 4000).replace(/<[^>]+>/g, ' ');
      const m2 = head.match(/(?:Toán|Toan|Lớp|Lop|Khối|Khoi)[\s_\-]*([6-9])(?![0-9\/])/i);
      return m2 ? Number(m2[1]) : null;
    }
    // Học sinh khối G chỉ xem nội dung đúng khối G (cập nhật 13/12/2026 theo yêu cầu GV).
    function isContentVisibleForGrade(item, grade) {
      const cg = inferContentGrade(item);
      return !cg || cg === Number(grade);
    }

    function resolveStudentGradeScope(auth) {
      if (!auth || auth.profile?.role !== 'student') {
        return { restricted: false, grade: null, invalidClass: false };
      }
      const g = parseGradeFromClassName(auth.profile.class_name);
      if (!g) {
        return { restricted: true, grade: null, invalidClass: true };
      }
      return { restricted: true, grade: g, invalidClass: false };
    }

    // ==========================================
    // API HỎI ĐÁP CỘNG ĐỒNG THEO KHỐI (bổ sung 14/12/2026)
    // ==========================================
    if (pathname === '/api/community/messages' || pathname.startsWith('/api/community/') || pathname.startsWith('/api/admin/community/')) {
      try {
        const auth = await authenticateRequest(req);
        if (!auth) {
          return sendJson(res, 401, { ok: false, message: 'Em cần đăng nhập tài khoản học sinh để tham gia phòng hỏi đáp.' });
        }
        const isAdmin = auth.profile?.role === 'admin';
        const viewer = { userId: String(auth.userId || ''), role: isAdmin ? 'admin' : 'student' };
        const q = url.parse(req.url, true).query || {};

        // Xác định khối: học sinh luôn là khối của lớp mình; giáo viên chọn khối 6–9.
        const resolveCommunityGrade = (requested) => {
          if (isAdmin) {
            const g = Number(requested);
            return [6, 7, 8, 9].includes(g) ? g : null;
          }
          const scope = resolveStudentGradeScope(auth);
          return scope.grade || null;
        };
        const examLockedResponse = () => sendJson(res, 423, {
          ok: false,
          locked: true,
          message: 'Em đang làm bài kiểm tra nên phòng hỏi đáp tạm khóa. Nộp bài xong em quay lại nhé!',
        });

        if (pathname.startsWith('/api/admin/community/')) {
          if (!isAdmin) return sendJson(res, 403, { ok: false, message: 'Chỉ giáo viên mới có quyền này.' });
          const by = auth.profile?.full_name || auth.profile?.email || 'admin';

          if (req.method === 'PATCH' && pathname.startsWith('/api/admin/community/messages/')) {
            const id = decodeURIComponent(pathname.slice('/api/admin/community/messages/'.length)).trim();
            const body = await readRequestBody(req);
            const patch = {};
            if (body.hidden !== undefined) {
              patch.hidden = Boolean(body.hidden);
              patch.hidden_reason = patch.hidden ? String(body.reason || 'teacher').slice(0, 200) : '';
              patch.hidden_by = patch.hidden ? by : '';
              if (!patch.hidden) patch.reporters = [];
            }
            if (body.verified !== undefined) patch.verified = Boolean(body.verified);
            const updated = await updateCommunityMessage(id, patch);
            if (!updated) return sendJson(res, 404, { ok: false, message: 'Không tìm thấy tin nhắn.' });
            return sendJson(res, 200, { ok: true, message: presentCommunityMessage(updated, viewer) });
          }

          if (req.method === 'POST' && pathname === '/api/admin/community/mute') {
            const body = await readRequestBody(req);
            const userId = String(body.user_id || '').trim();
            if (!userId) return sendJson(res, 400, { ok: false, message: 'Thiếu học sinh cần khóa chat.' });
            const result = await setCommunityMute(userId, body.minutes, { reason: body.reason, by });
            return sendJson(res, 200, result);
          }
          return sendJson(res, 404, { ok: false, message: 'Không tìm thấy chức năng.' });
        }

        if (req.method === 'GET' && pathname === '/api/community/messages') {
          const grade = resolveCommunityGrade(q.grade);
          if (!grade) return sendJson(res, 400, { ok: false, message: isAdmin ? 'Chọn khối 6, 7, 8 hoặc 9.' : 'Tài khoản của em chưa có lớp hợp lệ, em báo thầy cô kiểm tra nhé.' });
          if (!isAdmin && (await getActiveExamAttemptForStudent(auth.userId))) return examLockedResponse();
          const list = await listCommunityMessages(grade, { includeHidden: isAdmin });
          const mute = isAdmin ? null : await getCommunityMute(auth.userId);
          return sendJson(res, 200, {
            ok: true,
            grade,
            muted_until: mute?.muted_until || null,
            messages: list.map((m) => presentCommunityMessage(m, viewer)),
          });
        }

        if (req.method === 'POST' && pathname === '/api/community/messages') {
          const body = await readRequestBody(req);
          const grade = resolveCommunityGrade(body.grade);
          if (!grade) return sendJson(res, 400, { ok: false, message: isAdmin ? 'Chọn khối 6, 7, 8 hoặc 9.' : 'Tài khoản của em chưa có lớp hợp lệ, em báo thầy cô kiểm tra nhé.' });
          if (!isAdmin) {
            if (await getActiveExamAttemptForStudent(auth.userId)) return examLockedResponse();
            const mute = await getCommunityMute(auth.userId);
            if (mute) {
              return sendJson(res, 403, { ok: false, muted_until: mute.muted_until, message: 'Thầy cô đang tạm khóa quyền gửi tin của em trong phòng hỏi đáp.' });
            }
          }
          const rlMin = await checkAndIncrementRateLimit(`community_m:${auth.userId}`, 5, 60 * 1000);
          const rlHour = rlMin.allowed ? await checkAndIncrementRateLimit(`community_h:${auth.userId}`, 60, 60 * 60 * 1000) : rlMin;
          if (!rlMin.allowed || !rlHour.allowed) {
            return sendJson(res, 429, { ok: false, message: 'Em gửi hơi nhanh, đợi một chút rồi gửi tiếp nhé.', retry_after: (rlMin.allowed ? rlHour : rlMin).retryAfterSeconds });
          }
          const img = validateCommunityImage(body.image);
          if (!img.ok) return sendJson(res, 400, { ok: false, message: img.message });
          const rawText = String(body.body || '').trim();
          const check = img.image && !rawText ? { ok: true, text: '' } : checkCommunityMessageText(rawText);
          if (!check.ok) return sendJson(res, 400, { ok: false, message: check.message });
          if (img.image && !isAdmin) {
            const rlImg = await checkAndIncrementRateLimit(`community_img:${auth.userId}`, 10, 60 * 60 * 1000);
            if (!rlImg.allowed) return sendJson(res, 429, { ok: false, message: 'Em đã gửi nhiều ảnh trong giờ này, thử lại sau nhé.' });
            const mod = await moderateCommunityImage(img.mimeType, img.base64);
            if (!mod.ok) {
              return sendJson(res, 400, { ok: false, message: 'Ảnh chưa phù hợp. Em chỉ chụp đề bài hoặc bài làm, không chụp khuôn mặt hay thông tin cá nhân nhé.' });
            }
          }
          let parentId = '';
          if (body.parent_id) {
            const parent = await getCommunityMessage(body.parent_id);
            if (!parent || parent.grade !== grade || parent.hidden) {
              return sendJson(res, 404, { ok: false, message: 'Câu hỏi này không còn trong phòng.' });
            }
            parentId = parent.parent_id || parent.id;
          }
          const created = await createCommunityMessage({
            grade,
            parent_id: parentId,
            author_id: auth.userId,
            author_name: auth.profile?.full_name || '',
            class_name: isAdmin ? '' : (auth.profile?.class_name || ''),
            author_role: isAdmin ? 'admin' : 'student',
            body: check.text,
            image_data: img.image || '',
          });
          return sendJson(res, 200, { ok: true, message: presentCommunityMessage(created, viewer) });
        }

        const imageMatch = pathname.match(/^\/api\/community\/messages\/([^/]+)\/image$/);
        if (req.method === 'GET' && imageMatch) {
          const msg = await getCommunityMessage(decodeURIComponent(imageMatch[1]));
          const grade = resolveCommunityGrade(msg?.grade);
          if (!msg || msg.grade !== grade || (msg.hidden && !isAdmin)) return sendJson(res, 404, { ok: false, message: 'Không tìm thấy ảnh.' });
          if (!isAdmin && (await getActiveExamAttemptForStudent(auth.userId))) return examLockedResponse();
          const image = await getCommunityImage(msg.id);
          return sendJson(res, 200, { ok: true, image });
        }

        const reportMatch = pathname.match(/^\/api\/community\/messages\/([^/]+)\/report$/);
        if (req.method === 'POST' && reportMatch) {
          const msg = await getCommunityMessage(decodeURIComponent(reportMatch[1]));
          const grade = resolveCommunityGrade(msg?.grade);
          if (!msg || msg.grade !== grade) return sendJson(res, 404, { ok: false, message: 'Không tìm thấy tin nhắn.' });
          if (msg.author_id === viewer.userId) return sendJson(res, 400, { ok: false, message: 'Em không thể báo cáo tin nhắn của chính mình.' });
          const rl = await checkAndIncrementRateLimit(`community_r:${auth.userId}`, 20, 60 * 60 * 1000);
          if (!rl.allowed) return sendJson(res, 429, { ok: false, message: 'Em đã báo cáo nhiều lần, thử lại sau nhé.' });
          if (!msg.reporters.includes(viewer.userId)) {
            const reporters = [...msg.reporters, viewer.userId];
            const patch = { reporters };
            if (reporters.length >= COMMUNITY_AUTO_HIDE_REPORTS && !msg.hidden) {
              patch.hidden = true;
              patch.hidden_reason = 'auto_reports';
              patch.hidden_by = 'system';
            }
            await updateCommunityMessage(msg.id, patch);
          }
          return sendJson(res, 200, { ok: true, message: 'Cảm ơn em! Thầy cô sẽ xem lại tin nhắn này.' });
        }

        return sendJson(res, 404, { ok: false, message: 'Không tìm thấy chức năng.' });
      } catch (err) {
        console.warn('[community]', err?.message || err);
        const errMsg = String(err?.message || err || '');
        const missingImageCol = /image_data|has_image/i.test(errMsg);
        const missingTable = !missingImageCol && /community_(messages|mutes)/i.test(errMsg);
        return sendJson(res, 500, {
          ok: false,
          message: missingImageCol
            ? 'Chức năng gửi ảnh chưa được bật trên máy chủ. Thầy cô cần chạy lệnh SQL bổ sung cột ảnh trên Supabase.'
            : missingTable
              ? 'Phòng hỏi đáp chưa được bật trên máy chủ (thiếu bảng dữ liệu). Thầy cô cần chạy lệnh tạo bảng trên Supabase.'
              : 'Phòng hỏi đáp đang gặp sự cố, em thử lại sau nhé.',
          detail: errMsg.slice(0, 240),
        });
      }
    }

    // API: GET /api/lectures (Danh sách Bài giảng Phần 1)
    if (req.method === 'GET' && pathname === '/api/lectures') {
      try {
        const auth = await authenticateRequest(req);
        const scope = resolveStudentGradeScope(auth);
        const parsedUrl = url.parse(req.url, true);
        const reqGrade = parsedUrl.query?.grade ? Number(parsedUrl.query.grade) : null;
        if (scope.restricted) {
          if (scope.invalidClass) {
            return sendJson(res, 200, { ok: true, lectures: [], require_class_update: true, storage: getContentStorageMode() });
          }
          if (reqGrade && reqGrade !== scope.grade) {
            return sendJson(res, 403, { ok: false, message: 'Nội dung này không thuộc khối lớp của em' });
          }
        }
        let lectures = await listLectures();
        const targetGrade = scope.restricted ? scope.grade : reqGrade;
        if (targetGrade) {
          lectures = lectures.filter((l) => isContentVisibleForGrade(l, targetGrade));
        }
        return sendJson(res, 200, { ok: true, lectures, storage: getContentStorageMode() });
      } catch (err) {
        return sendJson(res, 500, { ok: false, message: err.message });
      }
    }

    // API: GET /api/lectures/html/:id & GET /api/lectures/pres/:id (Trả HTML bài giảng cho iframe kèm ?lang=vi|en|bi)
    if (req.method === 'GET' && (pathname.startsWith('/api/lectures/html/') || pathname.startsWith('/api/lectures/pres/'))) {
      try {
        const isPres = pathname.startsWith('/api/lectures/pres/');
        const rawId = pathname.slice(isPres ? '/api/lectures/pres/'.length : '/api/lectures/html/'.length);
        const lecId = decodeURIComponent(rawId || '').trim();
        const lectures = await listLectures();
        const found = lectures.find((l) => String(l.id) === lecId);
        if (!found || !found.htmlContent) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Không tìm thấy bài giảng HTML.');
        }
        const baseHtml = isPres ? buildHtmlLecturePresentationHtml(found.htmlContent, 1) : String(found.htmlContent);
        const htmlBody = injectLectureTranslateBridge(baseHtml, found.grade);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        return res.end(htmlBody);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(err.message || 'Lỗi máy chủ');
      }
    }

    // API: POST /api/lectures (Quản trị viên đăng bài giảng mới)
    if (req.method === 'POST' && pathname === '/api/lectures') {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      try {
        const body = await readRequestBody(req);
        const r = await createLecture(body);
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, { ...r, storage: getContentStorageMode() });
      } catch (err) {
        return sendJson(res, 500, { ok: false, message: err.message });
      }
    }

    // API: POST /api/lectures/delete (Quản trị viên xóa bài giảng)
    if (req.method === 'POST' && pathname === '/api/lectures/delete') {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      try {
        const body = await readRequestBody(req);
        await deleteLecture(body.id);
        return sendJson(res, 200, { ok: true });
      } catch (err) {
        return sendJson(res, 500, { ok: false, message: err.message });
      }
    }

    // API: GET /api/practices (Danh sách đề tự luyện HTML mục 3)
    if (req.method === 'GET' && pathname === '/api/practices') {
      try {
        const auth = await authenticateRequest(req);
        const scope = resolveStudentGradeScope(auth);
        const parsedUrl = url.parse(req.url, true);
        const reqGrade = parsedUrl.query?.grade ? Number(parsedUrl.query.grade) : null;
        if (scope.restricted) {
          if (scope.invalidClass) {
            return sendJson(res, 200, { ok: true, practices: [], require_class_update: true, storage: getContentStorageMode() });
          }
          if (reqGrade && reqGrade !== scope.grade) {
            return sendJson(res, 403, { ok: false, message: 'Nội dung này không thuộc khối lớp của em' });
          }
        }
        let practices = await listPractices();
        const targetGrade = scope.restricted ? scope.grade : reqGrade;
        if (targetGrade) {
          practices = practices.filter((p) => isContentVisibleForGrade(p, targetGrade));
        }
        return sendJson(res, 200, { ok: true, practices, storage: getContentStorageMode() });
      } catch (err) {
        return sendJson(res, 500, { ok: false, message: err.message });
      }
    }

    // API: POST /api/practices (Quản trị viên tải lên đề HTML mới)
    if (req.method === 'POST' && pathname === '/api/practices') {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      try {
        const body = await readRequestBody(req);
        const r = await createPractice(body);
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, { ...r, storage: getContentStorageMode() });
      } catch (err) {
        return sendJson(res, 500, { ok: false, message: err.message });
      }
    }

    // API: POST /api/practices/delete (Quản trị viên xóa đề HTML)
    if (req.method === 'POST' && pathname === '/api/practices/delete') {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      try {
        const body = await readRequestBody(req);
        await deletePractice(body.id);
        return sendJson(res, 200, { ok: true });
      } catch (err) {
        return sendJson(res, 500, { ok: false, message: err.message });
      }
    }

    // API CHẾ ĐỘ LÀM BÀI KIỂM TRA CHỐNG GIAN LẬN
    if (req.method === 'GET' && pathname === '/api/exams') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const scope = resolveStudentGradeScope(auth);
      const parsedUrl = url.parse(req.url, true);
      const reqGrade = parsedUrl.query?.grade ? Number(parsedUrl.query.grade) : null;
      if (scope.restricted) {
        if (scope.invalidClass) {
          return sendJson(res, 200, { ok: true, exams: [], require_class_update: true });
        }
        if (reqGrade && reqGrade !== scope.grade) {
          return sendJson(res, 403, { ok: false, message: 'Nội dung này không thuộc khối lớp của em' });
        }
        return sendJson(res, 200, { ok: true, exams: await listExamsForClient(scope.grade, auth.profile?.class_name || '') });
      }
      return sendJson(res, 200, { ok: true, exams: await listExamsForClient(reqGrade) });
    }

    if (req.method === 'GET' && pathname === '/api/exams/active') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      return sendJson(res, 200, { ok: true, active: await getActiveExamAttemptForStudent(auth.userId) });
    }

    if (req.method === 'GET' && pathname === '/api/exams/my-attempts') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      return sendJson(res, 200, { ok: true, attempts: await getStudentSubmittedExamsSummary(auth.userId) });
    }

    if (req.method === 'POST' && pathname === '/api/exams/start') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const scope = resolveStudentGradeScope(auth);
      const body = await readRequestBody(req);
      const examMeta = await getExamMetaById(body.exam_id);
      if (scope.restricted && examMeta && (scope.invalidClass || Number(examMeta.grade) !== scope.grade)) {
        return sendJson(res, 403, { ok: false, message: 'Nội dung này không thuộc khối lớp của em' });
      }
      const studentId = auth.userId;
      const studentName = auth.profile?.full_name || '';
      const className = auth.profile?.class_name || '';
      const r = await startExamAttempt({ examId: body.exam_id, studentId, studentName, className });
      if (!r.ok) return sendJson(res, r.status || 400, r);
      return sendJson(res, 200, r);
    }

    if (req.method === 'POST' && pathname === '/api/exams/leave') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const body = await readRequestBody(req);
      const r = await recordExamLeave({ attemptId: body.attempt_id, studentId: auth.userId });
      if (!r.ok) return sendJson(res, r.status || 400, r);
      return sendJson(res, 200, r);
    }

    if (req.method === 'POST' && pathname === '/api/exams/confirm-answer') {
      const t0 = Date.now();
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const body = await readRequestBody(req);
      try {
        const r = await confirmExamAnswer({
          attemptId: body.attempt_id,
          studentId: auth.userId,
          questionId: body.question_id,
          answer: body.answer,
          targetIndex: body.target_index ?? null,
        });
        const dur = Date.now() - t0;
        if (!r.ok || dur > 3000) {
          recordExamApiLog({
            endpoint: pathname,
            studentId: auth.userId,
            studentName: auth.profile?.full_name || '',
            statusCode: r.ok ? 200 : (r.status || 400),
            durationMs: dur,
            message: r.ok ? `Xử lý chậm (${dur}ms)` : (r.message || 'Lỗi xác nhận đáp án'),
          });
        }
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      } catch (err) {
        const dur = Date.now() - t0;
        recordExamApiLog({
          endpoint: pathname,
          studentId: auth.userId,
          studentName: auth.profile?.full_name || '',
          statusCode: 500,
          durationMs: dur,
          message: err?.message || 'Lỗi máy chủ khi xác nhận đáp án',
        });
        return sendJson(res, 500, { ok: false, message: err?.message || 'Lỗi máy chủ khi xác nhận đáp án.' });
      }
    }

    if (req.method === 'POST' && pathname === '/api/exams/advance') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const body = await readRequestBody(req);
      const r = await advanceExamQuestion({
        attemptId: body.attempt_id,
        studentId: auth.userId,
        questionId: body.question_id,
        chosenOptionIndex: body.chosen_option_index,
        direction: body.direction || 'next',
        targetIndex: body.target_index ?? null,
      });
      if (!r.ok) return sendJson(res, r.status || 400, r);
      return sendJson(res, 200, r);
    }

    if (req.method === 'GET' && pathname === '/api/exams/review') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const attemptId = String(parsedUrl.query?.attempt_id || '').trim();
      const r = await getExamReviewAfterClose({
        attemptId,
        studentId: auth.userId,
      });
      if (!r.ok) return sendJson(res, r.status || 400, r);

      const wrongItems = (r.review || []).filter((it) => !it.isCorrect && !it.whyWrong);
      if (wrongItems.length > 0) {
        const whyCache = { ...(r.whyWrongCache || {}) };
        const gradeNum = Number(r.grade || 9);
        const apiKey = keys.length > 0 ? keys[0] : null;
        for (const it of wrongItems) {
          const fallbackWhy = it.chosenOption
            ? `Em đã chọn "${it.chosenOption}", chưa khớp với đáp án đúng "${it.correctOption}". Em hãy kiểm tra lại điều kiện đề bài và thực hiện lại các bước tính toán cẩn thận nhé.`
            : `Em chưa trả lời câu này. Đáp án đúng là "${it.correctOption}"${it.explanation ? ` (${it.explanation})` : ''}.`;
          if (apiKey) {
            try {
              const prompt = [
                buildScopeInstruction(gradeNum, 'vi'),
                `Học sinh làm sai câu hỏi Toán ${gradeNum} sau. Hãy giải thích ngắn gọn trong 2-3 câu: em đã nhầm ở đâu khi chọn "${it.chosenOption || 'bỏ trống'}" và cách làm đúng để ra "${it.correctOption}". Không bịa thông tin ngoài đề.`,
                `Đề bài: ${it.prompt}`,
                it.explanation ? `Lời giải giáo viên: ${it.explanation}` : '',
              ].filter(Boolean).join('\n');
              const aiWhy = await callGeminiChat({
                apiKey,
                grade: `Toán ${gradeNum}`,
                message: prompt,
              });
              whyCache[it.qId] = aiWhy && String(aiWhy).trim().length > 15 ? String(aiWhy).trim() : fallbackWhy;
            } catch {
              whyCache[it.qId] = fallbackWhy;
            }
          } else {
            whyCache[it.qId] = fallbackWhy;
          }
          it.whyWrong = whyCache[it.qId];
        }
        await saveAttemptWhyWrongCache({ attemptId, whyWrongCache: whyCache });
      }
      return sendJson(res, 200, r);
    }

    if (req.method === 'POST' && pathname === '/api/exams/submit') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const scope = resolveStudentGradeScope(auth);
      const body = await readRequestBody(req);
      const activeAtt = await getActiveExamAttemptForStudent(auth.userId);
      if (scope.restricted && activeAtt && (scope.invalidClass || Number(activeAtt.grade) !== scope.grade)) {
        return sendJson(res, 403, { ok: false, message: 'Nội dung này không thuộc khối lớp của em' });
      }
      const r = await submitExamAttempt({
        attemptId: body.attempt_id,
        studentId: auth.userId,
        answers: body.answers || {},
        autoSubmitted: Boolean(body.auto_submitted),
      });
      if (!r.ok) return sendJson(res, r.status || 400, r);
      return sendJson(res, 200, r);
    }

    // ===== Bảng xếp hạng lớp theo đề (Top 10 + hạng của em) =====
    if (req.method === 'GET' && pathname === '/api/exams/leaderboard') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const examId = String(parsedUrl.query?.exam_id || '').trim();
      if (!examId) return sendJson(res, 400, { ok: false, message: 'Thiếu mã đề.' });
      const isAdmin = auth.profile?.role === 'admin';
      const examMeta = await getExamMetaById(examId);
      if (!examMeta) return sendJson(res, 404, { ok: false, message: 'Không tìm thấy đề kiểm tra.' });
      let className = '';
      if (isAdmin) {
        className = String(parsedUrl.query?.class_name || '').trim();
      } else {
        const scope = resolveStudentGradeScope(auth);
        if (scope.restricted && (scope.invalidClass || Number(examMeta.grade) !== scope.grade)) {
          return sendJson(res, 403, { ok: false, message: 'Nội dung này không thuộc khối lớp của em' });
        }
        className = String(auth.profile?.class_name || '').trim();
      }
      const r = await getExamLeaderboard({ examId, className, studentId: isAdmin ? '' : auth.userId, topN: 10 });
      if (!r.ok) return sendJson(res, r.status || 400, r);
      return sendJson(res, 200, r);
    }

    // ===== AI nhận xét & lời khuyên riêng cho một bài làm =====
    if (req.method === 'POST' && pathname === '/api/exams/ai-advice') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const body = await readRequestBody(req);
      const attemptId = String(body.attempt_id || '').trim();
      const ctx = await getAttemptAiContext({ attemptId, studentId: auth.userId });
      if (!ctx.ok) return sendJson(res, ctx.status || 400, ctx);
      const cache = { ...(ctx.whyWrongCache || {}) };
      const adviceEn = String(body.lang || '') === 'en';
      const adviceKey = adviceEn ? '__advice_en' : '__advice';
      if (cache[adviceKey] && !body.refresh) return sendJson(res, 200, { ok: true, advice: cache[adviceKey], cached: true });
      const rl = await checkAndIncrementRateLimit(`exam_ai:${auth.userId}`, 40, 60 * 60 * 1000);
      if (!rl.allowed) return sendJson(res, 429, { ok: false, message: 'Em đã dùng AI nhiều quá, nghỉ một lát rồi thử lại nhé.' });
      const keysAi = getApiKeys();
      if (!keysAi.length) return sendJson(res, 503, { ok: false, message: 'Hệ thống AI đang bận, em thử lại sau nhé.' });
      const gradeNum = Number(ctx.grade || 9);
      const levelName = { nhan_biet: 'Nhận biết', thong_hieu: 'Thông hiểu', van_dung: 'Vận dụng' };
      const typeName = { mcq: 'Trắc nghiệm', true_false: 'Đúng/Sai', short_answer: 'Trả lời ngắn', essay: 'Tự luận' };
      const lines = (ctx.review || []).map((it, i) => `Câu ${i + 1} [${typeName[it.qType] || it.qType} · ${levelName[it.level] || it.level || ''}${it.lesson ? ` · ${it.lesson}` : ''}]: ${it.isCorrect ? 'ĐÚNG' : (it.chosenOption ? 'SAI' : 'BỎ TRỐNG')} — ${String(it.prompt || '').slice(0, 160)}`);
      const prompt = [
        buildScopeInstruction(gradeNum, 'vi'),
        `Học sinh lớp ${gradeNum} vừa làm bài "${ctx.examTitle}" được ${ctx.score10}/10 điểm. Kết quả từng câu:`,
        lines.join('\n'),
        '',
        'Hãy viết NHẬN XÉT & LỜI KHUYÊN ngắn gọn, ấm áp, xưng "thầy/cô" và gọi "em", gồm đúng 3 phần với tiêu đề in đậm:',
        '**1. Em đã làm tốt:** 1–2 câu, nêu cụ thể dạng bài/bài học em làm đúng.',
        '**2. Em cần chú ý:** 2–3 gạch đầu dòng, chỉ ra bài học hoặc mức độ em hay sai (dựa đúng dữ liệu trên, không bịa).',
        '**3. Kế hoạch ôn tập:** 3 gạch đầu dòng việc cụ thể em nên làm trong tuần này.',
        'Không quá 180 chữ. Công thức viết trong $...$. Không nêu điểm số của bạn khác.',
        adviceEn ? 'IMPORTANT: Write the whole feedback in clear, simple ENGLISH for a lower-secondary student, using the headings **1. What you did well:**, **2. What to watch out for:**, **3. Revision plan:**.' : '',
      ].filter(Boolean).join('\n');
      try {
        const out = await executeGeminiWithRotation({
          endpointName: '/api/exams/ai-advice',
          keys: keysAi,
          systemInstructionText: 'Bạn là giáo viên Toán THCS tận tâm, nhận xét bài kiểm tra cho học sinh.',
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.4, maxOutputTokens: 1200 },
        });
        const advice = String(out?.text || '').trim();
        if (!advice) throw new Error('AI không trả lời');
        cache[adviceKey] = advice;
        await saveAttemptWhyWrongCache({ attemptId, whyWrongCache: cache }).catch(() => {});
        return sendJson(res, 200, { ok: true, advice });
      } catch (err) {
        return sendJson(res, 502, { ok: false, message: 'AI đang bận, em thử lại sau ít phút nhé.' });
      }
    }

    // ===== AI giải thích chi tiết từng câu (gọi theo nhóm tối đa 5 câu) =====
    if (req.method === 'POST' && pathname === '/api/exams/ai-explain') {
      const auth = await requireAuth(req, res);
      if (!auth) return;
      const body = await readRequestBody(req);
      const attemptId = String(body.attempt_id || '').trim();
      const ctx = await getAttemptAiContext({ attemptId, studentId: auth.userId });
      if (!ctx.ok) return sendJson(res, ctx.status || 400, ctx);
      const wanted = Array.isArray(body.q_ids) ? body.q_ids.map(String).slice(0, 5) : [];
      const items = (ctx.review || []).filter((it) => wanted.includes(String(it.qId)));
      const cache = { ...(ctx.whyWrongCache || {}) };
      const explainEn = String(body.lang || '') === 'en';
      const exPrefix = explainEn ? '__ex_en_' : '__ex_';
      const explanations = {};
      const todo = [];
      for (const it of items) {
        const k = `${exPrefix}${it.qId}`;
        if (cache[k]) explanations[it.qId] = cache[k];
        else todo.push(it);
      }
      if (todo.length) {
        const rl = await checkAndIncrementRateLimit(`exam_ai:${auth.userId}`, 40, 60 * 60 * 1000);
        if (!rl.allowed) return sendJson(res, 429, { ok: false, message: 'Em đã dùng AI nhiều quá, nghỉ một lát rồi thử lại nhé.', explanations });
        const keysAi = getApiKeys();
        if (!keysAi.length) return sendJson(res, 503, { ok: false, message: 'Hệ thống AI đang bận, em thử lại sau nhé.', explanations });
        const gradeNum = Number(ctx.grade || 9);
        const blocks = todo.map((it) => [
          `### ${it.qId}`,
          `Đề: ${it.prompt}`,
          it.qType === 'true_false' ? `Đáp án đúng từng ý: ${it.correctOption}` : `Đáp án đúng: ${it.correctOption}`,
          it.chosenOption ? `Học sinh trả lời: ${it.chosenOption}` : 'Học sinh bỏ trống',
          it.explanation ? `Lời giải của giáo viên: ${it.explanation}` : '',
        ].filter(Boolean).join('\n')).join('\n\n');
        const prompt = [
          buildScopeInstruction(gradeNum, 'vi'),
          `Giải thích chi tiết các câu sau cho học sinh lớp ${gradeNum}. Với MỖI câu, bắt đầu bằng dòng "### <mã câu>" giữ nguyên mã, rồi trình bày lời giải từng bước ngắn gọn (tối đa 6 dòng), chỉ ra vì sao đáp án đúng; nếu học sinh sai thì nói rõ chỗ nhầm. Dùng đúng đáp án đã cho, không đổi đáp án. Công thức viết trong $...$.`,
          explainEn ? 'IMPORTANT: write every explanation in clear, simple ENGLISH (keep the "### <id>" lines unchanged).' : '',
          '',
          blocks,
        ].join('\n');
        try {
          const out = await executeGeminiWithRotation({
            endpointName: '/api/exams/ai-explain',
            keys: keysAi,
            systemInstructionText: 'Bạn là giáo viên Toán THCS giải thích lời giải rõ ràng, chính xác.',
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 4096 },
          });
          const text = String(out?.text || '');
          const parts = text.split(/^###\s*/m).map((x) => x.trim()).filter(Boolean);
          for (const part of parts) {
            const nl = part.indexOf('\n');
            const id = (nl >= 0 ? part.slice(0, nl) : part).trim().replace(/[*`:]/g, '').trim();
            const content = nl >= 0 ? part.slice(nl + 1).trim() : '';
            const match = todo.find((it) => String(it.qId) === id);
            if (match && content) {
              explanations[match.qId] = content;
              cache[`${exPrefix}${match.qId}`] = content;
            }
          }
          if (todo.length === 1 && !explanations[todo[0].qId] && text.trim()) {
            explanations[todo[0].qId] = text.trim();
            cache[`${exPrefix}${todo[0].qId}`] = text.trim();
          }
          await saveAttemptWhyWrongCache({ attemptId, whyWrongCache: cache }).catch(() => {});
        } catch (err) {
          return sendJson(res, 502, { ok: false, message: 'AI đang bận, em thử lại sau ít phút nhé.', explanations });
        }
      }
      return sendJson(res, 200, { ok: true, explanations });
    }

    // ===== Ngân hàng câu hỏi đã duyệt =====
    if (pathname === '/api/admin/question-bank' || pathname === '/api/admin/question-bank/delete') {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      try {
        if (req.method === 'GET' && pathname === '/api/admin/question-bank') {
          const grade = parsedUrl.query?.grade ? Number(parsedUrl.query.grade) : null;
          return sendJson(res, 200, { ok: true, items: await listQuestionBank({ grade }) });
        }
        if (req.method === 'POST' && pathname === '/api/admin/question-bank') {
          const body = await readRequestBody(req);
          const n = await addToQuestionBank({ grade: body.grade, questions: body.questions });
          return sendJson(res, 200, { ok: true, added: n });
        }
        if (req.method === 'POST' && pathname === '/api/admin/question-bank/delete') {
          const body = await readRequestBody(req);
          const n = await deleteFromQuestionBank(body.ids);
          return sendJson(res, 200, { ok: true, deleted: n });
        }
        return sendJson(res, 405, { ok: false, message: 'Phương thức không hỗ trợ.' });
      } catch (err) {
        return sendJson(res, 500, { ok: false, message: questionBankError(err) });
      }
    }

    if (req.method === 'GET' && pathname === '/api/admin/schema-check') {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      const report = await checkExamDatabaseSchema();
      return sendJson(res, 200, report);
    }

    if (pathname.startsWith('/api/admin/exams')) {
      const auth = await requireAdminAuth(req, res);
      if (!auth) return;
      // ===== Danh sách học sinh chưa nộp bài (để xuất Excel) =====
      if (req.method === 'GET' && pathname === '/api/admin/exams/not-submitted') {
        const examId = String(parsedUrl.query?.exam_id || '').trim();
        const students = await adminListStudents();
        const r = await buildNotSubmittedReport({ examId, students });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }

      // ===== AI soạn câu hỏi theo ma trận (mỗi lần gọi một dạng câu) =====
      if (req.method === 'POST' && pathname === '/api/admin/exams/ai-generate') {
        const body = await readRequestBody(req);
        const gradeNum = [6, 7, 8, 9].includes(Number(body.grade)) ? Number(body.grade) : 9;
        const qType = ['mcq', 'true_false', 'short_answer', 'essay'].includes(body.type) ? body.type : 'mcq';
        const counts = body.counts || {};
        const nb = Math.max(0, Math.min(20, Number(counts.nb) || 0));
        const th = Math.max(0, Math.min(20, Number(counts.th) || 0));
        const vd = Math.max(0, Math.min(20, Number(counts.vd) || 0));
        const totalQ = nb + th + vd;
        if (totalQ === 0) return sendJson(res, 400, { ok: false, message: 'Chưa nhập số câu cho dạng này.' });
        if (totalQ > 20) return sendJson(res, 400, { ok: false, message: 'Mỗi dạng tối đa 20 câu một lần.' });
        const lessons = (Array.isArray(body.lessons) ? body.lessons : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 30);
        if (!lessons.length) return sendJson(res, 400, { ok: false, message: 'Hãy chọn ít nhất 1 bài học.' });
        const note = String(body.note || '').slice(0, 600);
        const essayPoints = Math.max(0.25, Math.min(5, Number(body.essayPoints) || 1));
        const keysAi = getApiKeys();
        if (!keysAi.length) return sendJson(res, 503, { ok: false, message: 'Chưa cấu hình khóa AI trên máy chủ.' });
        const fmt = {
          mcq: 'Câu 1. <đề bài>\nA. <phương án>\nB. <phương án>\n*C. <phương án đúng có dấu * ở đầu>\nD. <phương án>\nBài: <tên bài học>\nMức độ: NB\nLời giải: <lời giải ngắn>',
          true_false: 'Câu 1 (Đúng/Sai). <đề dẫn>\na) <mệnh đề> (Đ)\nb) <mệnh đề> (S)\nc) <mệnh đề> (Đ)\nd) <mệnh đề> (S)\nBài: <tên bài học>\nMức độ: TH\nLời giải: <giải thích từng ý>',
          short_answer: 'Câu 1 (Trả lời ngắn). <đề bài có đáp số là một số>\nĐáp án: <số, dùng dấu phẩy thập phân, không đơn vị>\nBài: <tên bài học>\nMức độ: TH\nLời giải: <lời giải ngắn>',
          essay: `Câu 1 (Tự luận). <đề bài>\nĐiểm: ${String(essayPoints).replace('.', ',')}\nBài: <tên bài học>\nMức độ: VD\nHướng dẫn chấm: <các bước và điểm từng bước, mỗi bước một dòng>`,
        }[qType];
        const typeVi = { mcq: 'trắc nghiệm 4 phương án (1 đáp án đúng)', true_false: 'Đúng/Sai, mỗi câu 4 ý a–d', short_answer: 'trả lời ngắn (đáp số là một số)', essay: 'tự luận' }[qType];
        const prompt = [
          buildScopeInstruction(gradeNum, 'vi'),
          `Soạn ${totalQ} câu hỏi Toán ${gradeNum} (SGK Kết nối tri thức) dạng ${typeVi}, gồm: ${nb} câu Nhận biết (NB), ${th} câu Thông hiểu (TH), ${vd} câu Vận dụng (VD).`,
          `Chỉ dùng kiến thức trong các bài: ${lessons.join('; ')}. Chia đều các câu cho các bài.`,
          note ? `Yêu cầu thêm của giáo viên: ${note}` : '',
          'Yêu cầu bắt buộc:',
          '- Đúng kiến thức, đáp án chính xác (tự kiểm tra lại phép tính trước khi viết).',
          '- Công thức toán viết bằng LaTeX trong $...$ (ví dụ $\\sqrt{x}$, $\\dfrac{a}{b}$); số thập phân dùng dấu phẩy.',
          '- Phương án nhiễu là lỗi sai thường gặp của học sinh; không có hai phương án trùng nhau.',
          '- Có ít nhất 1 câu gắn với tình huống thực tế nếu bài học cho phép.',
          '- Viết đúng định dạng mẫu sau cho TỪNG câu, đánh số liên tiếp từ Câu 1, giữa các câu cách 1 dòng trống, KHÔNG viết thêm lời dẫn hay tiêu đề nào khác:',
          fmt,
        ].filter(Boolean).join('\n');
        try {
          let lastText = '';
          let parsed = { questions: [], errors: [] };
          for (let tryNo = 0; tryNo < 2; tryNo++) {
            const out = await executeGeminiWithRotation({
              endpointName: '/api/admin/exams/ai-generate',
              keys: keysAi,
              systemInstructionText: 'Bạn là giáo viên Toán THCS giàu kinh nghiệm ra đề kiểm tra theo Công văn 7991/BGDĐT-GDTrH.',
              contents: [{ role: 'user', parts: [{ text: tryNo === 0 ? prompt : `${prompt}\n\nLần trước định dạng chưa đúng hoặc thiếu câu. Hãy viết lại đủ ${totalQ} câu, đúng từng dòng của mẫu.` }] }],
              generationConfig: { temperature: 0.55, maxOutputTokens: 8192 },
            });
            lastText = String(out?.text || '').replace(/```[a-z]*\n?/gi, '').trim();
            parsed = parseExamText(lastText);
            const typed = (parsed.questions || []).filter((q) => (qType === 'mcq' ? (q.type === 'mcq' || q.type === 'static') : q.type === qType));
            if (typed.length >= totalQ && (parsed.errors || []).length === 0) break;
          }
          const errors = validateParsedQuestions(parsed.questions || []);
          return sendJson(res, 200, { ok: true, type: qType, text: lastText, questions: parsed.questions || [], errors });
        } catch (err) {
          return sendJson(res, 502, { ok: false, message: 'AI đang bận hoặc quá tải, thầy/cô thử lại sau ít phút.' });
        }
      }

      if (req.method === 'POST' && pathname === '/api/admin/exams/create') {
        try {
          const body = await readRequestBody(req);
          const r = await createExam(body);
          if (!r.ok) return sendJson(res, r.status || 400, r);
          return sendJson(res, 200, r);
        } catch (err) {
          return sendJson(res, err?.status || 500, {
            ok: false,
            code: err?.code,
            message: err?.message || 'Lỗi máy chủ khi tạo đề.',
            sql: err?.sql,
            missing: err?.missing,
          });
        }
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/update') {
        try {
          const body = await readRequestBody(req);
          const r = await updateExam(body);
          if (!r.ok) return sendJson(res, r.status || 400, r);
          return sendJson(res, 200, r);
        } catch (err) {
          return sendJson(res, err?.status || 500, {
            ok: false,
            code: err?.code,
            message: err?.message || 'Lỗi máy chủ khi cập nhật đề.',
            sql: err?.sql,
            missing: err?.missing,
          });
        }
      }
      if (req.method === 'GET' && pathname === '/api/admin/exams/detail') {
        const exam = await getAdminExamDetail(parsedUrl.query?.id);
        if (!exam) return sendJson(res, 404, { ok: false, message: 'Không tìm thấy đề kiểm tra.' });
        return sendJson(res, 200, { ok: true, exam });
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/delete') {
        const body = await readRequestBody(req);
        return sendJson(res, 200, await deleteExamById(body.id));
      }
      if (req.method === 'GET' && pathname === '/api/admin/exams/attempts') {
        return sendJson(res, 200, { ok: true, attempts: await getAdminExamAttemptsReport() });
      }
      if (req.method === 'GET' && pathname === '/api/admin/exams/api-logs') {
        return sendJson(res, 200, { ok: true, version: APP_VERSION, logs: getExamApiLogs() });
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/reopen-attempt') {
        const body = await readRequestBody(req);
        const r = await reopenExamAttempt({ attemptId: body.attempt_id });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/regrade') {
        const body = await readRequestBody(req);
        const r = await regradeExamAttempts(body.exam_id);
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/quick-action') {
        const body = await readRequestBody(req);
        const r = await quickExamScheduleAction({
          examId: body.exam_id,
          action: body.action,
          targetClass: body.target_class || '',
        });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'GET' && pathname === '/api/admin/exams/class-report') {
        const examId = String(parsedUrl.query?.exam_id || '').trim();
        const className = String(parsedUrl.query?.class_name || '').trim();
        const students = await adminListStudents();
        const r = await buildExamClassReport({ examId, className, students });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/save-comment') {
        const body = await readRequestBody(req);
        const r = await saveExamTeacherComment({
          examId: body.exam_id,
          studentId: body.student_id,
          comment: body.comment,
        });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'POST' && (pathname === '/api/admin/exams/ai-comment' || pathname === '/api/admin/exams/generate-comment')) {
        const body = await readRequestBody(req);
        const examId = String(body.exam_id || '').trim();
        const studentId = String(body.student_id || '').trim();
        const students = await adminListStudents();
        const report = await buildExamClassReport({ examId, className: '', students });
        if (!report.ok) return sendJson(res, report.status || 400, report);
        const st = report.studentReports.find((s) => s.studentId === studentId);
        if (!st) return sendJson(res, 404, { ok: false, message: 'Không tìm thấy học sinh trong danh sách đề.' });

        const grade = Number(report.exam?.grade || 9);
        const chaptersList = (CURRICULUM_DATA[grade]?.chapters || [])
          .map((c) => `Chương ${c.no}. ${c.vi} (${(c.lessons || []).slice(0, 4).join(', ')})`)
          .join('; ');

        let comment = '';
        if (!st.attempted) {
          comment = 'Chưa làm bài';
          await saveExamTeacherComment({ examId, studentId, comment });
          return sendJson(res, 200, { ok: true, comment, skippedAi: true });
        } else {
          const correctQs = (st.items || []).filter((it) => it.isCorrect).map((it) => `Câu ${it.qNumber}`);
          const wrongQs = (st.items || []).filter((it) => !it.isCorrect).map((it) => `Câu ${it.qNumber}: ${it.promptSummary}`);
          const fallback = [
            `Em ${st.fullName} đạt ${st.score10}/10 điểm (${st.score}/${st.total} câu đúng)${correctQs.length ? `, làm tốt các câu ${correctQs.join(', ')}` : ''}.`,
            wrongQs.length
              ? `Em còn sai ở ${wrongQs.slice(0, 3).map((w) => w.split(':')[0]).join(', ')}, cần đọc kỹ đề và kiểm tra lại bước biến đổi.`
              : `Em đã nắm vững kiến thức và làm chính xác toàn bộ các câu hỏi của đề.`,
            `Em hãy ôn tập thêm các bài liên quan trong SGK Kết nối tri thức Toán ${grade} (${(CURRICULUM_DATA[grade]?.chapters?.[0]?.vi || 'chương trình đang học')}).`,
            `Tiếp tục phát huy tinh thần tự học và rèn luyện thêm để đạt kết quả cao hơn nhé!`
          ].join(' ');

          const apiKey = body.api_key || (keys.length > 0 ? keys[0] : null);
          if (apiKey) {
            try {
              const prompt = [
                `Bạn là giáo viên Toán THCS. Hãy viết đúng 3-4 câu nhận xét bài kiểm tra cho học sinh ${st.fullName} (Lớp ${st.className}, Toán ${grade} - SGK Kết nối tri thức).`,
                `DỮ LIỆU BÀI LÀM THỰC TẾ (tuyệt đối KHÔNG bịa thông tin ngoài dữ liệu này):`,
                `- Đề: ${report.exam.title}; Điểm: ${st.score10}/10 (${st.score}/${st.total} câu đúng).`,
                `- Câu đúng: ${correctQs.length ? correctQs.join(', ') : 'Không có'}.`,
                `- Câu sai: ${wrongQs.length ? wrongQs.join(' | ') : 'Không có'}.`,
                `- Danh sách chương/bài SGK Kết nối tri thức Toán ${grade}: ${chaptersList}.`,
                `Yêu cầu: Nêu điểm mạnh, lỗi sai chính (nếu có), gợi ý kiến thức/bài/chương SGK Kết nối tri thức Toán ${grade} cần ôn lại, và lời động viên. Viết thành 1 đoạn văn 3-4 câu, xưng "Thầy/Cô" hoặc trung tính, không dùng markdown.`
              ].join('\n');
              const aiReply = await callGeminiChat({
                apiKey,
                grade: `Toán ${grade}`,
                message: prompt,
              });
              if (aiReply && String(aiReply).trim().length > 20) {
                comment = String(aiReply).trim();
              } else {
                comment = fallback;
              }
            } catch {
              comment = fallback;
            }
          } else {
            comment = fallback;
          }
        }
        await saveExamTeacherComment({ examId, studentId, comment });
        return sendJson(res, 200, { ok: true, comment });
      }
      if (req.method === 'GET' && pathname === '/api/admin/exams/essay-queue') {
        const examId = String(parsedUrl.query?.exam_id || '').trim();
        const lite = String(parsedUrl.query?.lite || '') === '1';
        const r = await getEssayGradingList(examId, { withImages: !lite });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'GET' && pathname === '/api/admin/exams/essay-attempt') {
        const r = await getEssayAttemptDetail({
          examId: String(parsedUrl.query?.exam_id || '').trim(),
          attemptId: String(parsedUrl.query?.attempt_id || '').trim(),
        });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/grade-essay-ai') {
        const body = await readRequestBody(req);
        const attemptId = String(body.attempt_id || '').trim();
        const qId = String(body.q_id || '').trim();
        const examId = String(body.exam_id || '').trim();
        const found = await getEssayItemForGrading({ examId, attemptId, qId });
        if (!found.ok) return sendJson(res, found.status || 400, found);
        const item = found.item;
        if (body.skip_if_graded && (item.status !== 'none')) {
          return sendJson(res, 200, { ok: true, skipped: true, status: item.status });
        }
        if (!item.images || !item.images.length) {
          const r = await saveEssayAiProposal({
            attemptId,
            qId,
            aiSuggestedScore: 0,
            aiSuggestedComment: 'Học sinh chưa tải ảnh bài làm tự luận (có thể là bài trắng).',
            aiSteps: [],
          });
          return sendJson(res, 200, { ok: true, noImage: true, ...r.essayGrade });
        }

        const maxPts = Number(item.maxPoints || 1);
        const gradeNum = Number(found.exam?.grade || 9);
        const apiKeys = body.api_key ? [body.api_key] : getApiKeys();
        if (!apiKeys.length) {
          return sendJson(res, 400, { ok: false, message: 'Chưa cấu hình Gemini API key để AI chấm tự luận.' });
        }
        try {
          const parts = [];
          const usedImages = item.images.slice(0, 4);
          usedImages.forEach((imgUrl, idx) => {
            const m = String(imgUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (m) {
              parts.push({ text: `Ảnh số ${idx} (image=${idx}):` });
              parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
            }
          });
          if (!parts.length) {
            return sendJson(res, 400, { ok: false, message: 'Ảnh bài làm không đọc được (không phải ảnh tải trực tiếp).' });
          }
          const promptText = [
            `Bạn là giáo viên Toán lớp ${gradeNum} (SGK Kết nối tri thức). Chỉ dùng kiến thức Toán lớp ${gradeNum} trở xuống.`,
            `Đề câu tự luận (tối đa ${maxPts} điểm): ${item.prompt}`,
            `Hướng dẫn chấm của giáo viên: ${item.gradingGuide || 'Chấm theo các bước hợp lý của học sinh, mỗi bước đúng 0,25 điểm.'}`,
            `Hãy đọc ảnh bài làm viết tay của học sinh, đối chiếu từng bước với hướng dẫn chấm. Nếu bài trắng hoặc không liên quan đến đề thì cho 0 điểm và nói rõ.`,
            `Với mỗi bước, cho biết điểm đạt được (bội của 0.25), bước đó đúng hay sai, và vị trí ước lượng của dòng đó trên ảnh: image là số thứ tự ảnh, y là vị trí theo chiều dọc từ 0 (mép trên) đến 1 (mép dưới), x là vị trí theo chiều ngang từ 0 đến 1 (thường đặt ở cuối dòng).`,
            `Tổng điểm các bước phải bằng suggestedScore và trong khoảng 0 đến ${maxPts}.`,
            `Chỉ trả về JSON, không thêm chữ khác: {"suggestedScore": <số>, "comment": "<nhận xét ngắn, chỉ rõ dòng sai nếu có>", "steps": [{"step": "<mô tả bước>", "points": <số>, "ok": true, "image": 0, "x": 0.85, "y": 0.2}]}`,
          ].join('\n');
          parts.push({ text: promptText });
          const essayDeadlineAt = Date.now() + 52000;
          const guarded = await runGradeScopeGuard({
            grade: `Toán ${gradeNum}`,
            question: item.prompt,
            endpoint: '/api/admin/exams/grade-essay-ai',
            allowRetry: () => essayDeadlineAt - Date.now() > 25000,
            generateFn: async (retryInstruction) => {
              return await executeGeminiWithRotation({
                endpointName: '/api/admin/exams/grade-essay-ai',
                keys: apiKeys,
                systemInstructionText: retryInstruction || `Chấm bài tự luận Toán lớp ${gradeNum} theo hướng dẫn chấm. Trả lời bằng JSON hợp lệ.`,
                contents: [{ role: 'user', parts }],
                generationConfig: { temperature: 0.2, maxOutputTokens: 3072 },
                timeoutMs: 40000,
                deadlineAt: essayDeadlineAt,
              });
            },
          });
          const rawText = String(guarded.text || '');
          let suggestedScore = 0;
          let comment = rawText.trim();
          let steps = [];
          const jsonMatch = rawText.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            try {
              const parsed = JSON.parse(jsonMatch[0]);
              if (Number.isFinite(Number(parsed.suggestedScore))) suggestedScore = Number(parsed.suggestedScore);
              if (parsed.comment) comment = String(parsed.comment).trim();
              if (Array.isArray(parsed.steps)) steps = parsed.steps;
            } catch {}
          }
          suggestedScore = Math.max(0, Math.min(maxPts, Math.round(suggestedScore * 4) / 4));
          const verified = applyLineVerificationToGrading({
            status: suggestedScore >= maxPts ? 'Đúng' : 'Cần kiểm tra',
            nhan_xet_chi_tiet: comment,
          });
          const finalComment = verified?.nhan_xet_chi_tiet || comment;
          const saved = await saveEssayAiProposal({
            attemptId,
            qId,
            aiSuggestedScore: suggestedScore,
            aiSuggestedComment: finalComment,
            aiSteps: steps,
          });
          return sendJson(res, 200, { ok: true, ...saved.essayGrade });
        } catch (err) {
          return sendJson(res, 500, { ok: false, message: err?.message || 'Lỗi khi AI đọc ảnh tự luận.' });
        }
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/essay-draft') {
        const body = await readRequestBody(req);
        const r = await saveEssayDraft({
          attemptId: String(body.attempt_id || ''),
          qId: String(body.q_id || ''),
          draftScore: body.score,
          draftComment: body.comment || '',
          blank: Boolean(body.blank),
          hideMarks: body.hide_marks === undefined ? undefined : Boolean(body.hide_marks),
          by: auth.profile?.full_name || 'admin',
        });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/confirm-essay') {
        const body = await readRequestBody(req);
        const r = await confirmEssayGrade({
          attemptId: body.attempt_id,
          qId: body.q_id,
          confirmedScore: body.confirmed_score,
          confirmedComment: body.confirmed_comment || '',
          confirmedBy: auth.profile?.full_name || 'admin',
          hideMarks: body.hide_marks === undefined ? undefined : Boolean(body.hide_marks),
        });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/essay-approve-bulk') {
        const body = await readRequestBody(req);
        const r = await approveEssayGradesBulk({
          examId: String(body.exam_id || ''),
          qId: String(body.q_id || ''),
          attemptIds: Array.isArray(body.attempt_ids) ? body.attempt_ids : null,
          by: auth.profile?.full_name || 'admin',
        });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
      if (req.method === 'POST' && pathname === '/api/admin/exams/essay-publish') {
        const body = await readRequestBody(req);
        const r = await publishEssayGrades({
          examId: String(body.exam_id || ''),
          attemptIds: Array.isArray(body.attempt_ids) ? body.attempt_ids : null,
          by: auth.profile?.full_name || 'admin',
        });
        if (!r.ok) return sendJson(res, r.status || 400, r);
        return sendJson(res, 200, r);
      }
    }

    // API: POST /api/grade (Chấm bài qua ảnh)
    if (req.method === 'POST' && (pathname === '/api/grade' || pathname === '/api/analyze')) {
      const body = await readRequestBody(req);
      const authGrade = await authenticateRequest(req);
      const rlGrade = await checkAndIncrementRateLimit(`grade:${authGrade ? authGrade.userId : getClientIp(req)}`, 20, 60_000);
      if (!rlGrade.allowed) {
        return sendJson(res, 429, {
          ok: false,
          error: 'RATE_LIMITED',
          message_vi: `Bạn gửi yêu cầu quá nhanh (tối đa 20 lượt/phút). Vui lòng chờ ${rlGrade.retryAfterSeconds} giây rồi thử lại.`,
        });
      }
      const sidGrade = authGrade?.userId || '';
      if (sidGrade && (await getActiveExamAttemptForStudent(sidGrade))) {
        return sendJson(res, 403, {
          ok: false,
          error: 'EXAM_IN_PROGRESS',
          message_vi: 'Em đang làm bài kiểm tra, Chấm nhanh & Gia sư tạm khóa cho đến khi em nộp bài!',
          message_en: 'Quick Grade & AI Tutor are locked while your exam is in progress!',
        });
      }

      // Thử gọi Gemini Multimodal API thực tế nếu có API Key và ảnh
      const effectiveKey = body.api_key || (keys.length > 0 ? keys[0] : null);
      if (effectiveKey && body.image) {
        try {
          const result = await callGeminiApi({
            imageBase64: body.image,
            mimeType: body.mime_type || 'image/png',
            studentNote: body.student_note || body.note,
            mode: body.mode || 'tutor',
            grade: body.grade || 'Toán 9',
            lang: body.lang || 'vi',
            teacherGender: body.teacher_gender || 'co',
            apiKey: body.api_key, // nếu body không có apiKey thì callGeminiApi tự xoay vòng keys
          });
          return sendJson(res, 200, { ...result, source: 'gemini_api' });
        } catch (geminiError) {
          const gMsg = String(geminiError?.message || '');
          const isTooHeavy = geminiError?.isTimeout || geminiError?.name === 'TimeoutError' || geminiError?.name === 'AbortError'
            || geminiError?.code === 'GRADE_JSON_INVALID' || /timeout|aborted|deadline/i.test(gMsg);
          const isQuota = geminiError?.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(gMsg);
          if (geminiError?.code === 'GRADE_JSON_INVALID') {
            recordGeminiError({ endpoint: '/api/grade', status: 'JSON_INVALID', keyIndex: null, message: gMsg.slice(0, 200) });
          }
          return sendJson(res, 503, {
            ok: false,
            error: 'GEMINI_UNAVAILABLE',
            reason: isTooHeavy && !isQuota ? 'IMAGE_TOO_HEAVY' : (isQuota ? 'QUOTA' : 'OTHER'),
            message_vi: isTooHeavy && !isQuota
              ? 'Ảnh có nhiều nội dung nên Thầy/Cô AI đọc chưa kịp. Em chụp gần và rõ, mỗi ảnh một bài (hoặc ghi "Câu a" vào ô nhập) rồi gửi lại nhé!'
              : (isQuota
                ? 'Thầy/Cô AI đang có nhiều bạn hỏi cùng lúc (hết lượt tạm thời), em thử lại sau ít phút nhé!'
                : 'Thầy/Cô AI đang bận, em thử lại sau ít phút nhé!'),
            message_en: isTooHeavy && !isQuota
              ? 'The photo has too much content for the AI teacher to read in time. Take a close, clear photo of one exercise at a time and send it again!'
              : 'The AI teacher is busy, please try again in a few minutes!',
            detail: gMsg,
            recent_errors: geminiErrorLogs.slice(0, 5),
          });
        }
      }

      // Không có API key hoặc thiếu ảnh
      recordGeminiError({ endpoint: '/api/grade', status: 'MISSING_KEY', keyIndex: null, message: 'Chưa cấu hình GEMINI_API_KEY trên server.' });
      return sendJson(res, 503, {
        ok: false,
        error: 'GEMINI_UNAVAILABLE',
        message_vi: 'Thầy/Cô AI đang bận, em thử lại sau ít phút nhé!',
        message_en: 'The AI teacher is busy, please try again in a few minutes!',
        detail: 'Chưa cấu hình GEMINI_API_KEY hoặc thiếu ảnh bài làm.',
        recent_errors: geminiErrorLogs.slice(0, 5),
      });
    }

    // API: POST /api/chat (Hỏi đáp tiếp theo ngữ cảnh)
    // API: POST /api/translate-batch (Dịch các đoạn chữ của bài giảng HTML sang tiếng Anh, có bộ nhớ đệm)
    if (req.method === 'POST' && pathname === '/api/translate-batch') {
      const body = await readRequestBody(req);
      const rlTr = await checkAndIncrementRateLimit(`tr:${getClientIp(req)}`, 40, 60_000);
      if (!rlTr.allowed) return sendJson(res, 429, { ok: false, message: 'Too many translation requests.' });
      const r = await translateTextsBatch({
        texts: Array.isArray(body.texts) ? body.texts : [],
        lang: body.lang === 'en' ? 'en' : 'en',
        grade: body.grade,
      });
      return sendJson(res, r.ok ? 200 : (r.status || 400), r);
    }

    if (req.method === 'POST' && pathname === '/api/chat') {
      const body = await readRequestBody(req);
      const authChat = await authenticateRequest(req);
      const rlChat = await checkAndIncrementRateLimit(`chat:${authChat ? authChat.userId : getClientIp(req)}`, 20, 60_000);
      if (!rlChat.allowed) {
        return sendJson(res, 429, {
          ok: false,
          error: 'RATE_LIMITED',
          message_vi: `Bạn gửi tin nhắn quá nhanh (tối đa 20 lượt/phút). Vui lòng chờ ${rlChat.retryAfterSeconds} giây rồi thử lại.`,
        });
      }
      const sidChat = authChat?.userId || '';
      if (sidChat && (await getActiveExamAttemptForStudent(sidChat))) {
        return sendJson(res, 403, {
          ok: false,
          error: 'EXAM_IN_PROGRESS',
          message_vi: 'Em đang làm bài kiểm tra, Thầy/Cô AI & Gia sư 3 mức tạm khóa cho đến khi em nộp bài!',
          message_en: 'AI Teacher & 3-level Tutor are locked while your exam is in progress!',
        });
      }
      const userMessage = String(body.message || '');
      if (userMessage.length > 2000) {
        return sendJson(res, 400, {
          ok: false,
          error: 'MESSAGE_TOO_LONG',
          message_vi: 'Tin nhắn vượt quá giới hạn 2.000 ký tự. Vui lòng rút ngắn câu hỏi.',
        });
      }
      const effectiveKey = body.api_key || (keys.length > 0 ? keys[0] : null);

      if (effectiveKey) {
        const chatOpts = {
          message: userMessage,
          history: body.history || [],
          context: body.context || {},
          grade: body.grade || 'Toán 9',
          lang: body.lang || 'vi',
          mode: body.mode || 'tutor',
          wrongAttempts: Number(body.wrong_attempts || 0),
          tutorHintCount: Number(body.tutor_hint_count || 0),
          forceVietnameseHint: Boolean(body.force_vi_hint),
          teacherGender: body.teacher_gender || 'co',
          apiKey: body.api_key,
        };

        if (body.stream) {
          const gradeCheck = detectRequiredGradeAndTopic({ text: userMessage, selectedGrade: chatOpts.grade });
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'Access-Control-Allow-Origin': '*',
          });
          res.write(': connected\n\n');
          try {
            let streamedText = '';
            const meta = await callGeminiChatStream(chatOpts, (delta) => {
              streamedText += delta;
              res.write(`data: ${JSON.stringify({ delta })}\n\n`);
            });
            const gNum = parseScopeGrade(chatOpts.grade);
            const guard1 = checkGradeViolation(gNum, streamedText, userMessage);
            if (!guard1.ok) {
              try {
                const { systemInstructionText, contents } = buildChatPromptPayload(chatOpts);
                const retryInstruction = buildRetryInstruction(gNum, guard1.violations);
                const glossaryRetry = buildOfficialGlossaryLine(
                  chatOpts.grade,
                  `${userMessage} ${streamedText}`,
                  chatOpts.lang
                );
                const retryRes = await executeGeminiWithRotation({
                  endpointName: '/api/chat',
                  keys: chatOpts.apiKey ? [chatOpts.apiKey] : keys,
                  systemInstructionText: `${systemInstructionText}${glossaryRetry}\n\n${retryInstruction}`,
                  contents,
                  generationConfig: { temperature: 0.35, maxOutputTokens: 8192 },
                });
                const guard2 = checkGradeViolation(gNum, retryRes.text, userMessage);
                let finalText = retryRes.text;
                if (!guard2.ok) {
                  finalText += `\n\n_Lưu ý: cách giải này có dùng kiến thức lớp trên_`;
                  const vNames = guard2.violations.map((v) => `${v.name} (lớp ${v.grade})`).join('; ');
                  recordGeminiError({
                    endpoint: '/api/chat',
                    status: 'GRADE_SCOPE_VIOLATION',
                    keyIndex: null,
                    message: `Lớp ${gNum} | Câu hỏi: ${String(userMessage || '').slice(0, 120)} | Vi phạm: ${vNames}`,
                  });
                }
                res.write(`data: ${JSON.stringify({ replaceText: finalText })}\n\n`);
              } catch {}
            }
            res.write(`data: ${JSON.stringify({
              done: true,
              finishReason: meta.finishReason,
              model: meta.model,
              usageMetadata: meta.usageMetadata,
              suggested_grade: gradeCheck.isHigher ? gradeCheck.requiredGrade : null,
              grade_notice: gradeCheck.isHigher ? gradeCheck.firstSentence : null,
              source: 'gemini_api',
            })}\n\n`);
            return res.end();
          } catch (err) {
            res.write(`data: ${JSON.stringify({ error: 'GEMINI_UNAVAILABLE', partial: Boolean(err.partialStreamed), message_vi: 'Thầy/Cô AI đang bận, em thử lại sau ít phút nhé!', message_en: 'The AI teacher is busy, please try again in a few minutes!', detail: err.message })}\n\n`);
            return res.end();
          }
        }

        try {
          const meta = await callGeminiChatWithMeta(chatOpts);
          return sendJson(res, 200, {
            reply: meta.text,
            finishReason: meta.finishReason,
            model: meta.model,
            usageMetadata: meta.usageMetadata,
            suggested_grade: meta.gradeCheck?.isHigher ? meta.gradeCheck.requiredGrade : null,
            grade_notice: meta.gradeCheck?.isHigher ? meta.gradeCheck.firstSentence : null,
            source: 'gemini_api',
          });
        } catch (err) {
          return sendJson(res, 503, {
            ok: false,
            error: 'GEMINI_UNAVAILABLE',
            message_vi: 'Thầy/Cô AI đang bận, em thử lại sau ít phút nhé!',
            message_en: 'The AI teacher is busy, please try again in a few minutes!',
            detail: err.message,
            recent_errors: geminiErrorLogs.slice(0, 5),
          });
        }
      }

      recordGeminiError({ endpoint: '/api/chat', status: 'MISSING_KEY', keyIndex: null, message: 'Chưa cấu hình GEMINI_API_KEY trên server.' });
      return sendJson(res, 503, {
        ok: false,
        error: 'GEMINI_UNAVAILABLE',
        message_vi: 'Thầy/Cô AI đang bận, em thử lại sau ít phút nhé!',
        message_en: 'The AI teacher is busy, please try again in a few minutes!',
        detail: 'Chưa cấu hình GEMINI_API_KEY trên server.',
        recent_errors: geminiErrorLogs.slice(0, 5),
      });
    }

    // PHỤC VỤ STATIC FILES CHO FRONTEND (hỗ trợ cả thư mục gốc và public/)
    let filePath = path.join(__dirname, pathname === '/' ? 'index.html' : pathname);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      const publicPath = path.join(__dirname, 'public', pathname);
      if (fs.existsSync(publicPath) && !fs.statSync(publicPath).isDirectory()) {
        filePath = publicPath;
      } else {
        filePath = path.join(__dirname, 'index.html');
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = fs.readFileSync(filePath);

    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  } catch (serverError) {
    console.error('[Server Error]', serverError);
    sendJson(res, 500, { error: 'Internal Server Error', message: serverError.message });
  }
}

export const server = http.createServer(handleRequest);

// Chỉ start server khi file được chạy trực tiếp
if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  server.listen(PORT, () => {
    const keys = getApiKeys();
    console.log(`[Trợ Giảng AI Backend] Server running at http://localhost:${PORT}`);
    console.log(`[Config] Model: ${getActiveModel()} | Gemini Keys Active: ${keys.length} keys`);
  });
}

export default server;
