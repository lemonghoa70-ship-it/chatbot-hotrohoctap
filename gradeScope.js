// gradeScope.js — Giới hạn kiến thức theo khối lớp (Toán 6–9, SGK Kết nối tri thức)
// Nguồn chương/bài và thuật ngữ song ngữ: curriculum_data.js
// (Tài liệu hướng dẫn triển khai dạy học cấp THCS bằng tiếng Anh – Môn Toán 6–9, Bộ GD&ĐT 2026).
'use strict';
const CURRICULUM = require('./curriculum_data');

// Kiến thức của LỚP TRÊN mà học sinh lớp dưới KHÔNG được dùng.
// Mỗi mục: lớp sẽ học, chương, tên kiến thức, các mẫu nhận diện trong câu trả lời.
const ADVANCED = [
  // ---- Lớp 7 ----
  { grade: 7, chapter: 'II. Số thực', name: 'căn bậc hai, số vô tỉ',
    patterns: [/\\sqrt/, /√/, /căn bậc hai/i, /số vô tỉ/i, /square root/i, /irrational/i] },
  { grade: 7, chapter: 'II. Số thực', name: 'giá trị tuyệt đối',
    patterns: [/giá trị tuyệt đối/i, /absolute value/i, /\|\s*-?[a-z0-9]{1,6}\s*\|/i] },
  { grade: 7, chapter: 'I. Số hữu tỉ', name: 'số hữu tỉ',
    patterns: [/số hữu tỉ/i, /rational number/i, /\\mathbb\{Q\}/] },
  { grade: 7, chapter: 'VI. Tỉ lệ thức và đại lượng tỉ lệ', name: 'tỉ lệ thức, dãy tỉ số bằng nhau, đại lượng tỉ lệ',
    patterns: [/tỉ lệ thức/i, /dãy tỉ số bằng nhau/i, /tỉ lệ thuận/i, /tỉ lệ nghịch/i, /equivalent ratios/i, /direct proportion/i, /inverse proportion/i] },
  { grade: 7, chapter: 'IV. Tam giác bằng nhau', name: 'tam giác bằng nhau (c.c.c, c.g.c, g.c.g)',
    patterns: [/tam giác bằng nhau/i, /\bc\.c\.c\b/i, /\bc\.g\.c\b/i, /\bg\.c\.g\b/i, /congruent/i] },
  { grade: 7, chapter: 'VII. Biểu thức đại số và đa thức một biến', name: 'đa thức, nghiệm của đa thức',
    patterns: [/đa thức/i, /polynomial/i] },
  // ---- Lớp 8 ----
  { grade: 8, chapter: 'II. Hằng đẳng thức đáng nhớ và ứng dụng', name: 'hằng đẳng thức, phân tích đa thức thành nhân tử',
    patterns: [/hằng đẳng thức/i, /phân tích .{0,20}nhân tử/i, /algebraic identit/i, /factori[sz]/i] },
  { grade: 8, chapter: 'VI. Phân thức đại số', name: 'phân thức đại số',
    patterns: [/phân thức/i, /algebraic fraction/i] },
  { grade: 8, chapter: 'VII. Phương trình bậc nhất và hàm số bậc nhất', name: 'phương trình bậc nhất, giải toán bằng cách lập phương trình',
    patterns: [/phương trình/i, /\bequation/i] },
  { grade: 8, chapter: 'VII. Phương trình bậc nhất và hàm số bậc nhất', name: 'hàm số bậc nhất, hệ số góc',
    patterns: [/hàm số bậc nhất/i, /hệ số góc/i, /linear function/i, /\bslope\b/i] },
  { grade: 8, chapter: 'IV. Định lí Thalès', name: 'định lí Thalès, đường trung bình của tam giác',
    patterns: [/thal[eè]s/i, /ta-lét/i, /talet/i, /đường trung bình/i, /midsegment/i] },
  { grade: 8, chapter: 'IX. Tam giác đồng dạng', name: 'tam giác đồng dạng, định lí Pythagore',
    patterns: [/đồng dạng/i, /\bsimilar triangle/i, /pythag/i, /py-?ta-?go/i, /pitago/i, /\\backsim/, /∽/] },
  // ---- Lớp 9 ----
  { grade: 9, chapter: 'I. Phương trình và hệ hai phương trình bậc nhất hai ẩn', name: 'hệ phương trình',
    patterns: [/hệ (hai )?phương trình/i, /system of (linear )?equations/i, /\\begin\{cases\}[^]*=[^]*\\\\[^]*=/] },
  { grade: 9, chapter: 'II. Phương trình và bất phương trình bậc nhất một ẩn', name: 'bất phương trình',
    patterns: [/bất phương trình/i, /inequalit/i] },
  { grade: 9, chapter: 'III. Căn bậc hai và căn bậc ba', name: 'căn bậc ba, biến đổi biểu thức chứa căn',
    patterns: [/căn bậc ba/i, /\\sqrt\[3\]/, /∛/, /cube root/i, /trục căn thức/i, /căn thức/i] },
  { grade: 9, chapter: 'IV. Hệ thức lượng trong tam giác vuông', name: 'tỉ số lượng giác',
    patterns: [/\\(sin|cos|tan|cot)\b/, /\b(sin|cos|tan|cot)\s*(\\widehat|\\hat|\(|[A-Z]\b|\d)/, /tỉ số lượng giác/i, /trigonometr/i] },
  { grade: 9, chapter: 'V. Đường tròn', name: 'đường tròn, dây, cung, tiếp tuyến',
    patterns: [/tiếp tuyến/i, /dây cung/i, /\btangent\b/i, /\bchord\b/i] },
  { grade: 9, chapter: 'VI. Hàm số y = ax². Phương trình bậc hai một ẩn', name: 'phương trình bậc hai, biệt thức Δ, định lí Viète',
    patterns: [/\\Delta/, /Δ/, /biệt thức/i, /discriminant/i, /vi-?[eéè]t/i, /viete/i, /phương trình bậc hai/i, /quadratic/i] },
  { grade: 9, chapter: 'IX. Đường tròn ngoại tiếp và đường tròn nội tiếp', name: 'góc nội tiếp, tứ giác nội tiếp',
    patterns: [/góc nội tiếp/i, /tứ giác nội tiếp/i, /inscribed angle/i, /cyclic quadrilateral/i] },
  // ---- THPT (cấm với mọi lớp THCS) ----
  { grade: 10, chapter: 'chương trình THPT', name: 'kiến thức THPT (vectơ, đạo hàm, logarit, giới hạn, tích phân)',
    patterns: [/đạo hàm/i, /derivative/i, /\\vec\{/, /\\overrightarrow/, /vectơ/i, /\\log/, /logarit/i, /\\lim/, /giới hạn/i, /\\int/, /tích phân/i] },
];

function normGrade(g) {
  const n = parseInt(g, 10);
  return [6, 7, 8, 9].includes(n) ? n : 9;
}

function chaptersUpTo(grade) {
  const g = normGrade(grade);
  const out = [];
  for (let k = 6; k <= g; k++) {
    for (const c of CURRICULUM[k].chapters) out.push({ grade: k, ...c });
  }
  return out;
}

function forbiddenFor(grade) {
  const g = normGrade(grade);
  return ADVANCED.filter(a => a.grade > g);
}

// Chỉ dẫn đưa vào system prompt của MỌI chế độ (hỏi đáp, Gia sư, Chấm nhanh, lời giải đề).
function buildScopeInstruction(grade, lang = 'vi') {
  const g = normGrade(grade);
  const cur = CURRICULUM[g].chapters
    .map(c => `Chương ${c.no}. ${c.vi} (${c.en})`).join('; ');
  const lower = g > 6 ? `Được dùng toàn bộ kiến thức Toán lớp 6${g > 7 ? '–' + (g - 1) : ''} và các chương lớp ${g}: ` : `Các chương Toán lớp 6: `;
  const forb = forbiddenFor(g);
  const forbText = forb.length
    ? forb.map(f => `${f.name} (${f.grade <= 9 ? 'lớp ' + f.grade + ', chương ' + f.chapter : f.chapter})`).join('; ')
    : '';
  const method = {
    6: 'Bài toán có lời văn giải bằng phương pháp số học (sơ đồ, quan hệ giữa các thành phần phép tính); "tìm x" giải bằng quan hệ giữa các số trong phép tính, KHÔNG gọi là phương trình.',
    7: 'Bài toán có lời văn giải bằng tỉ lệ thức, dãy tỉ số bằng nhau, đại lượng tỉ lệ; KHÔNG lập phương trình.',
    8: 'Bài toán có lời văn được lập phương trình bậc nhất MỘT ẩn; KHÔNG dùng hệ phương trình; phương trình dạng tích giải bằng phân tích nhân tử, KHÔNG dùng Δ hay Viète.',
    9: 'Được dùng toàn bộ kiến thức THCS; KHÔNG dùng kiến thức THPT.',
  }[g];
  let s =
`PHẠM VI KIẾN THỨC (bắt buộc): Học sinh đang học Toán lớp ${g}, SGK Kết nối tri thức.
${lower}${cur}.
${method}
${forbText ? 'TUYỆT ĐỐI KHÔNG dùng trong lời giải, gợi ý, nhận xét: ' + forbText + '.' : ''}
Nếu câu hỏi bắt buộc phải dùng kiến thức lớp trên: không giải bằng kiến thức đó; nói rõ "Nội dung này em sẽ học ở lớp X, chương Y" và, nếu được, giúp em hiểu ý chính bằng kiến thức đang học.
Nếu học sinh tự trình bày bằng kiến thức lớp trên và làm đúng: vẫn công nhận là đúng, nhưng không hướng dẫn thêm theo cách đó.`;
  if (lang === 'en' || lang === 'bi') {
    s += `\nIn English mode, use the official terms of the Ministry's bilingual Math ${g} guide (e.g. ${CURRICULUM[g].vocab.slice(0, 6).map(v => v[0] + ' = ' + v[1]).join('; ')}).`;
  }
  return s;
}

// Thuật ngữ song ngữ liên quan đến một đoạn văn bản (dùng cho chế độ English / Song ngữ).
function glossaryFor(grade, text, limit = 30) {
  const g = normGrade(grade);
  const t = ' ' + String(text || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ') + ' ';
  const found = [], seen = new Set();
  for (let k = g; k >= 6; k--) {
    for (const [en, vi] of CURRICULUM[k].vocab) {
      const key = en.toLowerCase();
      if (seen.has(key) || vi.length < 3) continue;
      const v = vi.toLowerCase();
      const e = key.split('/')[0].trim();
      if (t.includes(' ' + v) || (e.length > 3 && t.includes(' ' + e))) {
        seen.add(key); found.push({ en, vi, grade: k });
      }
    }
  }
  // ưu tiên thuật ngữ dài (cụ thể) trước
  return found.sort((a, b) => b.vi.length - a.vi.length).slice(0, limit);
}

// Kiểm tra câu trả lời có dùng kiến thức lớp trên không.
// Bỏ qua kiến thức mà chính câu hỏi của học sinh đã nhắc tới.
function checkGradeViolation(grade, answer, question = '') {
  answer = String(answer || '').normalize('NFC'); question = String(question || '').normalize('NFC');
  const violations = [];
  for (const item of forbiddenFor(grade)) {
    const hitQ = item.patterns.some(p => p.test(question || ''));
    if (hitQ) continue;
    const hit = item.patterns.find(p => p.test(answer || ''));
    if (hit) violations.push({ name: item.name, grade: item.grade, chapter: item.chapter, pattern: String(hit) });
  }
  return { ok: violations.length === 0, violations };
}

function buildRetryInstruction(grade, violations) {
  return `Câu trả lời trước đã dùng kiến thức vượt lớp ${normGrade(grade)}: ` +
    violations.map(v => `${v.name} (lớp ${v.grade})`).join('; ') +
    '. Hãy viết lại, chỉ dùng kiến thức đã cho phép. Nếu không thể giải bằng kiến thức hiện có, hãy nói rõ em sẽ học nội dung đó ở lớp nào, chương nào.';
}

module.exports = {
  CURRICULUM, ADVANCED, normGrade, chaptersUpTo, forbiddenFor,
  buildScopeInstruction, glossaryFor, checkGradeViolation, buildRetryInstruction,
};
