/**
 * Danh sách lớp chính thức của Trường THCS Hiệp Phước, năm học 2026–2027.
 * Nguồn dữ liệu duy nhất dùng chung cho đăng ký, đăng nhập, hồ sơ, quản trị và xác định khối lớp AI.
 */

export const SCHOOL_CLASSES = Object.freeze({
  6: 15, // 6/1 đến 6/15
  7: 17, // 7/1 đến 7/17
  8: 14, // 8/1 đến 8/14
  9: 16, // 9/1 đến 9/16
});

export function getClassesForGrade(grade) {
  const g = Number(grade);
  const count = SCHOOL_CLASSES[g];
  if (!count) return [];
  const list = [];
  for (let i = 1; i <= count; i++) {
    list.push(`${g}/${i}`);
  }
  return list;
}

export function getAllSchoolClasses() {
  const all = [];
  for (const g of [6, 7, 8, 9]) {
    all.push(...getClassesForGrade(g));
  }
  return all;
}

/**
 * Kiểm tra tên lớp có đúng định dạng "khối/số" và nằm trong SCHOOL_CLASSES hay không.
 */
export function isValidSchoolClass(className) {
  const s = String(className || '').normalize('NFC').trim();
  const m = s.match(/^([6-9])\/([1-9]\d*)$/);
  if (!m) return false;
  const g = Number(m[1]);
  const num = Number(m[2]);
  const max = SCHOOL_CLASSES[g];
  return Boolean(max && num >= 1 && num <= max);
}

/**
 * Tách khối lớp (6–9) từ tên lớp bằng cách lấy số TRƯỚC dấu "/".
 * Ví dụ: "6/12" -> 6, "9/16" -> 9, "8/4" -> 8.
 * Không hiểu nhầm "6/12" thành 12; trả về null nếu không hợp lệ (vd: "10/1", "9A").
 */
export function parseGradeFromClassName(className) {
  const s = String(className || '').normalize('NFC').trim();
  const m = s.match(/^([6-9])\s*\//);
  if (!m) return null;
  const g = Number(m[1]);
  return [6, 7, 8, 9].includes(g) ? g : null;
}
