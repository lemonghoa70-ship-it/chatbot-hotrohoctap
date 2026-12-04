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
}
