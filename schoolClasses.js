/**
 * Danh sách lớp chính thức của Trường THCS Hiệp Phước.
 * Nguồn dữ liệu duy nhất dùng chung cho đăng ký, đăng nhập, hồ sơ, quản trị và xác định khối lớp AI.
 */

export const SCHOOL_GRADES = Object.freeze([6, 7, 8, 9]);
export const MAX_CLASS_NUMBER = 17;

export function getClassesForGrade(grade) {
  const g = Number(grade);
  if (!SCHOOL_GRADES.includes(g)) return [];
  const list = [];
  for (let i = 1; i <= MAX_CLASS_NUMBER; i++) {
    list.push(`${g}/${i}`);
  }
  return list;
}

export function getAllSchoolClasses() {
  const all = [];
  for (const g of SCHOOL_GRADES) {
    all.push(...getClassesForGrade(g));
  }
  return all;
}

/**
 * Kiểm tra tên lớp có đúng định dạng "khối/số" (khối 6–9, số 1–17) hay không.
 */
export function isValidSchoolClass(className) {
  const s = String(className || '').normalize('NFC').trim();
  const m = s.match(/^([6-9])\/([1-9]\d*)$/);
  if (!m) return false;
  const g = Number(m[1]);
  const num = Number(m[2]);
  return SCHOOL_GRADES.includes(g) && num >= 1 && num <= MAX_CLASS_NUMBER;
}

/**
 * Tách khối lớp (6–9) từ tên lớp bằng cách lấy số TRƯỚC dấu "/".
 * Ví dụ: "6/12" -> 6, "9/17" -> 9, "8/4" -> 8.
 * Không hiểu nhầm "6/12" thành 12; trả về null nếu không hợp lệ (vd: "10/1", "9A").
 */
export function parseGradeFromClassName(className) {
  const s = String(className || '').normalize('NFC').trim();
  const m = s.match(/^([6-9])\s*\//);
  if (!m) return null;
  const g = Number(m[1]);
  return SCHOOL_GRADES.includes(g) ? g : null;
}
