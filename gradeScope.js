/**
 * Giới hạn kiến thức theo khối lớp (SGK Toán Kết nối tri thức với cuộc sống - THCS).
 * Đảm bảo Thầy/Cô AI, Gia sư 3 mức, Chấm nhanh và lời giải đề ôn
 * chỉ sử dụng kiến thức phù hợp với lớp của học sinh.
 */

export const GRADE_SCOPE = {
  6: {
    grade: 6,
    label: 'Toán 6',
    chapters: [
      'Toán 6 - Chương I: Tập hợp các số tự nhiên',
      'Toán 6 - Chương II: Tính chia hết trong tập hợp các số tự nhiên (ƯC, BC, ƯCLN, BCNN)',
      'Toán 6 - Chương III: Số nguyên',
      'Toán 6 - Chương IV: Một số hình phẳng trong thực tiễn',
      'Toán 6 - Chương V: Tính đối xứng của hình phẳng trong tự nhiên',
      'Toán 6 - Chương VI: Phân số',
      'Toán 6 - Chương VII: Số thập phân, tỉ số phần trăm',
      'Toán 6 - Chương VIII: Những hình học cơ bản (điểm, đường thẳng, tia, đoạn thẳng, góc)',
      'Toán 6 - Chương IX: Dữ liệu và xác suất thực nghiệm',
    ],
    allowed: [
      'số tự nhiên',
      'tính chia hết, ƯC, BC, ƯCLN, BCNN',
      'số nguyên',
      'hình phẳng thực tiễn, tính đối xứng',
      'phân số, số thập phân, tỉ số phần trăm',
      'điểm, đường thẳng, tia, đoạn thẳng, góc',
      'dữ liệu và xác suất thực nghiệm',
      'bài toán có lời văn giải bằng phương pháp số học (suy luận ngược, sơ đồ đoạn thẳng, tìm x cơ bản bằng quan hệ phép tính), KHÔNG lập phương trình',
    ],
    forbidden: [
      { topic: 'số hữu tỉ, số vô tỉ', grade: 7, chapter: 'Chương I & II (Toán 7)' },
      { topic: 'căn bậc hai', grade: 7, chapter: 'Chương II: Số thực (Toán 7)' },
      { topic: 'giá trị tuyệt đối', grade: 7, chapter: 'Chương II: Số thực (Toán 7)' },
      { topic: 'tỉ lệ thức, dãy tỉ số bằng nhau', grade: 7, chapter: 'Chương VI: Tỉ lệ thức và đại lượng tỉ lệ (Toán 7)' },
      { topic: 'tam giác bằng nhau', grade: 7, chapter: 'Chương IV: Tam giác bằng nhau (Toán 7)' },
      { topic: 'hằng đẳng thức đáng nhớ', grade: 8, chapter: 'Chương II: Hằng đẳng thức đáng nhớ và ứng dụng (Toán 8)' },
      { topic: 'phương trình, giải bài toán bằng cách lập phương trình', grade: 8, chapter: 'Chương VII: Phương trình bậc nhất và hàm số bậc nhất (Toán 8)' },
      { topic: 'định lí Pythagore', grade: 8, chapter: 'Chương IX: Tam giác đồng dạng / Định lí Pythagore (Toán 8)' },
      { topic: 'căn bậc ba, hệ phương trình, phương trình bậc hai, Δ, Vi-ét, tỉ số lượng giác, đường tròn', grade: 9, chapter: 'Toán 9' },
    ],
    forbiddenPatterns: [
      { label: 'căn bậc hai / √', regex: /(?:căn\s*bậc\s*hai|\\sqrt(?:\s*\{|\s*\d|\s*[a-zA-Z])|√)/i },
      { label: 'giá trị tuyệt đối / |x|', regex: /(?:giá\s*trị\s*tuyệt\s*đối|\|[a-zA-Z0-9+\-*/\s]{1,12}\|)/i },
      { label: 'số hữu tỉ / số vô tỉ', regex: /(?:số\s*hữu\s*tỉ|số\s*vô\s*tỉ)/i },
      { label: 'tỉ lệ thức / dãy tỉ số bằng nhau', regex: /(?:tỉ\s*lệ\s*thức|dãy\s*tỉ\s*số\s*bằng\s*nhau)/i },
      { label: 'tam giác bằng nhau', regex: /tam\s*giác\s*bằng\s*nhau/i },
      { label: 'phương trình / lập phương trình', regex: /(?:lập\s*phương\s*trình|phương\s*trình\s*bậc|chuyển\s*vế\s*đổi\s*dấu\s*trong\s*phương\s*trình|phương\s*trình)/i },
      { label: 'hằng đẳng thức', regex: /hằng\s*đẳng\s*thức/i },
      { label: 'Pythagore', regex: /(?:pythagore|py-ta-go|pi-ta-go)/i },
      { label: 'kiến thức lớp 9 (Δ, Vi-ét, sin/cos/tan)', regex: /(?:\\Delta|Δ\s*=|vi-?ét|căn\s*bậc\s*ba|\bsin\b|\bcos\b|\btan\b)/i },
    ],
  },
  7: {
    grade: 7,
    label: 'Toán 7',
    chapters: [
      'Toán 6 - Toàn bộ kiến thức Toán 6',
      'Toán 7 - Chương I: Số hữu tỉ',
      'Toán 7 - Chương II: Số thực (số vô tỉ, căn bậc hai số học, giá trị tuyệt đối)',
      'Toán 7 - Chương III: Góc và đường thẳng song song',
      'Toán 7 - Chương IV: Tam giác bằng nhau, tam giác cân',
      'Toán 7 - Chương V: Thu thập và biểu diễn dữ liệu',
      'Toán 7 - Chương VI: Tỉ lệ thức và đại lượng tỉ lệ (tỉ lệ thuận, tỉ lệ nghịch, dãy tỉ số bằng nhau)',
      'Toán 7 - Chương VII: Biểu thức đại số và đa thức một biến',
      'Toán 7 - Chương VIII: Làm quen với biến cố và xác suất của biến cố',
      'Toán 7 - Chương IX: Quan hệ giữa các yếu tố trong một tam giác',
      'Toán 7 - Chương X: Một số hình khối trong thực tiễn (hình hộp chữ nhật, hình lập phương, lăng trụ đứng)',
    ],
    allowed: [
      'toàn bộ kiến thức Toán 6',
      'số hữu tỉ, số thực, căn bậc hai số học của một số không âm, giá trị tuyệt đối',
      'góc và đường thẳng song song',
      'tam giác bằng nhau, tam giác cân',
      'tỉ lệ thức, dãy tỉ số bằng nhau, đại lượng tỉ lệ thuận, đại lượng tỉ lệ nghịch',
      'biểu thức đại số, đa thức một biến',
      'quan hệ giữa các yếu tố trong tam giác',
      'hình hộp, hình lập phương, lăng trụ đứng',
      'biến cố và xác suất',
      'bài toán có lời văn giải bằng tỉ lệ thức / tính chất dãy tỉ số bằng nhau, KHÔNG lập phương trình kiểu lớp 8',
    ],
    forbidden: [
      { topic: 'hằng đẳng thức đáng nhớ', grade: 8, chapter: 'Chương II: Hằng đẳng thức đáng nhớ và ứng dụng (Toán 8)' },
      { topic: 'phân tích đa thức thành nhân tử', grade: 8, chapter: 'Chương II: Hằng đẳng thức đáng nhớ và ứng dụng (Toán 8)' },
      { topic: 'phân thức đại số', grade: 8, chapter: 'Chương VI: Phân thức đại số (Toán 8)' },
      { topic: 'phương trình bậc nhất một ẩn', grade: 8, chapter: 'Chương VII: Phương trình bậc nhất và hàm số bậc nhất (Toán 8)' },
      { topic: 'hàm số bậc nhất', grade: 8, chapter: 'Chương VII: Phương trình bậc nhất và hàm số bậc nhất (Toán 8)' },
      { topic: 'định lí Thalès', grade: 8, chapter: 'Chương IV: Định lí Thalès (Toán 8)' },
      { topic: 'định lí Pythagore', grade: 8, chapter: 'Chương IX: Tam giác đồng dạng / Định lí Pythagore (Toán 8)' },
      { topic: 'tam giác đồng dạng', grade: 8, chapter: 'Chương IX: Tam giác đồng dạng (Toán 8)' },
      { topic: 'căn bậc ba, hệ phương trình, phương trình bậc hai, Δ, Vi-ét, tỉ số lượng giác, đường tròn', grade: 9, chapter: 'Toán 9' },
    ],
    forbiddenPatterns: [
      { label: 'hằng đẳng thức', regex: /hằng\s*đẳng\s*thức/i },
      { label: 'phân tích đa thức thành nhân tử', regex: /phân\s*tích\s*(?:đa\s*thức\s*)?thành\s*nhân\s*tử/i },
      { label: 'phân thức đại số', regex: /phân\s*thức\s*(?:đại\s*số)?/i },
      { label: 'phương trình bậc nhất', regex: /phương\s*trình\s*bậc\s*nhất/i },
      { label: 'hàm số bậc nhất', regex: /hàm\s*số\s*bậc\s*nhất/i },
      { label: 'định lí Thalès', regex: /(?:thalès|thales|ta-lét)/i },
      { label: 'định lí Pythagore', regex: /(?:pythagore|py-ta-go|pi-ta-go)/i },
      { label: 'tam giác đồng dạng', regex: /(?:tam\s*giác\s*đồng\s*dạng|đồng\s*dạng\s*theo\s*trường\s*hợp)/i },
      { label: 'kiến thức lớp 9 (Δ, Vi-ét, sin/cos/tan)', regex: /(?:\\Delta|Δ\s*=|vi-?ét|căn\s*bậc\s*ba|\bsin\b|\bcos\b|\btan\b)/i },
    ],
  },
  8: {
    grade: 8,
    label: 'Toán 8',
    chapters: [
      'Toán 6 & 7 - Toàn bộ kiến thức Toán 6 và Toán 7',
      'Toán 8 - Chương I: Đa thức (đa thức nhiều biến)',
      'Toán 8 - Chương II: Hằng đẳng thức đáng nhớ và ứng dụng (kể cả lập phương của tổng/hiệu, tổng/hiệu hai lập phương, phân tích đa thức thành nhân tử)',
      'Toán 8 - Chương III: Tứ giác',
      'Toán 8 - Chương IV: Định lí Thalès',
      'Toán 8 - Chương V: Dữ liệu và biểu đồ',
      'Toán 8 - Chương VI: Phân thức đại số',
      'Toán 8 - Chương VII: Phương trình bậc nhất và hàm số bậc nhất (giải bài toán bằng cách lập phương trình bậc nhất một ẩn)',
      'Toán 8 - Chương VIII: Mở đầu về tính xác suất của biến cố',
      'Toán 8 - Chương IX: Tam giác đồng dạng và Định lí Pythagore',
      'Toán 8 - Chương X: Một số hình khối trong thực tiễn (hình chóp tam giác đều, hình chóp tứ giác đều)',
    ],
    allowed: [
      'toàn bộ kiến thức Toán 6 và Toán 7',
      'đa thức nhiều biến',
      '7 hằng đẳng thức đáng nhớ (kể cả lập phương), phân tích đa thức thành nhân tử',
      'tứ giác (hình thang, hình bình hành, hình chữ nhật, hình thoi, hình vuông)',
      'định lí Thalès',
      'phân thức đại số',
      'phương trình bậc nhất một ẩn, giải bài toán bằng cách lập phương trình bậc nhất một ẩn (1 ẩn)',
      'hàm số bậc nhất y = ax + b',
      'xác suất của biến cố',
      'tam giác đồng dạng, định lí Pythagore',
      'hình chóp tam giác đều, hình chóp tứ giác đều',
    ],
    forbidden: [
      { topic: 'hệ hai phương trình bậc nhất hai ẩn', grade: 9, chapter: 'Chương I: Phương trình và hệ hai phương trình bậc nhất hai ẩn (Toán 9)' },
      { topic: 'bất phương trình bậc nhất một ẩn', grade: 9, chapter: 'Chương II: Phương trình và bất phương trình bậc nhất một ẩn (Toán 9)' },
      { topic: 'căn bậc ba, biến đổi và rút gọn biểu thức chứa căn thức bậc hai (√(A²)=|A|, trục căn thức)', grade: 9, chapter: 'Chương III: Căn bậc hai và căn bậc ba (Toán 9)' },
      { topic: 'tỉ số lượng giác của góc nhọn (sin, cos, tan, cot)', grade: 9, chapter: 'Chương IV: Hệ thức lượng trong tam giác vuông (Toán 9)' },
      { topic: 'đường tròn (góc nội tiếp, tiếp tuyến, cung tròn)', grade: 9, chapter: 'Chương V: Đường tròn (Toán 9)' },
      { topic: 'hàm số y = ax², phương trình bậc hai một ẩn, công thức nghiệm Δ, hệ thức Vi-ét', grade: 9, chapter: 'Chương VI: Hàm số y = ax² (a ≠ 0). Phương trình bậc hai một ẩn (Toán 9)' },
    ],
    forbiddenPatterns: [
      { label: 'công thức nghiệm Δ / biệt thức delta', regex: /(?:\\Delta|Δ\s*=|biệt\s*thức\s*delta|b'\^2\s*-\s*ac|b\^2\s*-\s*4ac)/i },
      { label: 'hệ thức Vi-ét', regex: /(?:vi-?ét|viete)/i },
      { label: 'phương trình bậc hai (công thức nghiệm)', regex: /công\s*thức\s*nghiệm\s*(?:của\s*)?phương\s*trình\s*bậc\s*hai/i },
      { label: 'hệ phương trình hai ẩn', regex: /(?:hệ\s*(?:hai\s*)?phương\s*trình|phương\s*trình\s*bậc\s*nhất\s*hai\s*ẩn)/i },
      { label: 'bất phương trình bậc nhất', regex: /bất\s*phương\s*trình\s*bậc\s*nhất/i },
      { label: 'căn bậc ba / ∛', regex: /(?:căn\s*bậc\s*ba|\\sqrt\[3\]|∛)/i },
      { label: 'tỉ số lượng giác (sin, cos, tan, cot)', regex: /(?:tỉ\s*số\s*lượng\s*giác|\bsin\s*[A-Za-z0-9(]|\bcos\s*[A-Za-z0-9(]|\btan\s*[A-Za-z0-9(]|\bcot\s*[A-Za-z0-9(])/i },
      { label: 'trục căn thức ở mẫu', regex: /trục\s*căn\s*thức/i },
    ],
  },
  9: {
    grade: 9,
    label: 'Toán 9',
    chapters: [
      'Toán 6, 7, 8 - Toàn bộ kiến thức Toán 6, 7, 8',
      'Toán 9 - Chương I: Phương trình và hệ hai phương trình bậc nhất hai ẩn',
      'Toán 9 - Chương II: Phương trình và bất phương trình bậc nhất một ẩn',
      'Toán 9 - Chương III: Căn bậc hai và căn bậc ba (biến đổi căn thức, trục căn thức)',
      'Toán 9 - Chương IV: Hệ thức lượng trong tam giác vuông (tỉ số lượng giác)',
      'Toán 9 - Chương V: Đường tròn',
      'Toán 9 - Chương VI: Hàm số y = ax² (a ≠ 0). Phương trình bậc hai một ẩn (Δ, Vi-ét)',
      'Toán 9 - Chương VII & VIII: Tần số, tần số tương đối, xác suất',
      'Toán 9 - Chương IX & X: Đường tròn ngoại tiếp/nội tiếp, đa giác đều, hình trụ, hình nón, hình cầu',
    ],
    allowed: [
      'toàn bộ kiến thức Toán THCS (lớp 6, 7, 8, 9)',
      'hệ hai phương trình bậc nhất hai ẩn, bất phương trình bậc nhất một ẩn',
      'căn thức bậc hai, căn bậc ba, trục căn thức, rút gọn biểu thức chứa căn',
      'tỉ số lượng giác của góc nhọn, hệ thức lượng trong tam giác vuông',
      'đường tròn, tiếp tuyến, góc nội tiếp, tứ giác nội tiếp',
      'hàm số y = ax², phương trình bậc hai một ẩn, công thức nghiệm Δ, hệ thức Vi-ét',
      'hình trụ, hình nón, hình cầu, xác suất và thống kê THCS',
    ],
    forbidden: [
      { topic: 'đạo hàm, tích phân, nguyên hàm', grade: 11, chapter: 'Toán THPT (Lớp 11-12)' },
      { topic: 'vectơ, tích vô hướng', grade: 10, chapter: 'Toán THPT (Lớp 10)' },
      { topic: 'lượng giác tổng quát (cung lượng giác, phương trình lượng giác)', grade: 11, chapter: 'Toán THPT (Lớp 11)' },
      { topic: 'logarit, hàm số mũ', grade: 11, chapter: 'Toán THPT (Lớp 11)' },
      { topic: 'giới hạn (lim)', grade: 11, chapter: 'Toán THPT (Lớp 11)' },
    ],
    forbiddenPatterns: [
      { label: 'đạo hàm', regex: /đạo\s*hàm/i },
      { label: 'vectơ', regex: /(?:vectơ|vec-tơ|vector)/i },
      { label: 'logarit', regex: /(?:logarit|loga|\blog\s*\()/i },
      { label: 'giới hạn (lim)', regex: /(?:giới\s*hạn\s*hàm\s*số|\blim\s*_|\blim\s*\()/i },
      { label: 'tích phân / nguyên hàm', regex: /(?:tích\s*phân|nguyên\s*hàm)/i },
    ],
  },
};

export function parseGradeNumber(gradeInput) {
  if (typeof gradeInput === 'number' && gradeInput >= 6 && gradeInput <= 9) {
    return gradeInput;
  }
  const str = String(gradeInput || '').trim();
  const match = str.match(/([6-9])/);
  return match ? Number(match[1]) : 9;
}

export function buildGradeScopePrompt({ grade, mode = 'tutor' } = {}) {
  const g = parseGradeNumber(grade);
  const scope = GRADE_SCOPE[g] || GRADE_SCOPE[9];
  const allowedList = scope.allowed.join('; ');
  const forbiddenList = scope.forbidden
    .map((f) => `${f.topic} (Lớp ${f.grade}, ${f.chapter})`)
    .join('; ');

  let modeExtra = '';
  if (mode === 'quick') {
    modeExtra =
      ' Trong chế độ Chấm nhanh: nhận xét và hướng dẫn sửa lỗi KHÔNG được gợi ý cách làm dùng kiến thức lớp trên. Nếu học sinh tự giải đúng bằng kiến thức lớp trên, vẫn chấm ĐÚNG và khen ngợi, không bắt buộc học sinh khác làm theo cách đó.';
  } else if (mode === 'tutor') {
    modeExtra =
      ' Trong chế độ Gia sư 3 mức: cả mức 1, mức 2 và mức 3 đều phải tuyệt đối tuân thủ phạm vi kiến thức lớp này.';
  }

  return (
    `GIỚI HẠN KIẾN THỨC SGK TOÁN KẾT NỐI TRI THỨC: Học sinh đang học lớp ${g}. ` +
    `Chỉ dùng kiến thức trong danh sách được dùng: ${allowedList}. ` +
    `Tuyệt đối không dùng: ${forbiddenList}. ` +
    `Nếu bài toán bắt buộc phải dùng kiến thức lớp trên, không giải bằng kiến thức đó; nói rõ: "Nội dung này em sẽ học ở lớp X, chương Y", và nếu được thì gợi ý cách hiểu bằng kiến thức đang học.${modeExtra}`
  );
}

export function checkGradeGuard({ reply, grade, studentQuestion = '' } = {}) {
  const g = parseGradeNumber(grade);
  const scope = GRADE_SCOPE[g] || GRADE_SCOPE[9];
  const replyText = String(reply || '');
  const questionText = String(studentQuestion || '');
  if (!replyText) return { violated: false, violations: [] };

  const violations = [];
  for (const pat of scope.forbiddenPatterns || []) {
    if (pat.regex.test(replyText)) {
      // Nếu học sinh đã nhắc trực tiếp thuật ngữ/ký hiệu đó trong đề bài/câu hỏi, bỏ qua để tránh báo nhầm
      if (questionText && pat.regex.test(questionText)) {
        continue;
      }
      violations.push(pat.label);
    }
  }
  return {
    violated: violations.length > 0,
    violations,
    grade: g,
  };
}

export async function runWithGradeGuard({
  grade,
  studentQuestion = '',
  generateFn,
  onViolationLog,
} = {}) {
  const g = parseGradeNumber(grade);
  const firstResult = await generateFn(null);
  const firstText = typeof firstResult === 'string' ? firstResult : (firstResult?.text || '');
  const check1 = checkGradeGuard({ reply: firstText, grade: g, studentQuestion });

  if (!check1.violated) {
    return typeof firstResult === 'string'
      ? { text: firstText, retried: false, violatedAfterRetry: false, violations: [] }
      : { ...firstResult, text: firstText, retried: false, violatedAfterRetry: false, violations: [] };
  }

  const strictReminder =
    `CẢNH BÁO KIỂM TRA CHƯƠNG TRÌNH: Câu trả lời trước đã vi phạm giới hạn lớp ${g} vì nhắc/dùng: ${check1.violations.join(', ')}. ` +
    `Hãy viết lại HOÀN TOÀN câu trả lời chỉ dùng kiến thức Toán lớp ${g} (SGK Kết nối tri thức), TUYỆT ĐỐI KHÔNG dùng ${check1.violations.join(', ')}.`;

  const secondResult = await generateFn(strictReminder);
  let secondText = typeof secondResult === 'string' ? secondResult : (secondResult?.text || '');
  const check2 = checkGradeGuard({ reply: secondText, grade: g, studentQuestion });

  if (check2.violated) {
    const notice = `\n\n> ⚠️ **Lưu ý chương trình:** Cách giải này dùng kiến thức lớp trên (${check2.violations.join(', ')}).`;
    if (!secondText.includes('Cách giải này dùng kiến thức lớp trên')) {
      secondText = `${secondText}${notice}`;
    }
    if (typeof onViolationLog === 'function') {
      try {
        onViolationLog({
          grade: g,
          violations: check2.violations,
          studentQuestion: String(studentQuestion || '').slice(0, 200),
        });
      } catch {}
    }
  }

  return typeof secondResult === 'string'
    ? {
        text: secondText,
        retried: true,
        violatedAfterRetry: check2.violated,
        violations: check2.violations,
      }
    : {
        ...secondResult,
        text: secondText,
        retried: true,
        violatedAfterRetry: check2.violated,
        violations: check2.violations,
      };
}
