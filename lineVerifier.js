import { create, all } from 'mathjs';

const math = create(all, {});
const TOLERANCE = 1e-9;
const BUILTIN_NAMES = new Set(['sqrt', 'abs', 'nthRoot', 'sin', 'cos', 'tan', 'log', 'exp', 'pi', 'e', 'i']);
const SAMPLE_CANDIDATES = [2.37, 3.81, 5.19, 7.43, 1.73, 4.61, 6.29, 9.13, 11.27, 13.51];
const HANDWRITING_CHECK_NOTE = 'Em kiểm tra lại dòng app đọc được có đúng với bài viết của em không (app có thể đọc nhầm chữ viết tay).';

/**
 * Convert literal "\n" sequences from OCR JSON into real newlines without breaking LaTeX commands like \neq.
 */
export function normalizeOcrNewlines(text) {
  return String(text || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n(?!(?:eq|ewline|abla|u|ot|i|leq|geq|mid|shortmid|parallel|sim|cong|subset|subseteq|vdash|models)\b)/g, '\n');
}

/**
 * Nhãn hiển thị của một dòng: ưu tiên nhãn chính OCR ghi ("Dòng 3", "Line 3", "Đề bài"),
 * để khớp với cách đánh số học sinh nhìn thấy ở khung "Bài làm đã đọc".
 */
export function labelForOcrLine(raw, idx) {
  const s = String(raw || '').normalize('NFC').trim();
  const m = s.match(/^(?:dòng|line|bước|step)\s*(\d+)/i);
  if (m) return `Dòng ${m[1]}`;
  if (/^(?:đề(?:\s*bài)?|problem|exercise|bài\s*\d*\s*:)/i.test(s)) return 'Đề bài';
  return idx === 0 ? 'Dòng 0 (Đề)' : `Dòng ${idx}`;
}

function stripStepPrefix(raw) {
  let s = String(raw || '').normalize('NFC').trim();
  s = s.replace(/^(?:đề(?:\s*bài)?|dòng|bước|step|line|problem|solution|bài(?:\s*làm)?|câu|lời\s*giải|giải)\s*\d*\s*[:.\-=)]?\s*/i, '');
  // Nhãn chữ trước dấu ":" (vd "Ta có:", "We have:") không phải vế trái phương trình
  s = s.replace(/^[^=:$\\]{1,30}:\s*(?=.*=)/, '');
  // Bỏ dấu xuống dòng LaTeX "\\" ở cuối dòng OCR
  s = s.replace(/(?:\s*\\\\)+\s*$/, '');
  s = s.replace(/^(?:ta có|suy ra|vậy|do đó)\s*[:,\-]?\s*/i, '');
  // Lời dẫn của đề: "Rút gọn biểu thức ...", "Tính ...", "Simplify the expression ..."
  s = s.replace(/^(?:hãy\s+)?(?:rút\s*gọn|tính(?:\s*giá\s*trị)?|thu\s*gọn|simplify|calculate|compute|evaluate)(?:\s+(?:biểu\s*thức|the\s+expression))?\s*[:,]?\s*/i, '');
  s = s.replace(/\*\*/g, '').replace(/\$\$/g, '').replace(/\$/g, '').trim();
  return s;
}

/**
 * Detect whether a problem is an equation / inequality / system (not expression simplification).
 */
