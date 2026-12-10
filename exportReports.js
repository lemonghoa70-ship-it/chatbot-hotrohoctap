import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableRow,
  TableCell,
  WidthType,
  AlignmentType,
} from 'docx';
import * as XLSX from 'xlsx';
import {
  SAMPLE_EXAM_TEXT,
  extractTextFromDocxBuffer,
  parseExamDocxBuffer,
  parseExamText,
  parseExamExcelArrayBuffer,
  validateParsedQuestions,
  buildSampleExcelArrayBuffer,
  sanitizeSvg,
} from '../examParser.js';

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function formatDateDDMMYYYY(date = new Date()) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

export function formatScopeFileToken(filterGrade, filterClass) {
  if (filterClass) return String(filterClass).trim().replace(/\//g, '-');
  if (filterGrade) return `Khoi-${String(filterGrade).trim()}`;
  return 'Tat-ca';
}

export async function buildBatchPdfDocument(pageElements, scopeToken, dateStr, captureFn = null) {
  const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 10;
  const maxW = pageWidth - margin * 2;
  const maxH = pageHeight - margin * 2;
  const scale = pageElements.length > 15 ? 1.5 : 2;
  const doCapture = captureFn || ((el) => html2canvas(el, {
    scale,
    backgroundColor: '#ffffff',
    useCORS: true,
    logging: false,
  }));

  for (let i = 0; i < pageElements.length; i++) {
    if (i > 0) pdf.addPage();
    const canvas = await doCapture(pageElements[i], i);
    const useJpeg = pageElements.length > 15;
    const imgData = canvas.toDataURL(useJpeg ? 'image/jpeg' : 'image/png', 0.92);
    const ratio = Math.min(maxW / canvas.width, maxH / canvas.height);
    const drawW = canvas.width * ratio;
    const drawH = canvas.height * ratio;
    pdf.addImage(imgData, useJpeg ? 'JPEG' : 'PNG', margin, margin, drawW, drawH);
  }

  const filename = `Phieu_ket_qua_${scopeToken}_${dateStr}.pdf`;
  return { pdf, filename };
}

export async function exportBatchPdfSequential(renderPageElFn, count, scopeToken, dateStr) {
  const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
  const margin = 10;
  const maxW = 210 - margin * 2;
  const maxH = 297 - margin * 2;
  const scale = count > 15 ? 1.5 : 2;
  const useJpeg = count > 15;

  for (let i = 0; i < count; i++) {
    if (i > 0) pdf.addPage();
    const el = await renderPageElFn(i);
    const canvas = await html2canvas(el, {
      scale,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false,
    });
    const imgData = canvas.toDataURL(useJpeg ? 'image/jpeg' : 'image/png', 0.92);
    const ratio = Math.min(maxW / canvas.width, maxH / canvas.height);
    pdf.addImage(imgData, useJpeg ? 'JPEG' : 'PNG', margin, margin, canvas.width * ratio, canvas.height * ratio);
  }

  const filename = `Phieu_ket_qua_${scopeToken}_${dateStr}.pdf`;
  pdf.save(filename);
  return filename;
}

export async function exportBatchPdf(pageElements, scopeToken, dateStr) {
  const { pdf, filename } = await buildBatchPdfDocument(pageElements, scopeToken, dateStr);
  pdf.save(filename);
  return filename;
}

export function buildBatchWordDocument(reportRows, scopeToken, dateStr) {
  const children = [];

  reportRows.forEach((row, idx) => {
    const p = row.profile || {};
    children.push(
      new Paragraph({
        pageBreakBefore: idx > 0,
        alignment: AlignmentType.CENTER,
        children: [
          new TextRun({ text: 'TRƯỜNG THCS HIỆP PHƯỚC · TRỢ GIẢNG AI TOÁN THCS', bold: true, size: 22 }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 160 },
        children: [
          new TextRun({ text: 'PHIẾU NHẬN XÉT QUÁ TRÌNH HỌC TẬP & LÀM BÀI', bold: true, size: 26 }),
        ],
      }),
      new Paragraph({
        spacing: { after: 120 },
        children: [
          new TextRun({ text: `Họ và tên: ${p.full_name || '—'}    |    Lớp: ${p.class_name || '—'}    |    Ngày xuất: ${dateStr}`, size: 22 }),
        ],
      }),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: ['Câu hỏi AI', 'Chấm bài ảnh', 'Lượt tự luyện', 'Điểm trung bình'].map(
              (h) =>
                new TableCell({
                  children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: h, bold: true, size: 20 })] })],
                })
            ),
          }),
          new TableRow({
            children: [
              String(row.qCount),
              String(row.imgCount),
              String(row.qzCount),
              row.avgScore !== null ? String(row.avgScore) : '—',
            ].map(
              (val) =>
                new TableCell({
                  children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: val, size: 22 })] })],
                })
            ),
          }),
        ],
      }),
      new Paragraph({
        spacing: { before: 180, after: 80 },
        children: [new TextRun({ text: 'Kết quả các bài luyện tập / kiểm tra:', bold: true, size: 22 })],
      })
    );

    if (row.examScores && row.examScores.length > 0) {
      for (const ex of row.examScores) {
        children.push(
          new Paragraph({
            spacing: { after: 60 },
            children: [new TextRun({ text: `• ${ex.title}: ${ex.score}/${ex.total}`, size: 21 })],
          })
        );
      }
    } else {
      children.push(
        new Paragraph({
          spacing: { after: 60 },
          children: [new TextRun({ text: '• Chưa có điểm bài kiểm tra/luyện tập nào.', italics: true, size: 21 })],
        })
      );
    }

    children.push(
      new Paragraph({
        spacing: { before: 180, after: 80 },
        children: [new TextRun({ text: 'Nhận xét của giáo viên (có thể chỉnh sửa trước khi in):', bold: true, size: 22 })],
      }),
      new Paragraph({
        spacing: { after: 200 },
        children: [new TextRun({ text: row.comment || row.autoComment || '', size: 21 })],
      }),
      new Paragraph({
        alignment: AlignmentType.RIGHT,
        spacing: { before: 240 },
        children: [new TextRun({ text: 'Giáo viên bộ môn Toán (Ký, ghi rõ họ tên)', italics: true, size: 20 })],
      })
    );
  });

  const doc = new Document({
    sections: [{ properties: {}, children }],
  });
  const filename = `Phieu_ket_qua_${scopeToken}_${dateStr}.docx`;
  return { doc, filename };
}

