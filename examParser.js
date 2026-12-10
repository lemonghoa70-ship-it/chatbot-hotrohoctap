/**
 * Bộ phân tích đề kiểm tra từ văn bản, Word (.docx) và Excel (.xlsx)
 * Hỗ trợ 4 dạng câu hỏi:
 *  1. Trắc nghiệm 4 phương án (đánh dấu * trước phương án đúng)
 *  2. Đúng/Sai: Câu X (Đúng/Sai). ... + a) ... (Đ) / b) ... (S)
 *  3. Trả lời ngắn: Câu X (Trả lời ngắn). ... + Đáp án: 2,5
 *  4. Tham số: Câu X (Tham số). ... {s} ... {p} ... Nghiệm từ -5 đến 5.
 */

import * as XLSXModule from 'xlsx';

const XLSX = XLSXModule?.CFB ? XLSXModule : (XLSXModule?.default || XLSXModule);

export const SAMPLE_EXAM_TEXT = `Câu 1. Giải phương trình $x^2 - 5x + 6 = 0$. Nghiệm của phương trình là:
A. $x = -2$ hoặc $x = -3$
B. $x = 1$ hoặc $x = 6$
*C. $x = 2$ hoặc $x = 3$
D. $x = -1$ hoặc $x = 6$
Lời giải: Phân tích $(x - 2)(x - 3) = 0 \\Rightarrow x = 2$ hoặc $x = 3$.

Câu 2 (Đúng/Sai). Cho hàm số $y = 2x - 4$. Các khẳng định sau đúng hay sai?
a) Đồ thị hàm số cắt trục tung tại điểm $(0; -4)$. (Đ)
b) Hàm số nghịch biến trên $\\mathbb{R}$. (S)
c) Đồ thị đi qua điểm $A(2; 0)$. (Đ)
d) Hệ số góc của đường thẳng là $-4$. (S)

Câu 3 (Trả lời ngắn). Tìm giá trị của $x$ thỏa mãn $2x - 5 = 0$.
Đáp án: 2,5
Lời giải: $2x = 5 \\Rightarrow x = 2,5$.

Câu 4 (Tham số). Giải phương trình $x^2 - {s}x + {p} = 0$. Nghiệm từ -5 đến 5.`;

export const SAMPLE_EXCEL_ROWS = [
  ['Loại câu', 'Nội dung', 'A', 'B', 'C', 'D', 'Đáp án', 'Lời giải', 'Bài', 'Mức độ'],
  ['Trắc nghiệm', 'Nghiệm của phương trình $x^2 - 5x + 6 = 0$ là:', '$x=-2; x=-3$', '$x=1; x=6$', '$x=2; x=3$', '$x=-1; x=6$', 'C', 'Phân tích $(x-2)(x-3)=0$.', 'Bài 19. Phương trình bậc hai một ẩn', 'NB'],
  ['Đúng/Sai', 'Cho hàm số $y = 2x - 4$. Các khẳng định sau:', 'Cắt trục tung tại $(0; -4)$', 'Nghịch biến trên $\\mathbb{R}$', 'Đi qua điểm $A(2; 0)$', 'Hệ số góc bằng $-4$', 'Đ, S, Đ, S', 'Hệ số góc $a = 2 > 0$ nên đồng biến.', 'Bài 28. Hàm số bậc nhất và đồ thị của hàm số bậc nhất', 'TH'],
  ['Trả lời ngắn', 'Tìm $x$ biết $2x - 5 = 0$.', '', '', '', '', '2,5', '$x = 5/2 = 2,5$.', 'Bài 25. Phương trình bậc nhất một ẩn', 'TH'],
  ['Tham số', 'Giải phương trình $x^2 - {s}x + {p} = 0$', '', '', '', '', '-5..5', 'Sinh nghiệm nguyên ngẫu nhiên theo mã đề.', 'Bài 19. Phương trình bậc hai một ẩn', 'VD'],
];

export function getDefaultQuestionLevel(qType) {
  if (qType === 'true_false' || qType === 'short_answer') return 'thong_hieu';
  if (qType === 'essay') return 'van_dung';
  return 'nhan_biet';
}