export function isEquationOrInequalityProblem(rawLines) {
  for (const raw of rawLines) {
    const s = stripStepPrefix(raw);
    if (!s) continue;
    // Inequality, system of equations, or relation symbols
    if (/[<>≤≥≠]|\\le|\\ge|\\neq|\\begin\{cases\}/.test(s)) return true;
    if (s.includes('=')) {
      const parts = s.split('=').map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        const lhs = parts[0];
        // Expression assignment like "A = ..." or "P = ..." is allowed;
        // anything else with variables on LHS (e.g. "3(x-2) = 12", "x - 2 = 4", "x = 6") is an equation!
        const isSingleExprLabel = /^[A-Z][a-z0-9_']*$/.test(lhs);
        if (!isSingleExprLabel && /[a-zA-Z]/.test(lhs)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Convert a single LaTeX or Unicode math string into a math.js-compatible expression.
 */
export function latexToMathJs(rawLatex) {
  if (!rawLatex || typeof rawLatex !== 'string') return '';
  let s = stripStepPrefix(rawLatex);
  if (s.includes('=')) {
    const parts = s.split('=').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 1) s = parts[parts.length - 1]; // cả dòng bắt đầu bằng "= ..."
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

  // Convert |...| to abs(...)
  s = s.replace(/\|([^|]+)\|/g, 'abs($1)');

  // \sqrt5, \sqrt 7 (không ngoặc) -> \sqrt{5}
  s = s.replace(/\\sqrt\s*([0-9]+(?:\.[0-9]+)?|[a-zA-Z])(?![a-zA-Z{])/g, '\\sqrt{$1}');

  // Chuyển \frac, \sqrt[n], \sqrt XEN KẼ từ trong ra ngoài cho tới khi ổn định
  // (trước đây \frac{5}{\sqrt{5}-2} bị đổi sai thành 5*(sqrt(5)-2))
  const fracRe = /\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/;
  const nthRootRe = /\\sqrt\[([^\[\]]+)\]\{([^{}]+)\}/;
  const sqrtRe = /\\sqrt\{([^{}]+)\}/;
  let guard = 0;
  let changed = true;
  while (changed && guard < 60) {
    changed = false;
    guard += 1;
    if (nthRootRe.test(s)) { s = s.replace(nthRootRe, 'nthRoot(($2),($1))'); changed = true; continue; }
    if (sqrtRe.test(s)) { s = s.replace(sqrtRe, 'sqrt($1)'); changed = true; continue; }
    if (fracRe.test(s)) { s = s.replace(fracRe, '(($1)/($2))'); changed = true; continue; }
  }
  if (/\\(?:d|t)?frac|\\sqrt/.test(s)) return '';

  // Convert Unicode √(...) and √number / √var (e.g. √2, √(3+5), 4√3)
  s = s.replace(/√\s*\(/g, 'sqrt(');
  s = s.replace(/√\s*([0-9]+(?:\.[0-9]+)?|[a-zA-Z])/g, 'sqrt($1)');

  // Convert remaining LaTeX braces ^{...} -> ^(...) and {...} -> (...)
  s = s.replace(/\^\{([^{}]+)\}/g, '^($1)');
  s = s.replace(/\{([^{}]+)\}/g, '($1)');
  s = s.replace(/\\pi\b/g, 'pi');

  // Remove any leftover unknown backslash commands like \text{...}
  s = s.replace(/\\text\(([^()]*)\)/g, '').replace(/\\[a-zA-Z]+/g, '').trim();
  if (!s) return '';

  // Insert implicit multiplication: 2x -> 2*x, 4sqrt(3) -> 4*sqrt(3), 2( -> 2*(, )( -> )*(, )x -> )*x
  s = s
    .replace(/(\d)\s*([a-zA-Z(])/g, '$1*$2')
    .replace(/\)\s*([a-zA-Z0-9(])/g, ')*$1')
    .replace(/\b([a-zA-Z])\s*\(/g, (m, v) => (BUILTIN_NAMES.has(v) ? m : `${v}*(`));

  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Split OCR text into separate problems (by "Câu ...", "Bài ...", or numbered headings).
 */
// Tách theo dấu ";" chỉ khi nằm ngoài công thức $...$ và ngoài ngoặc, để không cắt toạ độ (x;y)=(1;-2)
export function splitTopLevelSemicolons(line) {
  const out = [];
  let buf = '';
  let depth = 0;
  let inMath = false;
  const str = String(line || '');
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '$' && str[i - 1] !== '\\') inMath = !inMath;
    else if (!inMath && (ch === '(' || ch === '[' || ch === '{')) depth++;
    else if (!inMath && (ch === ')' || ch === ']' || ch === '}')) depth = Math.max(0, depth - 1);
    if (ch === ';' && !inMath && depth === 0 && str[i - 1] !== '\\') {
      if (buf.trim()) out.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

export function splitOcrIntoProblems(ocrText) {
  if (!ocrText || typeof ocrText !== 'string') return [];
  const rawLines = normalizeOcrNewlines(ocrText)
    .replace(/\r\n/g, '\n')
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const problems = [];
  let current = { label: 'Bài làm', lines: [] };
  const headerRe = /^(?:câu|bài)\s*\d+\s*[:.\-)]?\s*(.*)$/i;
  const numHeaderRe = /^(\d+)[.)]\s+(.+)$/;

  for (const line of rawLines) {
    const hm = line.match(headerRe);
    if (hm) {
      if (current.lines.length > 0) problems.push(current);
      const tag = line.match(/^(?:câu|bài)\s*\d+/i)[0];
      current = { label: tag, lines: [] };
      const rest = hm[1].trim();
      if (rest && /[0-9=+\-*/^√]|\\frac|\\sqrt/.test(rest)) {
        current.lines.push(rest);
      }
      continue;
    }
    const nm = line.match(numHeaderRe);
    if (nm && !/^dòng|^bước/i.test(line)) {
      if (current.lines.length > 0) problems.push(current);
      current = { label: `Bài ${nm[1]}`, lines: [nm[2].trim()] };
      continue;
    }
    if (/[0-9=+\-*/^√]|\\frac|\\sqrt/.test(line)) {
      current.lines.push(line);
    }
  }
  if (current.lines.length > 0) problems.push(current);

  // Split semicolon-separated steps inside a single problem if needed
  return problems.map((p) => {
    const expanded = [];
    for (const l of p.lines) {
      const semis = splitTopLevelSemicolons(l);
      expanded.push(...semis);
    }
    return { label: p.label, lines: expanded };
  });
}

export function extractLatexLines(ocrText) {
  const probs = splitOcrIntoProblems(ocrText);
  return probs.flatMap((p) => p.lines);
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
 * Verify a single problem's lines (Line 0 = đề bài, Line 1..N = các bước biến đổi).
 */
export function verifyExpressionLines(rawLines, problemLabel = '') {
  const lines = Array.isArray(rawLines) ? rawLines.filter((l) => String(l || '').trim()) : [];
  if (lines.length < 2) {
    return {
      problemLabel,
      status: 'UNVERIFIED',
      summary: 'Chưa kiểm chứng tự động (cần ít nhất đề bài và 1 bước giải).',
      firstErrorLine: null,
      firstErrorText: null,
      lines: lines.map((raw, idx) => ({
        problemLabel,
        lineNumber: idx,
        lineLabel: labelForOcrLine(raw, idx),
        raw,
        mathExpr: latexToMathJs(raw),
        numericValue: '—',
        ok: null,
        note: 'Chưa kiểm chứng',
      })),
    };
  }

  if (isEquationOrInequalityProblem(lines)) {
    return {
      problemLabel,
      status: 'UNVERIFIED',
      summary: 'Chưa kiểm chứng tự động (dạng giải phương trình / bất phương trình / hệ phương trình).',
      firstErrorLine: null,
      firstErrorText: null,
      lines: lines.map((raw, idx) => ({
        problemLabel,
        lineNumber: idx,
        lineLabel: labelForOcrLine(raw, idx),
        raw,
        mathExpr: latexToMathJs(raw),
        numericValue: '—',
        ok: null,
        note: 'Dạng phương trình',
      })),
    };
  }

  const parsedEntries = lines.map((raw, idx) => {
    const mathExpr = latexToMathJs(raw);
    const lineLabel = labelForOcrLine(raw, idx);
    if (!mathExpr) return { problemLabel, lineNumber: idx, lineLabel, raw, mathExpr: '', compiled: null, node: null };
    try {
      const node = math.parse(mathExpr);
      const compiled = node.compile();
      return { problemLabel, lineNumber: idx, lineLabel, raw, mathExpr, compiled, node };
    } catch {
      return { problemLabel, lineNumber: idx, lineLabel, raw, mathExpr, compiled: null, node: null };
    }
  });

  const validEntries = parsedEntries.filter((e) => e.compiled !== null);
  if (validEntries.length < 2) {
    return {
      problemLabel,
      status: 'UNVERIFIED',
      summary: 'Chưa kiểm chứng tự động (không chuyển được sang biểu thức số).',
      firstErrorLine: null,
      firstErrorText: null,
      lines: parsedEntries.map((e) => ({
        problemLabel: e.problemLabel,
        lineNumber: e.lineNumber,
        lineLabel: e.lineLabel,
        raw: e.raw,
        mathExpr: e.mathExpr,
        numericValue: '—',
        ok: null,
        note: 'Không phân tích được',
      })),
    };
  }

  const vars = collectVariables(validEntries.map((e) => e.node));
  const scopes = [];

  if (vars.length === 0) {
    scopes.push({});
  } else {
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
        problemLabel,
        status: 'UNVERIFIED',
        summary: 'Chưa kiểm chứng tự động (không tìm được giá trị thỏa ĐKXĐ).',
        firstErrorLine: null,
        firstErrorText: null,
        lines: parsedEntries.map((e) => ({
          problemLabel: e.problemLabel,
          lineNumber: e.lineNumber,
          lineLabel: e.lineLabel,
          raw: e.raw,
          mathExpr: e.mathExpr,
          numericValue: '—',
          ok: null,
          note: 'Ngoài ĐKXĐ',
        })),
      };
    }
  }

  const verifiedRows = [];
  let prevValues = null;
  let firstErrorLine = null;
  let firstErrorLabel = null;
  let firstErrorText = null;
  let prevValueStr = null;
  let currValueStr = null;
  let evaluatedCount = 0;

  for (const entry of parsedEntries) {
    if (!entry.compiled) {
      verifiedRows.push({
        problemLabel: entry.problemLabel,
        lineNumber: entry.lineNumber,
        lineLabel: entry.lineLabel,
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
        problemLabel: entry.problemLabel,
        lineNumber: entry.lineNumber,
        lineLabel: entry.lineLabel,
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
        problemLabel: entry.problemLabel,
        lineNumber: entry.lineNumber,
        lineLabel: entry.lineLabel,
        raw: entry.raw,
        mathExpr: entry.mathExpr,
        numericValue: displayVal,
        ok: true,
        note: 'Đề bài',
      });
      continue;
    }

    const matchesPrev = vals.every((v, idx) => Math.abs(v - prevValues[idx]) <= TOLERANCE);
    if (matchesPrev) {
      verifiedRows.push({
        problemLabel: entry.problemLabel,
        lineNumber: entry.lineNumber,
        lineLabel: entry.lineLabel,
        raw: entry.raw,
        mathExpr: entry.mathExpr,
        numericValue: displayVal,
        ok: true,
        note: 'Đúng',
      });
    } else {
      if (firstErrorLine === null) {
        firstErrorLine = entry.lineNumber;
        firstErrorLabel = entry.lineLabel;
        firstErrorText = entry.raw;
        prevValueStr = prevValues.length === 1 ? formatNum(prevValues[0]) : prevValues.map(formatNum).join(' ; ');
        currValueStr = displayVal;
      }
      verifiedRows.push({
        problemLabel: entry.problemLabel,
        lineNumber: entry.lineNumber,
        lineLabel: entry.lineLabel,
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
      problemLabel,
      status: 'UNVERIFIED',
      summary: 'Chưa kiểm chứng tự động.',
      firstErrorLine: null,
      firstErrorText: null,
      lines: verifiedRows,
    };
  }

  if (firstErrorLine !== null) {
    return {
      problemLabel,
      status: 'VERIFIED_ERROR',
      summary: `Phát hiện bước sai ở ${firstErrorLabel || ('Dòng ' + firstErrorLine)} (${currValueStr} ≠ ${prevValueStr}). ${HANDWRITING_CHECK_NOTE}`,
      firstErrorLine,
      firstErrorText,
      prevValue: prevValueStr,
      currValue: currValueStr,
      lines: verifiedRows,
    };
  }

  return {
    problemLabel,
    status: 'VERIFIED_CORRECT',
    summary: 'Các bước biến đổi đúng (đã kiểm chứng bằng giá trị số).',
    firstErrorLine: null,
    firstErrorText: null,
    lines: verifiedRows,
  };
}

/**
 * Verify multiple problems independently and combine results cleanly.
 */
export function verifyOcrText(ocrText) {
  const problems = splitOcrIntoProblems(ocrText);
  if (problems.length <= 1) {
    const p = problems[0] || { label: '', lines: [] };
    const single = verifyExpressionLines(p.lines, p.label);
    return { ...single, problems: [single] };
  }

  const results = problems.map((p) => verifyExpressionLines(p.lines, p.label));
  const allLines = results.flatMap((r) => r.lines);
  const firstErr = results.find((r) => r.status === 'VERIFIED_ERROR');
  if (firstErr) {
    return {
      status: 'VERIFIED_ERROR',
      summary: `${firstErr.problemLabel}: ${firstErr.summary}`,
      firstErrorLine: firstErr.firstErrorLine,
      firstErrorText: firstErr.firstErrorText,
      firstErrorProblem: firstErr.problemLabel,
      prevValue: firstErr.prevValue,
      currValue: firstErr.currValue,
      lines: allLines,
      problems: results,
    };
  }
  const hasVerifiedCorrect = results.some((r) => r.status === 'VERIFIED_CORRECT');
  const allCorrect = results.every((r) => r.status === 'VERIFIED_CORRECT');
  if (allCorrect) {
    return {
      status: 'VERIFIED_CORRECT',
      summary: 'Các bước biến đổi đúng (đã kiểm chứng bằng giá trị số).',
      firstErrorLine: null,
      firstErrorText: null,
      lines: allLines,
      problems: results,
    };
  }
  return {
    status: 'UNVERIFIED',
    summary: hasVerifiedCorrect
      ? 'Một số bài đã kiểm chứng đúng; các bài còn lại chưa kiểm chứng tự động.'
      : 'Chưa kiểm chứng tự động.',
    firstErrorLine: null,
    firstErrorText: null,
    lines: allLines,
    problems: results,
  };
}

/**
 * Override AI grading verdict when line-by-line math.js verifier reaches a conclusive result.
 */
export function applyLineVerificationToGrading(gradingResult, explicitLines = null) {
  const normalizedOcr = normalizeOcrNewlines(gradingResult?.ocr_summary || '');
  const verification = Array.isArray(explicitLines) && explicitLines.length
    ? (() => { const s = verifyExpressionLines(explicitLines); return { ...s, problems: [s] }; })()
    : verifyOcrText(normalizedOcr);
  const out = { ...gradingResult, ocr_summary: normalizedOcr, verification };

  const isProblemOnly =
    (!explicitLines && verification.lines.length <= 1) ||
    /chưa trình bày bước giải|chưa có bước giải|chỉ có đề bài/i.test(String(gradingResult?.first_error_step || ''));

  if (isProblemOnly) {
    out.problem_only = true;
    out.good_points = [];
    out.first_error_step = 'Em chưa trình bày bước giải nào';
    out.error_reason = '';
    if (!out.hint_level_1) {
      out.hint_level_1 = 'Em hãy đọc kỹ đề bài, xác định dạng toán và thử viết bước biến đổi đầu tiên nhé!';
    }
    verification.status = 'UNVERIFIED';
    verification.summary = 'Chưa kiểm chứng tự động (ảnh chỉ có đề bài).';
    return out;
  }

  if (verification.status === 'VERIFIED_ERROR') {
    const prefix = verification.firstErrorProblem ? `${verification.firstErrorProblem} – ` : '';
    out.first_error_step = `${prefix}Dòng ${verification.firstErrorLine}: ${verification.firstErrorText}`;
    const aiReason = String(gradingResult?.error_reason || '').trim();
    const verifierNote = `Bộ kiểm tra từng dòng (math.js) xác định bước sai tại ${prefix}Dòng ${verification.firstErrorLine} (giá trị ${verification.currValue} ≠ ${verification.prevValue}). ${HANDWRITING_CHECK_NOTE}`;
    out.error_reason = aiReason && !/không có lỗi/i.test(aiReason)
      ? `${verifierNote} ${aiReason}`
      : verifierNote;
  } else if (verification.status === 'VERIFIED_CORRECT') {
    out.first_error_step = 'Không có lỗi (các bước biến đổi đúng)';
    out.error_reason = 'Bộ kiểm tra từng dòng (math.js) đã đối chiếu giá trị số qua tất cả các bước và xác nhận các bước biến đổi đúng.';
  }

  return out;
}