export async function exportBatchWord(reportRows, scopeToken, dateStr) {
  const { doc, filename } = buildBatchWordDocument(reportRows, scopeToken, dateStr);
  const blob = await Packer.toBlob(doc);
  triggerBlobDownload(blob, filename);
  return filename;
}

export function exportBatchExcel(reportRows, scopeToken, dateStr) {
  const allExamTitles = [];
  const titleSet = new Set();
  for (const row of reportRows) {
    for (const ex of row.examScores || []) {
      if (ex.title && !titleSet.has(ex.title)) {
        titleSet.add(ex.title);
        allExamTitles.push(ex.title);
      }
    }
  }

  const sheetRows = reportRows.map((row, idx) => {
    const p = row.profile || {};
    const record = {
      STT: idx + 1,
      'Họ và tên': p.full_name || '',
      'Lớp': p.class_name || '',
    };
    const scoreByTitle = new Map((row.examScores || []).map((e) => [e.title, `${e.score}/${e.total}`]));
    for (const title of allExamTitles) {
      record[`Điểm: ${title}`] = scoreByTitle.get(title) || '—';
    }
    record['Điểm trung bình'] = row.avgScore !== null ? row.avgScore : '—';
    record['Số lượt tự luyện'] = row.qzCount || 0;
    record['Số câu hỏi AI'] = row.qCount || 0;
    record['Chấm bài ảnh'] = row.imgCount || 0;
    return record;
  });

  const ws = XLSX.utils.json_to_sheet(sheetRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Tong_hop');
  const filename = `Tong_hop_${scopeToken}_${dateStr}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

async function downloadSampleExamWord() {
  const lines = SAMPLE_EXAM_TEXT.split('\n');
  const doc = new Document({
    sections: [{
      children: lines.map((line) => new Paragraph({ children: [new TextRun(line)] })),
    }],
  });
  const blob = await Packer.toBlob(doc);
  triggerBlobDownload(blob, 'Mau_De_Kiem_Tra.docx');
}

function downloadSampleExamExcel() {
  const arr = buildSampleExcelArrayBuffer();
  const blob = new Blob([arr], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBlobDownload(blob, 'Mau_De_Kiem_Tra.xlsx');
}

function shortenExamSlug(title) {
  const ascii = String(title || 'De_kiem_tra')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (ascii || 'De_kiem_tra').slice(0, 28);
}

export function buildExamReportFilename(examTitle, className, grade, ext) {
  const shortTitle = shortenExamSlug(examTitle);
  const clsTok = className ? String(className).trim().replace(/\//g, '-') : `Khoi_${grade || 9}`;
  const dateStr = formatDateDDMMYYYY(new Date());
  return `Phieu_diem_${shortTitle}_${clsTok}_${dateStr}.${ext}`;
}

export async function exportExamScorePdfSequential(renderPageElFn, count, examTitle, className, grade) {
  const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
  const margin = 10;
  const maxW = 210 - margin * 2;
  const maxH = 297 - margin * 2;
  const scale = count > 15 ? 1.5 : 2;
  const useJpeg = count > 15;

  for (let i = 0; i < count; i++) {
    if (i > 0) pdf.addPage();
    const el = await renderPageElFn(i);
    const canvas = await html2canvas(el, {
      scale,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false,
    });
    const imgData = canvas.toDataURL(useJpeg ? 'image/jpeg' : 'image/png', 0.92);
    const ratio = Math.min(maxW / canvas.width, maxH / canvas.height);
    pdf.addImage(imgData, useJpeg ? 'JPEG' : 'PNG', margin, margin, canvas.width * ratio, canvas.height * ratio);
  }

  const filename = buildExamReportFilename(examTitle, className, grade, 'pdf');
  pdf.save(filename);
  return { filename, pageCount: pdf.getNumberOfPages() };
}

export function buildExamScoreWordDocument(report) {
  const FONT = 'Times New Roman';
  const SIZE = 26; // 13pt
  const tr = (text, opts = {}) => new TextRun({ text: String(text ?? ''), font: FONT, size: SIZE, color: '000000', ...opts });
  const p = (runs, opts = {}) => new Paragraph({ children: Array.isArray(runs) ? runs : [tr(runs)], spacing: { after: 80 }, ...opts });
  const cell = (text, opts = {}) => new TableCell({
    children: [new Paragraph({ children: [tr(text, opts.bold ? { bold: true } : {})], spacing: { after: 40 } })],
    width: opts.width ? { size: opts.width, type: WidthType.PERCENTAGE } : undefined,
  });

  const exam = report.exam || {};
  const sum = report.summary || {};
  const clsLabel = report.className ? `Lớp ${report.className}` : `Tất cả lớp (Khối ${exam.grade || 9})`;
  const children = [];

  // Trang 1: Tổng hợp lớp
  children.push(
    p([tr('TRƯỜNG THCS HIỆP PHƯỚC – TỔNG HỢP ĐIỂM BÀI KIỂM TRA MÔN TOÁN', { bold: true })], { alignment: AlignmentType.CENTER }),
    p([tr(`Đề kiểm tra: ${exam.title || ''} (${clsLabel})`, { bold: true })], { alignment: AlignmentType.CENTER, spacing: { after: 160 } }),
    p(`Sĩ số: ${sum.totalStudents ?? 0} | Đã làm: ${sum.attemptedCount ?? 0} | Chưa làm: ${sum.notAttemptedCount ?? 0}`),
    sum.notAttemptedNames?.length ? p(`Học sinh chưa làm: ${sum.notAttemptedNames.join(', ')}`) : p('Tất cả học sinh đã hoàn thành bài kiểm tra.'),
    p(`Điểm trung bình: ${sum.avgScore10 ?? '—'} | Cao nhất: ${sum.maxScore10 ?? '—'} | Thấp nhất: ${sum.minScore10 ?? '—'}`),
    p(`Phân loại: Giỏi (≥8): ${sum.levels?.gioi ?? 0} | Khá (6,5–<8): ${sum.levels?.kha ?? 0} | Trung bình (5–<6,5): ${sum.levels?.tb ?? 0} | Yếu (<5): ${sum.levels?.yeu ?? 0}`),
    p([tr('Tỉ lệ làm đúng từng câu:', { bold: true })], { spacing: { before: 120, after: 60 } }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [cell('Câu', { bold: true, width: 10 }), cell('Nội dung', { bold: true, width: 55 }), cell('Tỉ lệ đúng', { bold: true, width: 15 }), cell('Ghi chú', { bold: true, width: 20 })],
        }),
        ...(report.questionStats || []).map((qs) => new TableRow({
          children: [
            cell(`Câu ${qs.qNumber}`),
            cell(qs.prompt),
            cell(`${qs.correctRate}% (${qs.correctCount}/${qs.attemptedCount})`),
            cell(qs.isTopWrong ? 'Sai nhiều nhất' : ''),
          ],
        })),
      ],
    })
  );

  if (report.flaggedAttempts?.length) {
    children.push(p([tr('Bài có cờ "Cần xem lại":', { bold: true })], { spacing: { before: 140, after: 60 } }));
    for (const f of report.flaggedAttempts) {
      children.push(p(`• ${f.fullName} (${f.className}): ${(f.reasons || []).join('; ')}`));
    }
  }

  // Trang 2..1+N: Phiếu từng học sinh
  for (const st of report.studentReports || []) {
    children.push(
      p([tr('TRƯỜNG THCS HIỆP PHƯỚC – PHIẾU ĐIỂM BÀI KIỂM TRA MÔN TOÁN', { bold: true })], { pageBreakBefore: true, alignment: AlignmentType.CENTER }),
      p([tr(`Đề: ${exam.title || ''}`, { bold: true })], { alignment: AlignmentType.CENTER, spacing: { after: 120 } }),
      p(`Họ và tên: ${st.fullName} | Lớp: ${st.className} | Ngày làm: ${st.attempted && st.submittedAt ? new Date(st.submittedAt).toLocaleString('vi-VN') : 'Chưa làm bài'}`)
    );

    if (!st.attempted) {
      children.push(p([tr('Trạng thái: Chưa làm bài', { bold: true })], { spacing: { before: 80, after: 100 } }));
    } else {
      children.push(
        p(`Điểm (thang 10): ${st.score10}/10 | Số câu đúng: ${st.score}/${st.total} | Thời gian làm: ${st.durationSeconds}s | Số lần rời trang: ${st.leaveCount}`)
      );
      if (sum.detailLocked) {
        children.push(p('Bảng đáp án chi tiết chỉ in được sau giờ đóng đề.'));
      } else if (st.items?.length) {
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                children: [
                  cell('Câu', { bold: true, width: 8 }),
                  cell('Nội dung tóm tắt', { bold: true, width: 37 }),
                  cell('Em chọn', { bold: true, width: 20 }),
                  cell('Đáp án đúng', { bold: true, width: 20 }),
                  cell('Kết quả', { bold: true, width: 15 }),
                ],
              }),
              ...st.items.map((it) => new TableRow({
                children: [
                  cell(String(it.qNumber)),
                  cell(it.promptSummary),
                  cell(it.chosenOption),
                  cell(it.correctOption),
                  cell(it.isCorrect ? 'Đúng' : 'Sai'),
                ],
              })),
            ],
          })
        );
      }
    }

    children.push(
      p([tr('Nhận xét của giáo viên:', { bold: true })], { spacing: { before: 140, after: 60 } }),
      p(st.teacherComment || '(Chưa có nhận xét)'),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              new TableCell({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [tr('Giáo viên bộ môn', { bold: true })] })], width: { size: 50, type: WidthType.PERCENTAGE } }),
              new TableCell({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [tr('Phụ huynh học sinh', { bold: true })] })], width: { size: 50, type: WidthType.PERCENTAGE } }),
            ],
          }),
        ],
      })
    );
  }

  const doc = new Document({ sections: [{ properties: {}, children }] });
  const filename = buildExamReportFilename(exam.title, report.className, exam.grade, 'docx');
  return { doc, filename };
}

export async function exportExamScoreWord(report) {
  const { doc, filename } = buildExamScoreWordDocument(report);
  const blob = await Packer.toBlob(doc);
  triggerBlobDownload(blob, filename);
  return filename;
}

export function exportExamScoreExcel(report) {
  const exam = report.exam || {};
  const qCount = report.questionStats?.length || exam.questionCount || 0;
  const rows = (report.studentReports || []).map((st, idx) => {
    const rec = {
      STT: idx + 1,
      'Họ và tên': st.fullName,
      'Lớp': st.className,
      'Điểm (thang 10)': st.attempted ? st.score10 : 'Chưa làm bài',
      'Số câu đúng': st.attempted ? `${st.score}/${st.total}` : '—',
    };
    for (let qi = 0; qi < qCount; qi++) {
      const it = st.items?.[qi];
      rec[`Câu ${qi + 1}`] = st.attempted ? (it?.isCorrect ? 'Đúng' : 'Sai') : '—';
    }
    rec['Thời gian (s)'] = st.attempted ? st.durationSeconds : '—';
    rec['Rời trang'] = st.attempted ? st.leaveCount : '—';
    rec['Cờ giám sát'] = st.attempted ? (st.needsReview ? (st.reviewReasons || []).join('; ') : 'Bình thường') : 'Chưa làm';
    rec['Nhận xét GV'] = st.teacherComment || '';
    return rec;
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Phieu_diem');
  const filename = buildExamReportFilename(exam.title, report.className, exam.grade, 'xlsx');
  XLSX.writeFile(wb, filename);
  return filename;
}

export function exportClassMasteryExcel(matrixData, onlyNeedSupport = false) {
  const lessons = Array.isArray(matrixData?.lessons) ? matrixData.lessons : [];
  let students = Array.isArray(matrixData?.students) ? matrixData.students : [];
  if (onlyNeedSupport) {
    students = students.filter((s) => Boolean(s.needsSupport));
  }
  const rows = students.map((st, idx) => {
    const rec = {
      STT: idx + 1,
      'Họ và tên': st.full_name || '',
      'Lớp': st.class_name || '',
      'Cần hỗ trợ': st.needsSupport ? 'Cần hỗ trợ' : 'Ổn định',
      'Tổng số câu (30 ngày)': st.totalQuestions || 0,
      'Tỉ lệ đúng chung (%)': st.totalQuestions > 0 ? `${st.overallAccuracyPct}%` : '—',
    };
    lessons.forEach((les) => {
      const cell = st.cells?.[les.lessonKey];
      const colName = les.shortLabelVi || les.titleVi || les.lessonKey;
      if (!cell || !cell.totalQuestions) {
        rec[colName] = 'Chưa làm';
      } else {
        rec[colName] = `${cell.masteryLabelVi} (${cell.correctQuestions}/${cell.totalQuestions} - ${cell.accuracyPct}%)`;
      }
    });
    return rec;
  });
  const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ 'Thông báo': 'Chưa có dữ liệu học sinh phù hợp' }]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Muc_do_nam_vung');
  const clsToken = formatScopeFileToken(matrixData?.grade || '', matrixData?.className || '');
  const filename = `Muc_do_nam_vung_${clsToken}_${formatDateDDMMYYYY()}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

if (typeof window !== 'undefined') {
  window.ReportExporter = {
    formatDateDDMMYYYY,
    formatScopeFileToken,
    exportBatchPdf,
    exportBatchPdfSequential,
    exportBatchWord,
    exportBatchExcel,
  };
  window.ExamImportTools = {
    SAMPLE_EXAM_TEXT,
    extractTextFromDocxBuffer,
    parseExamDocxBuffer,
    parseExamText,
    parseExamExcelArrayBuffer,
    validateParsedQuestions,
    sanitizeSvg,
    downloadSampleExamWord,
    downloadSampleExamExcel,
  };
  window.ExamScoreExporter = {
    buildExamReportFilename,
    exportExamScorePdfSequential,
    exportExamScoreWord,
    exportExamScoreExcel,
    exportClassMasteryExcel,
  };
}