export function normalizeQuestionLevel(rawLevel, qType = 'static') {
  const raw = String(rawLevel || '').trim();
  if (!raw) return getDefaultQuestionLevel(qType);
  const clean = raw
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim();
  if (clean === 'nb' || clean === 'nhan_biet' || clean === 'nhan biet' || clean === 'recognition') {
    return 'nhan_biet';
  }
  if (clean === 'th' || clean === 'thong_hieu' || clean === 'thong hieu' || clean === 'understanding') {
    return 'thong_hieu';
  }
  if (
    clean === 'vd' ||
    clean === 'vdc' ||
    clean === 'van_dung' ||
    clean === 'van dung' ||
    clean === 'van dung cao' ||
    clean === 'van_dung_cao' ||
    clean === 'application'
  ) {
    return 'van_dung';
  }
  return getDefaultQuestionLevel(qType);
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Làm sạch mã SVG: loại bỏ <script>, foreignObject, iframe, thuộc tính sự kiện on*, liên kết ngoài.
 */
export function sanitizeSvg(svgRaw) {
  const raw = String(svgRaw || '').trim();
  const match = raw.match(/<svg\b[\s\S]*?<\/svg>/i);
  if (!match) return '';
  let svg = match[0];
  svg = svg
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<(?:iframe|object|embed)\b[\s\S]*?<\/(?:iframe|object|embed)>/gi, '')
    .replace(/<(?:iframe|object|embed|script)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:https?:|\/\/|javascript:|data:text\/html)[^"]*"|'\s*(?:https?:|\/\/|javascript:|data:text\/html)[^']*')/gi, '')
    .replace(/<\/?a\b[^>]*>/gi, '')
    .replace(/url\(\s*['"]?\s*(?:https?:|\/\/|javascript:)[^)]*\)/gi, 'none');
  return svg;
}

function uint8ToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function guessImageMime(target, bytes) {
  const lower = String(target || '').toLowerCase();
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.png')) return 'image/png';
  if (bytes && bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  }
  return 'image/png';
}

function parseDocxImageRels(cfb) {
  const relEntry = XLSX.CFB.find(cfb, '/word/_rels/document.xml.rels') || XLSX.CFB.find(cfb, 'word/_rels/document.xml.rels');
  const map = new Map();
  if (!relEntry || !relEntry.content) return map;
  const relXml = new TextDecoder('utf-8').decode(new Uint8Array(relEntry.content));
  const relRe = /<Relationship\b([^>]+)\/?>/gi;
  let m;
  while ((m = relRe.exec(relXml)) !== null) {
    const attrs = m[1];
    const idM = attrs.match(/\bId\s*=\s*"([^"]+)"/i);
    const targetM = attrs.match(/\bTarget\s*=\s*"([^"]+)"/i);
    const typeM = attrs.match(/\bType\s*=\s*"([^"]+)"/i);
    if (idM && targetM && (!typeM || typeM[1].toLowerCase().includes('image'))) {
      map.set(idM[1], targetM[1]);
    }
  }
  return map;
}

/**
 * Trích xuất văn bản và danh sách hình ảnh (PNG/JPG/SVG) theo đúng thứ tự trong file Word (.docx)
 */
