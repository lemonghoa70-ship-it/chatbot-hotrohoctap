import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const _req = createRequire(import.meta.url);
function loadCjs(filePath) {
  const resolved = path.resolve(filePath);
  const mod = { exports: {} };
  const localReq = (id) => id.startsWith('.')
    ? loadCjs(path.resolve(path.dirname(resolved), id.endsWith('.js') ? id : id + '.js'))
    : _req(id);
  vm.runInNewContext(fs.readFileSync(resolved, 'utf8'), {
    module: mod, exports: mod.exports, require: localReq,
    __filename: resolved, __dirname: path.dirname(resolved), console, process, Buffer,
  });
  return mod.exports;
}
const S = loadCjs('./gradeScope.js');
let pass = 0, total = 0;
function t(name, fn) { total++; try { fn(); pass++; console.log('✓', name); } catch (e) { console.log('✗', name, '-', e.message); } }
const bad = (g, a, q='') => !S.checkGradeViolation(g, a, q).ok;

t('Dữ liệu đủ 4 khối, đúng số bài', () => {
  assert.deepStrictEqual([6,7,8,9].map(g => S.CURRICULUM[g].chapters.reduce((s,c)=>s+c.lessons.length,0)), [43,37,39,32]);
});
t('Lớp 6: lời giải tìm x bằng quan hệ phép tính là hợp lệ', () => {
  assert(!bad(6, '3x = 20 - 5 = 15, nên x = 15 : 3 = 5.'));
});
t('Lớp 6: dùng "phương trình" bị phát hiện', () => assert(bad(6, 'Giải phương trình 3x + 5 = 20')));
t('Lớp 6: căn bậc hai bị phát hiện', () => assert(bad(6, 'Ta có $\\sqrt{16} = 4$')));
t('Lớp 6: tập hợp {x ∈ N | x < 5} không bị nhầm là trị tuyệt đối', () => assert(!bad(6, 'A = {x ∈ N | x < 5}')));
t('Lớp 6: học sinh hỏi trực tiếp căn bậc hai thì không tính vi phạm', () => assert(!bad(6, 'Căn bậc hai em sẽ học ở lớp 7', 'căn bậc hai của 16 là bao nhiêu')));
t('Lớp 7: dãy tỉ số bằng nhau hợp lệ', () => assert(!bad(7, 'Theo tính chất dãy tỉ số bằng nhau: a/2 = b/3 = c/5 = 100/10 = 10')));
t('Lớp 7: Pythagore bị phát hiện', () => assert(bad(7, 'Theo định lí Pythagore, BC² = 3² + 4² = 25')));
t('Lớp 7: lập phương trình bị phát hiện', () => assert(bad(7, 'Gọi số kẹo là x, ta lập phương trình 2x + 3x + 5x = 100')));
t('Lớp 8: phân tích nhân tử hợp lệ', () => assert(!bad(8, '$x^2-5x+6=(x-2)(x-3)=0$ nên x = 2 hoặc x = 3')));
t('Lớp 8: Δ bị phát hiện', () => assert(bad(8, '$\\Delta = 25 - 24 = 1$')));
t('Lớp 8: hệ phương trình bị phát hiện', () => assert(bad(8, 'Ta có hệ phương trình gồm hai ẩn')));
t('Lớp 8: chữ "học sinh" không bị nhầm là sin', () => assert(!bad(8, 'Học sinh lớp 8 tính được BC = 5 nhờ Pythagore')));
t('Lớp 8: sin A bị phát hiện', () => assert(bad(8, 'sin A = 3/5')));
t('Lớp 9: Δ hợp lệ', () => assert(!bad(9, '$\\Delta = 1 > 0$, phương trình có hai nghiệm')));
t('Lớp 9: đạo hàm (THPT) bị phát hiện', () => assert(bad(9, 'Lấy đạo hàm hai vế')));
t('Chỉ dẫn lớp 7 nêu Pythagore lớp 8', () => { const s = S.buildScopeInstruction(7); assert(/Pythagore \(lớp 8/.test(s) && /KHÔNG lập phương trình/.test(s)); });
t('Thuật ngữ song ngữ lớp 9 có "nghiệm"', () => assert(S.glossaryFor(9, 'phương trình có nghiệm').some(v => v.vi === 'nghiệm')));
console.log(`\n${pass}/${total} đạt`);
process.exit(pass === total ? 0 : 1);
