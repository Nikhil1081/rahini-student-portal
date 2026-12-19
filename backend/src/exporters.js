// CSV, Excel and PDF exports, built on the server from the same queries as the
// admin tables. Cells that start with = + - @ are prefixed with ' so a
// spreadsheet never runs them as formulas.
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { config } from './config.js';

const safe = (v) => {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().replace('T', ' ').slice(0, 16) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return s;
};

export function toCsv(columns, rows, { watermark, headerLines } = {}) {
  const cell = (v) => {
    const s = safe(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\uFEFF' + [...(watermark ? [cell(watermark)] : []), ...(headerLines ? [...headerLines.map(cell), ''] : []), columns.map((c) => cell(c.label)).join(','), ...rows.map((r) => columns.map((c) => cell(r[c.key])).join(','))].join('\r\n');
}

export async function toXlsx(title, columns, rows, { watermark, headerLines } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = config.appName;
  wb.created = new Date();
  const ws = wb.addWorksheet(title.slice(0, 31));
  ws.columns = columns.map((c) => ({ header: c.label, key: c.key, width: c.width || 18 }));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  for (const r of rows) ws.addRow(Object.fromEntries(columns.map((c) => [c.key, safe(r[c.key])])));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  if (headerLines) {
    ws.autoFilter = undefined;
    ws.spliceRows(1, 0, ...headerLines.map((l) => [l]), []);
    ws.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0B3F44' } };
    for (let i = 2; i <= headerLines.length; i++) ws.getRow(i).font = { color: { argb: 'FF4F6563' } };
    ws.getRow(headerLines.length + 2).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: headerLines.length + 2 }];
  }
  if (watermark) {
    ws.autoFilter = undefined;
    ws.spliceRows(1, 0, [watermark]);
    ws.getRow(1).font = { bold: true, color: { argb: 'FFB42318' }, size: 13 };
    ws.views = [{ state: 'frozen', ySplit: headerLines ? headerLines.length + 3 : 2 }];
    ws.headerFooter.oddHeader = `&C&KB42318${watermark}`;
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Landscape A4 table, repeated header on every page, page numbers. */
export function toPdf(title, columns, rows, { watermark, subtitle } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 28, bufferPages: true, info: { Title: title, Author: config.collegeName } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 28;
    const usable = doc.page.width - 56;
    const total = columns.reduce((a, c) => a + (c.width || 18), 0);
    const widths = columns.map((c) => ((c.width || 18) / total) * usable);
    const fontSize = columns.length > 10 ? 6.5 : 7.5;

    const header = () => {
      doc.font('Helvetica-Bold').fontSize(13).fillColor('#0B3F44').text(title, left, 28);
      doc.font('Helvetica').fontSize(8).fillColor('#5B6B6B')
        .text(subtitle || `${config.collegeName} · exported ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ${rows.length} rows · confidential`, left, 46);
      let x = left;
      const y = 64;
      doc.rect(left, y - 2, usable, 16).fill('#E6F0EF');
      doc.font('Helvetica-Bold').fontSize(fontSize).fillColor('#0B3F44');
      columns.forEach((c, i) => { doc.text(c.label, x + 2, y + 2, { width: widths[i] - 4, height: 12, ellipsis: true }); x += widths[i]; });
      return y + 18;
    };

    let y = header();
    doc.font('Helvetica').fontSize(fontSize).fillColor('#1F2A2A');
    rows.forEach((r, ri) => {
      const cells = columns.map((c) => safe(r[c.key]));
      const h = Math.max(12, ...cells.map((s, i) => doc.heightOfString(s, { width: widths[i] - 4 }))) + 4;
      if (y + h > doc.page.height - 36) {
        doc.addPage();
        y = header();
        doc.font('Helvetica').fontSize(fontSize).fillColor('#1F2A2A');
      }
      if (ri % 2) doc.rect(left, y - 1, usable, h).fill('#F8F7F3').fillColor('#1F2A2A');
      let x = left;
      cells.forEach((s, i) => { doc.text(s, x + 2, y + 1, { width: widths[i] - 4 }); x += widths[i]; });
      y += h;
    });

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // the footer must not start a new page
      if (watermark) {
        doc.save();
        doc.rotate(-30, { origin: [doc.page.width / 2, doc.page.height / 2] });
        doc.font('Helvetica-Bold').fontSize(44).fillColor('#B42318').opacity(0.13)
          .text(watermark, -doc.page.width * 0.25, doc.page.height / 2 - 20, { width: doc.page.width * 1.5, align: 'center', lineBreak: false });
        doc.restore();
        doc.opacity(1);
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#B42318').text(watermark, left, 14, { width: usable, align: 'center', lineBreak: false });
      }
      doc.font('Helvetica').fontSize(7).fillColor('#5B6B6B').text(`Page ${i + 1} of ${range.count}`, left, doc.page.height - 24, { width: usable, align: 'right' });
    }
    doc.end();
  });
}
