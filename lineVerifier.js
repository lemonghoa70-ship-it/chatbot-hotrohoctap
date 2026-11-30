import { create, all } from 'mathjs';

const math = create(all, {});
const TOLERANCE = 1e-9;
const BUILTIN_NAMES = new Set(['sqrt', 'abs', 'nthRoot', 'sin', 'cos', 'tan', 'log', 'exp', 'pi', 'e', 'i']);
const SAMPLE_CANDIDATES = [2.37, 3.81, 5.19, 7.43, 1.73, 4.61, 6.29, 9.13, 11.27, 13.51];

/**
 * Convert a single LaTeX math string into a math.js-compatible expression.
 */
export function latexToMathJs(rawLatex) {
  if (!rawLatex || typeof rawLatex !== 'string') return '';
  let s = rawLatex.trim();
  // Strip outer $...$ or $$...$$
  s = s.replace(/^\$\$|\$\$$/g, '').replace(/^\$|\$$/g, '').trim();
  // Strip leading step labels like "Dòng 1:", "Bước 2:", "1)", "Ta có:"
  s = s.replace(/^(?:dòng|bước|step|line)\s*\d*\s*[:.\-)]?\s*/i, '');
  s = s.replace(/^(?:ta có|suy ra|vậy|do đó)\s*[:,\-]?\s*/i, '');
  // If equation/assignment like "A = <expr>" or "<lhs> = <rhs>", take the rightmost expression after '='
  if (s.includes('=')) {
    const parts = s.split('=').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) s = parts[parts.length - 1];
  }
  if (!s) return '';

  // Normalize unicode operators and spacing commands
  s = s
    .replace(/\\left|\\right/g, '')
    .replace(/\\,|\\;|\\:|\\!|\\quad|\\qquad/g, ' ')
    .replace(/[−–—]/g, '-')
    .replace(/[×·]|\\times|\\cdot/g, '*')
    .replace(/[÷]|\\div/g, '/')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3');

  // Convert \left|...\right| or |...| to abs(...)
  s = s.replace(/\|([^|]+)\|/g, 'abs($1)');

  // Iteratively convert \frac{a}{b} (and \dfrac, \tfrac) from innermost to outermost
  const fracRe = /\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/;
  let guard = 0;
  while (fracRe.test(s) && guard < 20) {
    s = s.replace(fracRe, '(($1)/($2))');
    guard += 1;
  }

  // Convert \sqrt[n]{x} and \sqrt{x}
  const nthRootRe = /\\sqrt\[([^\[\]]+)\]\{([^{}]+)\}/;
  guard = 0;
  while (nthRootRe.test(s) && guard < 20) {
    s = s.replace(nthRootRe, 'nthRoot(($2),($1))');
    guard += 1;
  }
  const sqrtRe = /\\sqrt\{([^{}]+)\}/;
  guard = 0;
  while (sqrtRe.test(s) && guard < 20) {
    s = s.replace(sqrtRe, 'sqrt($1)');
    guard += 1;
  }

  // Convert remaining LaTeX braces ^{...} -> ^(...) and {...} -> (...)
  s = s.replace(/\^\{([^{}]+)\}/g, '^($1)');
  s = s.replace(/\{([^{}]+)\}/g, '($1)');
  s = s.replace(/\\pi\b/g, 'pi');

  // Remove any leftover unknown backslash commands like \text{...}
  s = s.replace(/\\text\(([^()]*)\)/g, '').replace(/\\[a-zA-Z]+/g, '').trim();
  if (!s) return '';

  // Insert implicit multiplication: 2x -> 2*x, 2( -> 2*(, )( -> )*(, )x -> )*x
  s = s
    .replace(/(\d)\s*([a-zA-Z(])/g, '$1*$2')
    .replace(/\)\s*([a-zA-Z0-9(])/g, ')*$1')
    .replace(/\b([a-zA-Z])\s*\(/g, (m, v) => (BUILTIN_NAMES.has(v) ? m : `${v}*(`));

  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Extract candidate math lines from OCR summary text.
 */
export function extractLatexLines(ocrText) {
  if (!ocrText || typeof ocrText !== 'string') return [];
  const rawLines = ocrText
    .replace(/\r\n/g, '\n')
    .split(/\n|(?<=[^\\]);/)
    .map((l) => l.trim())
    .filter(Boolean);

  const result = [];
  for (const line of rawLines) {
    // Skip pure prose lines without any digits/operators/LaTeX
    if (!/[0-9=+\-*/^]|\\frac|\\sqrt/.test(line)) continue;
    // If a line contains multiple '=' chained like "A = 2+3 = 5", split into steps
    const eqParts = line.split('=').map((p) => p.trim()).filter(Boolean);
    if (eqParts.length >= 3) {
      for (let i = 1; i < eqParts.length; i++) {
        result.push(eqParts[i]);
      }
    } else {
      result.push(line);
    }
  }
  return result;
}

function formatNum(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  const rounded = Math.round(val * 1e9) / 1e9;
  return Number.isInteger(rounded) ? String(rounded) : String(Number(rounded.toFixed(6)));
}

function collectVariables(parsedNodes) {
  const vars = new Set();
  for (const node of parsedNodes) {
    if (!node) continue;
    node.traverse((n, path, parent) => {
      if (n.isSymbolNode && !BUILTIN_NAMES.has(n.name)) {
        if (parent && parent.isFunctionNode && path === 'fn') return;
        vars.add(n.name);
      }
    });
  }
  return [...vars];
}

function evalWithScope(compiled, scope) {
  const val = compiled.evaluate(scope);
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof val === 'object' && typeof val.re === 'number' && Math.abs(val.im || 0) < 1e-12 && Number.isFinite(val.re)) {
    return val.re;
  }
  return null;
}

/**
 * Verify an array of LaTeX/math step strings line by line using math.js.
 */
export function verifyExpressionLines(rawLines) {
  const lines = Array.isArray(rawLines) ? rawLines.filter((l) => String(l || '').trim()) : [];
  if (lines.length < 2) {
    return {
      status: 'UNVERIFIED',
      summary: 'Chưa kiểm chứng tự động (cần ít nhất 2 dòng biểu thức).',
      firstErrorLine: null,
      firstErrorText: null,
      lines: lines.map((raw, idx) => ({ lineNumber: idx + 1, raw, mathExpr: latexToMathJs(raw), numericValue: '—', ok: null, note: 'Chưa kiểm chứng' })),
    };
  }

  const parsedEntries = lines.map((raw, idx) => {
    const mathExpr = latexToMathJs(raw);
    if (!mathExpr) return { lineNumber: idx + 1, raw, mathExpr: '', compiled: null, node: null };
    try {
      const node = math.parse(mathExpr);
      const compiled = node.compile();
      return { lineNumber: idx + 1, raw, mathExpr, compiled, node };
    } catch {
      return { lineNumber: idx + 1, raw, mathExpr, compiled: null, node: null };
    }
  });

  const validEntries = parsedEntries.filter((e) => e.compiled !== null);
  if (validEntries.length < 2) {
    return {
      status: 'UNVERIFIED',
      summary: 'Chưa kiểm chứng tự động (không chuyển được sang biểu thức số).',
      firstErrorLine: null,
      firstErrorText: null,
      lines: parsedEntries.map((e) => ({ lineNumber: e.lineNumber, raw: e.raw, mathExpr: e.mathExpr, numericValue: '—', ok: null, note: 'Không phân tích được' })),
    };
  }

  const vars = collectVariables(validEntries.map((e) => e.node));
  const scopes = [];

  if (vars.length === 0) {
    scopes.push({});
  } else {
    // Pick 3 valid random-like points satisfying domain conditions across all valid lines
    for (let attempt = 0; attempt < 40 && scopes.length < 3; attempt++) {
      const scope = {};
      vars.forEach((v, vi) => {
        const base = SAMPLE_CANDIDATES[(attempt + vi * 3) % SAMPLE_CANDIDATES.length];
        scope[v] = Number((base + (attempt > 9 ? (attempt * 0.13) : 0)).toFixed(2));
      });
      const allValid = validEntries.every((e) => {
        try { return evalWithScope(e.compiled, scope) !== null; } catch { return false; }
      });
      if (allValid) scopes.push(scope);
    }
    if (scopes.length < 1) {
      return {
        status: 'UNVERIFIED',
        summary: 'Chưa kiểm chứng tự động (không tìm được giá trị thỏa ĐKXĐ).',
        firstErrorLine: null,
        firstErrorText: null,
        lines: parsedEntries.map((e) => ({ lineNumber: e.lineNumber, raw: e.raw, mathExpr: e.mathExpr, numericValue: '—', ok: null, note: 'Ngoài ĐKXĐ' })),
      };
    }
  }

  const verifiedRows = [];
  let prevValues = null;
  let firstErrorLine = null;
  let firstErrorText = null;
  let prevValueStr = null;
  let currValueStr = null;
  let evaluatedCount = 0;

  for (const entry of parsedEntries) {
    if (!entry.compiled) {
      verifiedRows.push({
        lineNumber: entry.lineNumber,
        raw: entry.raw,
        mathExpr: entry.mathExpr,
        numericValue: '—',
        ok: null,
        note: 'Chưa kiểm chứng',
      });
      continue;
    }

    const vals = [];
    let evalOk = true;
    for (const sc of scopes) {
      try {
        const v = evalWithScope(entry.compiled, sc);
        if (v === null) { evalOk = false; break; }
        vals.push(v);
      } catch {
        evalOk = false;
        break;
      }
    }

    if (!evalOk || vals.length === 0) {
      verifiedRows.push({
        lineNumber: entry.lineNumber,
        raw: entry.raw,
        mathExpr: entry.mathExpr,
        numericValue: '—',
        ok: null,
        note: 'Lỗi tính giá trị',
      });
      continue;
    }

    evaluatedCount += 1;
    const displayVal = vals.length === 1 ? formatNum(vals[0]) : vals.map(formatNum).join(' ; ');

    if (prevValues === null) {
      prevValues = vals;
      verifiedRows.push({
        lineNumber: entry.lineNumber,
        raw: entry.raw,
        mathExpr: entry.mathExpr,
        numericValue: displayVal,
        ok: true,
        note: 'Biểu thức ban đầu',
      });
      continue;
    }

    const matchesPrev = vals.every((v, idx) => Math.abs(v - prevValues[idx]) <= TOLERANCE);
    if (matchesPrev) {
      verifiedRows.push({
        lineNumber: entry.lineNumber,
        raw: entry.raw,
        mathExpr: entry.mathExpr,
        numericValue: displayVal,
        ok: true,
        note: 'Đúng',
      });
    } else {
      if (firstErrorLine === null) {
        firstErrorLine = entry.lineNumber;
        firstErrorText = entry.raw;
        prevValueStr = prevValues.length === 1 ? formatNum(prevValues[0]) : prevValues.map(formatNum).join(' ; ');
        currValueStr = displayVal;
      }
      verifiedRows.push({
        lineNumber: entry.lineNumber,
        raw: entry.raw,
        mathExpr: entry.mathExpr,
        numericValue: displayVal,
        ok: false,
        note: 'Bước sai (lệch giá trị)',
      });
    }
    prevValues = vals;
  }

  if (evaluatedCount < 2) {
    return {
      status: 'UNVERIFIED',
      summary: 'Chưa kiểm chứng tự động.',
      firstErrorLine: null,
      firstErrorText: null,
      lines: verifiedRows,
    };
  }

  if (firstErrorLine !== null) {
    return {
      status: 'VERIFIED_ERROR',
      summary: `Phát hiện bước sai ở Dòng ${firstErrorLine} (${currValueStr} ≠ ${prevValueStr}).`,
      firstErrorLine,
      firstErrorText,
      prevValue: prevValueStr,
      currValue: currValueStr,
      lines: verifiedRows,
    };
  }

  return {
    status: 'VERIFIED_CORRECT',
    summary: 'Các bước biến đổi đúng (đã kiểm chứng bằng giá trị số).',
    firstErrorLine: null,
    firstErrorText: null,
    lines: verifiedRows,
  };
}

/**
 * Override AI grading verdict when line-by-line math.js verifier reaches a conclusive result.
 */
export function applyLineVerificationToGrading(gradingResult, explicitLines = null) {
  const lines = Array.isArray(explicitLines) && explicitLines.length
    ? explicitLines
    : extractLatexLines(gradingResult?.ocr_summary || '');
  const verification = verifyExpressionLines(lines);
  const out = { ...gradingResult, verification };

  if (verification.status === 'VERIFIED_ERROR') {
    out.first_error_step = `Dòng ${verification.firstErrorLine}: ${verification.firstErrorText}`;
    const aiReason = String(gradingResult?.error_reason || '').trim();
    const verifierNote = `Bộ kiểm tra từng dòng (math.js) xác định bước sai tại Dòng ${verification.firstErrorLine} (giá trị ${verification.currValue} ≠ ${verification.prevValue}).`;
    out.error_reason = aiReason && !/không có lỗi/i.test(aiReason)
      ? `${verifierNote} ${aiReason}`
      : verifierNote;
  } else if (verification.status === 'VERIFIED_CORRECT') {
    out.first_error_step = 'Không có lỗi (các bước biến đổi đúng)';
    out.error_reason = 'Bộ kiểm tra từng dòng (math.js) đã đối chiếu giá trị số qua tất cả các bước và xác nhận các bước biến đổi đúng.';
  }

  return out;
}