export function extractDocxContent(arrayBufferOrUint8) {
  const bytes = arrayBufferOrUint8 instanceof Uint8Array
    ? arrayBufferOrUint8
    : new Uint8Array(arrayBufferOrUint8);
  const cfb = XLSX.CFB.read(bytes, { type: 'array' });
  const entry = XLSX.CFB.find(cfb, '/word/document.xml') || XLSX.CFB.find(cfb, 'word/document.xml');
  if (!entry || !entry.content) {
    throw new Error('File Word (.docx) không hợp lệ hoặc không đọc được nội dung.');
  }
  const rels = parseDocxImageRels(cfb);
  const images = [];
  const rIdToIndex = new Map();

  const resolveRidToImageIndex = (rId) => {
    if (!rId || !rels.has(rId)) return -1;
    if (rIdToIndex.has(rId)) return rIdToIndex.get(rId);
    const target = rels.get(rId).replace(/^\/+/, '');
    const cleanTarget = target.startsWith('word/') ? target : `word/${target}`;
    const mediaEntry = XLSX.CFB.find(cfb, `/${cleanTarget}`) || XLSX.CFB.find(cfb, cleanTarget);
    if (!mediaEntry || !mediaEntry.content) return -1;
    const mediaBytes = new Uint8Array(mediaEntry.content);
    const mime = guessImageMime(cleanTarget, mediaBytes);
    let dataUrl = '';
    if (mime === 'image/svg+xml') {
      const svgText = sanitizeSvg(new TextDecoder('utf-8').decode(mediaBytes));
      if (!svgText) return -1;
      dataUrl = svgText;
    } else {
      dataUrl = `data:${mime};base64,${uint8ToBase64(mediaBytes)}`;
    }
    const idx = images.length;
    images.push(dataUrl);
    rIdToIndex.set(rId, idx);
    return idx;
  };

  const xml = new TextDecoder('utf-8').decode(new Uint8Array(entry.content));
  const paragraphs = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
  const plainLines = [];
  const tokenLines = [];

  for (const p of paragraphs) {
    const normalized = p
      .replace(/<w:tab\b[^>]*\/>/g, ' ')
      .replace(/<w:br\b[^>]*\/>/g, '\n');
    const texts = [];
    const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let m;
    while ((m = re.exec(normalized)) !== null) {
      texts.push(decodeXmlEntities(m[1]));
    }
    const line = texts.join('').trim();
    if (line) {
      plainLines.push(line);
      tokenLines.push(line);
    }

    // Tìm ảnh nhúng trong đoạn (<a:blip r:embed="rIdX"> hoặc <v:imagedata r:id="rIdX">)
    const imgRe = /(?:r:embed|r:id)\s*=\s*"([^"]+)"/gi;
    let im;
    while ((im = imgRe.exec(p)) !== null) {
      const idx = resolveRidToImageIndex(im[1]);
      if (idx >= 0) {
        tokenLines.push(`__EXAM_IMG__:${idx}`);
      }
    }
  }

  return {
    text: plainLines.join('\n'),
    tokenText: tokenLines.join('\n'),
    images,
  };
}

export function extractTextFromDocxBuffer(arrayBufferOrUint8) {
  return extractDocxContent(arrayBufferOrUint8).text;
}

export function parseExamDocxBuffer(arrayBufferOrUint8) {
  const { text, tokenText, images } = extractDocxContent(arrayBufferOrUint8);
  const parsed = parseExamText(tokenText, images);
  return { text, ...parsed };
}

export function normalizeShortAnswer(val) {
  const raw = String(val ?? '').trim();
  if (!raw) return { raw: '', isNum: false, num: NaN, text: '' };
  const strippedUnit = raw
    .replace(/\s*(?:°|độ|do|cm²|cm\^2|cm2|m²|m\^2|m2|mm|cm|dm|km|m|đơn vị|don vi|đv|dv)\s*$/i, '')
    .trim();
  const numCandidate = strippedUnit.replace(/\s+/g, '').replace(/,/g, '.');
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(numCandidate)) {
    const num = Number(numCandidate);
    if (Number.isFinite(num)) {
      return { raw, isNum: true, num, text: numCandidate };
    }
  }
  return { raw, isNum: false, num: NaN, text: raw.toLowerCase().replace(/\s+/g, ' ') };
}

export function isShortAnswerMatch(studentAns, correctAns) {
  const a = normalizeShortAnswer(studentAns);
  const b = normalizeShortAnswer(correctAns);
  if (!a.raw || !b.raw) return false;
  if (a.isNum && b.isNum) {
    return Math.abs(a.num - b.num) < 1e-9;
  }
  return a.text === b.text;
}

function normalizeQuestionHeaderType(tagRaw) {
  const t = String(tagRaw || '').toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!t) return null;
  if (t.includes('dung/sai') || t.includes('dung sai') || t === 'd/s' || t.includes('true_false')) {
    return 'true_false';
  }
  if (t.includes('tra loi ngan') || t.includes('short')) {
    return 'short_answer';
  }
  if (t.includes('tu luan') || t.includes('essay')) {
    return 'essay';
  }
  if (t.includes('tham so') || t.includes('param')) {
    return 'param_quadratic';
  }
  return 'static';
}

function parseBoolToken(tok) {
  const clean = String(tok || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (clean === 'đ' || clean === 'd' || clean === 'dung' || clean === 'true' || clean === 't' || clean === '1') return true;
  if (clean === 's' || clean === 'sai' || clean === 'false' || clean === 'f' || clean === '0') return false;
  return null;
}

export function validateParsedQuestions(questions) {
  const errors = [];
  questions.forEach((q, idx) => {
    const num = idx + 1;
    const label = `Câu ${num}`;
    if (!String(q.prompt || q.promptTemplate || '').trim()) {
      errors.push({ questionIndex: idx, questionNumber: num, message: `${label}: Thiếu nội dung câu hỏi.` });
    }
    if (q.type === 'true_false') {
      const stmts = Array.isArray(q.options) ? q.options : [];
      const bools = Array.isArray(q.correctBooleans) ? q.correctBooleans : [];
      if (stmts.length < 4) {
        errors.push({ questionIndex: idx, questionNumber: num, message: `${label} (Đúng/Sai): Thiếu ý (cần đủ 4 ý a, b, c, d).` });
      }
      if (bools.length < stmts.length || bools.some((b) => typeof b !== 'boolean')) {
        errors.push({ questionIndex: idx, questionNumber: num, message: `${label} (Đúng/Sai): Thiếu đáp án (Đ) hoặc (S) ở một hoặc nhiều ý.` });
      }
    } else if (q.type === 'short_answer') {
      if (!String(q.correctAnswer || '').trim()) {
        errors.push({ questionIndex: idx, questionNumber: num, message: `${label} (Trả lời ngắn): Thiếu đáp án (thêm "Đáp án: ...").` });
      }
    } else if (q.type === 'essay') {
      // Tự luận chỉ cần có nội dung câu hỏi
    } else if (q.type === 'param_quadratic') {
      const tmpl = String(q.promptTemplate || q.prompt || '');
      if (!/\{s\}/.test(tmpl) || !/\{p\}/.test(tmpl)) {
        errors.push({ questionIndex: idx, questionNumber: num, message: `${label} (Tham số): Cần chứa biến {s} và {p} trong đề.` });
      }
    } else {
      const opts = Array.isArray(q.options) ? q.options.filter((o) => String(o || '').trim() !== '') : [];
      if (opts.length < 2) {
        errors.push({ questionIndex: idx, questionNumber: num, message: `${label}: Thiếu các phương án lựa chọn (A, B, C, D).` });
      } else if (opts.length < 4) {
        errors.push({ questionIndex: idx, questionNumber: num, message: `${label}: Thiếu phương án (mới có ${opts.length}/4 phương án A, B, C, D).` });
      }
      if (q._duplicateStar) {
        errors.push({ questionIndex: idx, questionNumber: num, message: `${label}: Chỉ được đánh dấu * trước 1 phương án đúng.` });
      } else if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex >= (q.options || []).length) {
        errors.push({ questionIndex: idx, questionNumber: num, message: `${label}: Thiếu đáp án đúng (đánh dấu * trước phương án đúng, vd: *C. ...).` });
      }
    }
  });
  return errors;
}

/**
 * Phân tích văn bản đề kiểm tra thành danh sách câu hỏi + danh sách lỗi
 */
export function parseExamText(rawText, imageMap = []) {
  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  const blocks = [];
  let current = null;
  const qHeaderRe = /^(?:Câu|Cau)\s*(\d+)\s*(?:\(([^)]+)\))?\s*[.:]?\s*(.*)$/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const hm = line.match(qHeaderRe);
    if (hm) {
      if (current) blocks.push(current);
      current = {
        displayNum: Number(hm[1]),
        typeHint: normalizeQuestionHeaderType(hm[2]),
        firstLine: hm[3] || '',
        lines: [],
      };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) blocks.push(current);

  const questions = blocks.map((blk, idx) => {
    const allLines = [blk.firstLine, ...blk.lines].filter((l, i) => i === 0 ? true : l !== '');
    let explanation = '';
    let gradingGuide = '';
    let maxScore = null;
    let image = '';
    let lesson = '';
    let explicitLevel = '';
    const bodyLines = [];
    let inExplanation = false;
    let inGradingGuide = false;
    let svgBuffer = null;

    for (const l of allLines) {
      if (svgBuffer !== null) {
        svgBuffer += '\n' + l;
        if (/<\/svg>/i.test(l)) {
          const clean = sanitizeSvg(svgBuffer);
          if (clean && !image) image = clean;
          svgBuffer = null;
        }
        continue;
      }
      const tokenImgMatch = l.match(/^__EXAM_IMG__:(\d+)$/);
      if (tokenImgMatch) {
        const imgIdx = Number(tokenImgMatch[1]);
        if (Array.isArray(imageMap) && imageMap[imgIdx] && !image) {
          image = imageMap[imgIdx];
        }
        continue;
      }
      const svgLineMatch = l.match(/^(?:Hình|Hinh)\s*:\s*(<svg\b[\s\S]*)$/i);
      if (svgLineMatch) {
        const rest = svgLineMatch[1];
        if (/<\/svg>/i.test(rest)) {
          const clean = sanitizeSvg(rest);
          if (clean && !image) image = clean;
        } else {
          svgBuffer = rest;
        }
        continue;
      }
      const lessonMatch = l.match(/^(?:Bài|Bai|Bài học|Bai hoc)\s*:\s*(.+)$/i);
      if (lessonMatch) {
        lesson = lessonMatch[1].trim();
        continue;
      }
      const levelMatch = l.match(/^(?:Mức độ|Muc do)\s*:\s*(.+)$/i);
      if (levelMatch) {
        explicitLevel = levelMatch[1].trim();
        continue;
      }
      const scoreMatch = l.match(/^(?:Điểm|Diem)\s*:\s*([0-9]+(?:[.,][0-9]+)?)\s*(?:điểm|diem|đ|d)?$/i);
      if (scoreMatch && !inExplanation && !inGradingGuide) {
        const num = Number(scoreMatch[1].replace(',', '.'));
        if (Number.isFinite(num) && num >= 0) maxScore = num;
        continue;
      }
      const guideMatch = l.match(/^(?:Hướng dẫn chấm|Huong dan cham|HDC)\s*:\s*(.*)$/i);
      if (guideMatch) {
        inGradingGuide = true;
        inExplanation = false;
        gradingGuide = guideMatch[1].trim();
        continue;
      }
      const expMatch = l.match(/^(?:Lời giải|Loi giai|Giải thích|Giai thich)\s*:\s*(.*)$/i);
      if (expMatch) {
        inExplanation = true;
        inGradingGuide = false;
        explanation = expMatch[1].trim();
      } else if (inGradingGuide) {
        gradingGuide = gradingGuide ? `${gradingGuide}\n${l}` : l;
      } else if (inExplanation) {
        explanation = explanation ? `${explanation}\n${l}` : l;
      } else {
        bodyLines.push(l);
      }
    }

    const withMeta = (qObj) => {
      const resolvedLevel = normalizeQuestionLevel(explicitLevel, qObj.type);
      const out = { ...qObj, level: resolvedLevel };
      if (lesson) out.lesson = lesson;
      if (image) out.image = image;
      return out;
    };

    // Detect type if not explicitly tagged
    let qType = blk.typeHint;
    const hasTrueFalseItems = bodyLines.some((l) => /^[a-d]\s*[.)]\s*.+\((?:Đ|D|S|Đúng|Dung|Sai)\)\s*$/i.test(l));
    const hasShortAnsLine = bodyLines.some((l) => /^(?:Đáp án|Dap an)\s*:/i.test(l));
    const hasMcqOptions = bodyLines.some((l) => /^\*?\s*[A-Da-d]\s*[.)]\s+/.test(l));

    if (!qType) {
      if (hasTrueFalseItems) qType = 'true_false';
      else if (hasShortAnsLine && !hasMcqOptions) qType = 'short_answer';
      else if (gradingGuide && !hasMcqOptions && !hasShortAnsLine) qType = 'essay';
      else if (/\{s\}/.test(bodyLines.join(' ')) && /\{p\}/.test(bodyLines.join(' '))) qType = 'param_quadratic';
      else qType = 'static';
    }

    if (qType === 'essay') {
      return withMeta({
        id: `q_${idx + 1}`,
        type: 'essay',
        level: 'van_dung',
        prompt: bodyLines.join('\n').trim(),
        maxScore: maxScore !== null ? maxScore : undefined,
        gradingGuide,
        explanation,
      });
    }

    if (qType === 'true_false') {
      const promptLines = [];
      const options = [];
      const correctBooleans = [];
      for (const l of bodyLines) {
        const tfMatch = l.match(/^([a-d])\s*[.)]\s*(.+)$/i);
        if (tfMatch) {
          let stmtText = tfMatch[2].trim();
          const ansTail = stmtText.match(/\(\s*(Đ|D|S|Đúng|Dung|Sai)\s*\)\s*$/i);
          let boolVal = null;
          if (ansTail) {
            boolVal = parseBoolToken(ansTail[1]);
            stmtText = stmtText.slice(0, ansTail.index).trim();
          }
          options.push(stmtText);
          correctBooleans.push(boolVal);
        } else if (options.length === 0) {
          promptLines.push(l);
        }
      }
      return withMeta({
        id: `q_${idx + 1}`,
        type: 'true_false',
        prompt: promptLines.join(' ').trim(),
        options,
        correctBooleans,
        explanation,
      });
    }

    if (qType === 'short_answer') {
      const promptLines = [];
      let correctAnswer = '';
      for (const l of bodyLines) {
        const ansMatch = l.match(/^(?:Đáp án|Dap an)\s*:\s*(.*)$/i);
        if (ansMatch) {
          correctAnswer = ansMatch[1].trim();
        } else {
          promptLines.push(l);
        }
      }
      return withMeta({
        id: `q_${idx + 1}`,
        type: 'short_answer',
        prompt: promptLines.join(' ').trim(),
        options: [],
        correctAnswer,
        explanation,
      });
    }

    if (qType === 'param_quadratic') {
      let fullPrompt = bodyLines.join(' ').trim();
      let minRoot = -5;
      let maxRoot = 5;
      const rangeMatch = fullPrompt.match(/(?:Nghiệm|Nghiem)\s*(?:nguyên\s*)?(?:từ|tu)\s*(-?\d+)\s*(?:đến|den|\.\.)\s*(-?\d+)\s*\.?/i);
      if (rangeMatch) {
        minRoot = Number(rangeMatch[1]);
        maxRoot = Number(rangeMatch[2]);
        fullPrompt = (fullPrompt.slice(0, rangeMatch.index) + fullPrompt.slice(rangeMatch.index + rangeMatch[0].length)).trim();
      }
      return withMeta({
        id: `q_${idx + 1}`,
        type: 'param_quadratic',
        prompt: fullPrompt,
        promptTemplate: fullPrompt,
        minRoot,
        maxRoot,
        options: [],
        correctIndex: 0,
        explanation,
      });
    }

    // Default: static MCQ
    const promptLines = [];
    const options = [];
    let correctIndex = -1;
    let duplicateStar = false;
    for (const l of bodyLines) {
      const optMatch = l.match(/^(\*?)\s*([A-Da-d])\s*[.)]\s*(.+)$/);
      if (optMatch) {
        const hasStar = optMatch[1] === '*';
        const optText = optMatch[3].trim();
        if (hasStar) {
          if (correctIndex !== -1) duplicateStar = true;
          correctIndex = options.length;
        }
        options.push(optText);
      } else if (options.length === 0) {
        promptLines.push(l);
      } else if (options.length > 0) {
        // Check if there's an explicit "Đáp án: C" line at the end of MCQ
        const ansLine = l.match(/^(?:Đáp án|Dap an)\s*:\s*([A-Da-d])\s*$/i);
        if (ansLine && correctIndex === -1) {
          correctIndex = ansLine[1].toUpperCase().charCodeAt(0) - 65;
        } else {
          options[options.length - 1] += ' ' + l;
        }
      }
    }
    return withMeta({
      id: `q_${idx + 1}`,
      type: 'static',
      prompt: promptLines.join(' ').trim(),
      options,
      correctIndex,
      _duplicateStar: duplicateStar,
      explanation,
    });
  });

  const errors = validateParsedQuestions(questions);
  return {
    questions: questions.map(({ _duplicateStar, ...rest }) => rest),
    errors,
  };
}

/**
 * Phân tích dữ liệu bảng Excel (.xlsx) theo các cột:
 * Loại câu | Nội dung | A | B | C | D | Đáp án | Lời giải
 */
export function parseExamExcelArrayBuffer(arrayBufferOrUint8) {
  const bytes = arrayBufferOrUint8 instanceof Uint8Array
    ? arrayBufferOrUint8
    : new Uint8Array(arrayBufferOrUint8);
  const wb = XLSX.read(bytes, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return { questions: [], errors: [{ questionIndex: 0, questionNumber: 1, message: 'File Excel không có sheet nào.' }] };
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
  return parseExamExcelRows(rows);
}

export function parseExamExcelRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { questions: [], errors: [{ questionIndex: 0, questionNumber: 1, message: 'File Excel trống.' }] };
  }
  const firstRow = rows[0].map((c) => String(c || '').trim().toLowerCase());
  const hasHeader = firstRow[0].includes('loại') || firstRow[0].includes('loai') || firstRow[1]?.includes('nội dung') || firstRow[1]?.includes('noi dung');
  const startIdx = hasHeader ? 1 : 0;

  let lessonColIdx = 8;
  let levelColIdx = 9;
  if (hasHeader) {
    const normHdr = (s) => s.replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    const foundLesson = firstRow.findIndex((h, i) => i >= 8 && /^(bai|bai hoc|lesson)$/.test(normHdr(h)));
    const foundLevel = firstRow.findIndex((h, i) => i >= 8 && /^(muc do|level)$/.test(normHdr(h)));
    if (foundLesson >= 0) lessonColIdx = foundLesson;
    if (foundLevel >= 0) levelColIdx = foundLevel;
  }

  const questions = [];
  for (let r = startIdx; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.every((c) => String(c ?? '').trim() === '')) continue;
    const rawType = String(row[0] ?? '').trim();
    const prompt = String(row[1] ?? '').trim();
    const colA = String(row[2] ?? '').trim();
    const colB = String(row[3] ?? '').trim();
    const colC = String(row[4] ?? '').trim();
    const colD = String(row[5] ?? '').trim();
    const rawAns = String(row[6] ?? '').trim();
    const explanation = String(row[7] ?? '').trim();
    const rawLesson = lessonColIdx >= 0 ? String(row[lessonColIdx] ?? '').trim() : '';
    const rawLevel = levelColIdx >= 0 ? String(row[levelColIdx] ?? '').trim() : '';

    const qType = normalizeQuestionHeaderType(rawType) || 'static';
    const qIdx = questions.length;
    const attachExcelMeta = (qObj) => {
      const out = { ...qObj, level: normalizeQuestionLevel(rawLevel, qType) };
      if (rawLesson) out.lesson = rawLesson;
      return out;
    };

    if (qType === 'true_false') {
      const options = [colA, colB, colC, colD].filter((x) => x !== '');
      const tokens = rawAns
        .split(/[\s,;|\-/]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const expanded = tokens.length === 1 && tokens[0].length === 4 ? tokens[0].split('') : tokens;
      const correctBooleans = options.map((_, i) => parseBoolToken(expanded[i]));
      questions.push(attachExcelMeta({
        id: `q_${qIdx + 1}`,
        type: 'true_false',
        prompt,
        options,
        correctBooleans,
        explanation,
      }));
    } else if (qType === 'short_answer') {
      questions.push(attachExcelMeta({
        id: `q_${qIdx + 1}`,
        type: 'short_answer',
        prompt,
        options: [],
        correctAnswer: rawAns,
        explanation,
      }));
    } else if (qType === 'param_quadratic') {
      let minRoot = -5;
      let maxRoot = 5;
      const rm = rawAns.match(/(-?\d+)\s*(?:\.\.|đến|den|,|-)\s*(-?\d+)/i);
      if (rm) {
        minRoot = Number(rm[1]);
        maxRoot = Number(rm[2]);
      }
      questions.push(attachExcelMeta({
        id: `q_${qIdx + 1}`,
        type: 'param_quadratic',
        prompt,
        promptTemplate: prompt,
        minRoot,
        maxRoot,
        options: [],
        correctIndex: 0,
        explanation,
      }));
    } else if (qType === 'essay') {
      questions.push(attachExcelMeta({
        id: `q_${qIdx + 1}`,
        type: 'essay',
        prompt,
        gradingGuide: rawAns,
        explanation,
      }));
    } else {
      const options = [colA, colB, colC, colD].filter((x) => x !== '');
      let correctIndex = -1;
      const ansUpper = rawAns.toUpperCase();
      if (['A', 'B', 'C', 'D'].includes(ansUpper)) {
        correctIndex = ansUpper.charCodeAt(0) - 65;
      } else if (/^[1-4]$/.test(ansUpper)) {
        correctIndex = Number(ansUpper) - 1;
      }
      questions.push(attachExcelMeta({
        id: `q_${qIdx + 1}`,
        type: 'static',
        prompt,
        options,
        correctIndex,
        explanation,
      }));
    }
  }

  const errors = validateParsedQuestions(questions);
  return { questions, errors };
}

export function buildSampleExcelArrayBuffer() {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(SAMPLE_EXCEL_ROWS);
  ws['!cols'] = [
    { wch: 15 },
    { wch: 42 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
    { wch: 14 },
    { wch: 30 },
    { wch: 36 },
    { wch: 10 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Mau_De_Kiem_Tra');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}
