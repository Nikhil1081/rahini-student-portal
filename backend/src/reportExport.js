// FINAL REFERRAL REPORT exports: PDF (cover page, executive summary, charts,
// tables, sign-off, page numbers), Excel, CSV and a print-ready A4 web page.
// Reports that include demonstration records carry a watermark on every page.
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { config } from './config.js';
import { fmtDate, fmtDateTime } from './dates.js';
import { toCsv } from './exporters.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const LOGO = path.join(here, '..', 'assets', 'logo.png');
const logo = existsSync(LOGO) ? readFileSync(LOGO) : null;
export const WATERMARK = 'DEMO DATA — NOT FOR OFFICIAL USE';
const STATUS_LABEL = { draft: 'Draft', under_review: 'Under Review', approved: 'Approved', finalized: 'Finalized' };
const SCOPE_LABEL = { real: 'Real data only', demo: 'Demonstration data only', all: 'Real and demonstration data' };
const INK = '#0B3F44';
const MUTED = '#5B6B6B';
const BRAND = '#0F5C63';
const ACCENT = '#E07A2E';

const safe = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return s;
};

/** Everything the exporters need, in display form. */
export function reportView({ report, data, names = {} }) {
  const c = report.content || {};
  const sRem = c.studentRemarks || {};
  const rRem = c.referralRemarks || {};
  const s = data.summary;
  return {
    reportNo: report.report_no,
    title: report.title,
    status: STATUS_LABEL[report.status] || report.status,
    version: report.version,
    period: `${fmtDate(data.period.from)} to ${fmtDate(data.period.to)}`,
    scope: SCOPE_LABEL[data.scope] || data.scope,
    demo: Boolean(data.containsDemo),
    generatedAt: fmtDateTime(new Date()),
    dataAsOf: fmtDateTime(data.computedAt),
    lastModified: fmtDateTime(report.updated_at),
    preparedBy: names.prepared ? `${names.prepared}${report.prepared_at ? `, ${fmtDateTime(report.prepared_at)}` : ''}` : '',
    reviewedBy: names.reviewed ? `${names.reviewed}${report.reviewed_at ? `, ${fmtDateTime(report.reviewed_at)}` : ''}` : '',
    approvedBy: names.approved ? `${names.approved}${report.approved_at ? `, ${fmtDateTime(report.approved_at)}` : ''}` : '',
    finalizedBy: names.finalized ? `${names.finalized}${report.finalized_at ? `, ${fmtDateTime(report.finalized_at)}` : ''}` : '',
    kpis: [
      ['Total existing students', s.totalExistingStudents],
      ['Total referred students', s.totalReferredStudents],
      ['Interested students', s.interested],
      ['Students contacted', s.contacted],
      ['Pending follow-ups', s.pendingFollowUps],
      ['Overdue follow-ups', s.overdueFollowUps],
      ['Counselling completed', s.counsellingCompleted],
      ['Applications submitted', s.applicationsSubmitted],
      ['Confirmed admissions', s.confirmedAdmissions],
      ['Rejected admissions', s.rejectedAdmissions],
      ['Overall conversion', `${s.conversionRate}%`]
    ],
    funnel: [
      ['Referred', s.totalReferredStudents], ['Contacted', s.contacted], ['Counselling completed', s.counsellingCompleted],
      ['Application submitted', s.applicationsSubmitted], ['Admission confirmed', s.confirmedAdmissions]
    ],
    top: [...data.studentWise].sort((a, b) => b.confirmed - a.confirmed || b.total - a.total).slice(0, 10).map((r) => [r.name, r.total, r.confirmed]),
    notes: [
      ['Management observations', c.observations || ''],
      ['Recommendations', c.recommendations || ''],
      ['Report notes', c.notes || '']
    ],
    studentCols: [
      ['serial', 'S.No', 5], ['studentId', 'Student ID', 13], ['name', 'Existing student', 17], ['email', 'Email ID', 24], ['phone', 'Phone', 13],
      ['total', 'Total referrals', 7], ['interested', 'Interested', 7], ['contacted', 'Contacted', 7], ['confirmed', 'Confirmed', 7],
      ['pending', 'Pending', 7], ['rejected', 'Rejected / not interested', 9], ['conversion', 'Conversion %', 7], ['ownerRemarks', 'Owner remarks', 22]
    ],
    students: data.studentWise.map((r) => ({ ...r, conversion: `${r.conversion}%`, ownerRemarks: sRem[r.id] || '' })),
    detailCols: [
      ['serial', 'S.No', 5], ['name', 'Referred student', 16], ['email', 'Email ID', 23], ['phone', 'Phone', 13], ['course', 'Interested course', 10],
      ['referredBy', 'Referred by', 15], ['referralDate', 'Referral date', 10], ['followUp', 'Follow-up date', 10], ['status', 'Admission status', 13],
      ['confirmedAt', 'Admission confirmation', 11], ['remarks', 'Counselling remarks', 22], ['ownerRemarks', 'Owner remarks', 18]
    ],
    details: data.detailed.map((r, i) => ({
      serial: i + 1, name: r.name, email: r.email, phone: r.phone, course: (r.interestedCourse || '').split(' · ')[0], referredBy: r.referredBy,
      referralDate: fmtDate(r.referralAt), followUp: fmtDate(r.followUpDate), status: r.admissionStatusLabel,
      confirmedAt: fmtDate(r.admissionConfirmedAt), remarks: r.remarks, ownerRemarks: rRem[r.id] || ''
    }))
  };
}

/* ============================== PDF ============================== */
export function reportPdf(v) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `${v.reportNo} ${v.title}`, Author: config.collegeName, Subject: 'Final Referral Report' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const W = () => doc.page.width - 80;

    // ---- Cover page
    if (logo) doc.image(logo, 40, 60, { width: 200 });
    doc.moveDown(6);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(ACCENT).text(config.collegeName.toUpperCase(), 40, 170, { characterSpacing: 1 });
    doc.font('Helvetica-Bold').fontSize(30).fillColor(INK).text('FINAL REFERRAL REPORT', 40, 192);
    doc.font('Helvetica').fontSize(15).fillColor(BRAND).text(v.title, 40, 232, { width: W() });
    let y = 290;
    const meta = [['Report ID', v.reportNo], ['Reporting period', v.period], ['Data included', v.scope], ['Report status', `${v.status} (version ${v.version})`],
      ['Report generated', `${v.generatedAt} IST`], ['Figures calculated', `${v.dataAsOf} IST`], ['Last modified', `${v.lastModified} IST`],
      ['Prepared by', v.preparedBy || '—'], ['Reviewed by', v.reviewedBy || '—'], ['Approved by', v.approvedBy || '—']];
    for (const [k, val] of meta) {
      doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(k, 40, y, { width: 140 });
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(val, 180, y, { width: W() - 140 });
      y += 22;
    }
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text('Confidential: contains personal contact details of students. For college management use only. All figures are calculated from the student records; they cannot be edited by hand.', 40, doc.page.height - 110, { width: W() });

    // ---- Executive summary
    doc.addPage();
    heading(doc, 'Executive summary');
    y = 82;
    const colW = (W() - 20) / 3;
    v.kpis.forEach(([k, val], i) => {
      const x = 40 + (i % 3) * (colW + 10);
      const yy = y + Math.floor(i / 3) * 58;
      doc.roundedRect(x, yy, colW, 50, 6).fillAndStroke('#F3F7F6', '#D7E3E1');
      doc.font('Helvetica-Bold').fontSize(18).fillColor(INK).text(String(val), x + 10, yy + 8, { width: colW - 20 });
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(k, x + 10, yy + 32, { width: colW - 20 });
    });
    y += Math.ceil(v.kpis.length / 3) * 58 + 14;
    y = barChart(doc, 'Referral-to-admission conversion funnel', v.funnel, y, BRAND);
    y = barChart(doc, 'Top referrers (confirmed admissions / total referrals)', v.top.map(([n, t, c]) => [n, t, c]), y + 8, ACCENT, true);

    // ---- Notes
    doc.addPage();
    heading(doc, 'Management observations, recommendations and notes');
    y = 82;
    for (const [k, text] of v.notes) {
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(k, 40, y);
      y = doc.y + 4;
      doc.font('Helvetica').fontSize(10).fillColor('#1F2A2A').text(text || 'None recorded.', 40, y, { width: W() });
      y = doc.y + 16;
    }

    // ---- Tables (landscape)
    table(doc, 'Student-wise referral report', v.studentCols, v.students);
    table(doc, 'Detailed referral report', v.detailCols, v.details);

    // ---- Sign-off
    doc.addPage({ size: 'A4', layout: 'portrait', margin: 40 });
    heading(doc, 'Review and approval');
    y = 90;
    for (const [role, who] of [['Prepared by', v.preparedBy], ['Reviewed by', v.reviewedBy], ['Approved by (Rahini College owner)', v.approvedBy]]) {
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(role, 40, y);
      doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(who || 'Name: ______________________________', 40, y + 16);
      doc.moveTo(40, y + 62).lineTo(260, y + 62).strokeColor('#8AA4A1').stroke();
      doc.moveTo(320, y + 62).lineTo(500, y + 62).stroke();
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text('Signature', 40, y + 66).text('Date', 320, y + 66);
      y += 110;
    }

    // ---- Footer, page numbers and watermark on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // writing in the footer area must not start a new page
      const pw = doc.page.width;
      const ph = doc.page.height;
      if (v.demo) {
        doc.save();
        doc.rotate(-35, { origin: [pw / 2, ph / 2] });
        doc.font('Helvetica-Bold').fontSize(pw > ph ? 40 : 30).fillColor('#B42318').opacity(0.14)
          .text(WATERMARK, -pw * 0.25, ph / 2 - 20, { width: pw * 1.5, align: 'center', lineBreak: false });
        doc.restore();
        doc.opacity(1);
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#B42318').text(WATERMARK, 40, 18, { width: pw - 80, align: 'center', lineBreak: false });
      }
      doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
        .text(`${config.collegeName} · ${v.reportNo} · ${v.status} v${v.version} · generated ${v.generatedAt} IST`, 40, ph - 28, { width: pw - 200, lineBreak: false })
        .text(`Page ${i + 1} of ${range.count}`, pw - 160, ph - 28, { width: 120, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

function heading(doc, text) {
  doc.font('Helvetica-Bold').fontSize(17).fillColor(INK).text(text, 40, 44);
  doc.moveTo(40, 68).lineTo(doc.page.width - 40, 68).strokeColor(ACCENT).lineWidth(1.5).stroke().lineWidth(1);
}

/** Horizontal bars; `pair` draws a second (smaller) value inside each bar. */
function barChart(doc, title, rows, y, color, pair = false) {
  if (y > doc.page.height - 160) { doc.addPage(); heading(doc, 'Charts'); y = 82; }
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(title, 40, y);
  y += 18;
  const max = Math.max(1, ...rows.map((r) => r[1]));
  const labelW = 150;
  const barW = doc.page.width - 80 - labelW - 50;
  for (const r of rows) {
    if (y > doc.page.height - 60) { doc.addPage(); y = 50; }
    doc.font('Helvetica').fontSize(8.5).fillColor('#1F2A2A').text(String(r[0]), 40, y + 2, { width: labelW - 6, height: 11, ellipsis: true });
    const w = Math.max(1, (r[1] / max) * barW);
    doc.rect(40 + labelW, y, w, 12).fill(color);
    if (pair) doc.rect(40 + labelW, y, Math.max(0, (r[2] / max) * barW), 12).fill(INK);
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(pair ? `${r[2]} / ${r[1]}` : String(r[1]), 40 + labelW + w + 4, y + 2, { width: 60, lineBreak: false });
    y += 17;
  }
  if (!rows.length) { doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('No data in this period.', 40, y); y += 16; }
  return y + 6;
}

function table(doc, title, cols, rows) {
  doc.addPage({ size: 'A4', layout: 'landscape', margin: 28 });
  const left = 28;
  const usable = doc.page.width - 56;
  const total = cols.reduce((a, c) => a + c[2], 0);
  const widths = cols.map((c) => (c[2] / total) * usable);
  const fs = 6.8;
  const head = (cont) => {
    doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(`${title}${cont ? ' (continued)' : ''}`, left, 34);
    let x = left;
    const y = 56;
    const hh = Math.max(...cols.map((c, i) => doc.font('Helvetica-Bold').fontSize(fs).heightOfString(c[1], { width: widths[i] - 4 }))) + 6;
    doc.rect(left, y - 2, usable, hh).fill('#E6F0EF');
    doc.font('Helvetica-Bold').fontSize(fs).fillColor(INK);
    cols.forEach((c, i) => { doc.text(c[1], x + 2, y + 1, { width: widths[i] - 4 }); x += widths[i]; });
    return y + hh + 2;
  };
  let y = head(false);
  doc.font('Helvetica').fontSize(fs).fillColor('#1F2A2A');
  if (!rows.length) doc.text('No records in this period.', left, y);
  rows.forEach((r, ri) => {
    const cells = cols.map((c) => safe(r[c[0]]));
    const h = Math.max(11, ...cells.map((s, i) => doc.heightOfString(s, { width: widths[i] - 4 }))) + 4;
    if (y + h > doc.page.height - 40) {
      doc.addPage({ size: 'A4', layout: 'landscape', margin: 28 });
      y = head(true);
      doc.font('Helvetica').fontSize(fs).fillColor('#1F2A2A');
    }
    if (ri % 2) doc.rect(left, y - 1, usable, h).fill('#F8F7F3').fillColor('#1F2A2A');
    let x = left;
    cells.forEach((s, i) => { doc.text(s, x + 2, y + 1, { width: widths[i] - 4 }); x += widths[i]; });
    y += h;
  });
}

/* ============================== Excel ============================== */
export async function reportXlsx(v) {
  const wb = new ExcelJS.Workbook();
  wb.creator = config.collegeName;
  wb.created = new Date();
  const banner = (ws, cols) => {
    if (!v.demo) return;
    ws.spliceRows(1, 0, [WATERMARK]);
    ws.mergeCells(1, 1, 1, cols);
    ws.getRow(1).font = { bold: true, color: { argb: 'FFB42318' }, size: 13 };
    ws.headerFooter.oddHeader = `&C&"Arial,Bold"&KB42318${WATERMARK}`;
  };
  const sum = wb.addWorksheet('Summary');
  sum.columns = [{ width: 34 }, { width: 60 }];
  sum.addRow([`${config.collegeName} — FINAL REFERRAL REPORT`]).font = { bold: true, size: 14 };
  for (const [k, val] of [['Report ID', v.reportNo], ['Title', v.title], ['Reporting period', v.period], ['Data included', v.scope],
    ['Status', `${v.status} (version ${v.version})`], ['Generated', `${v.generatedAt} IST`], ['Last modified', `${v.lastModified} IST`],
    ['Prepared by', v.preparedBy], ['Reviewed by', v.reviewedBy], ['Approved by', v.approvedBy]]) sum.addRow([k, safe(val)]);
  sum.addRow([]);
  sum.addRow(['Executive summary']).font = { bold: true, size: 12 };
  for (const [k, val] of v.kpis) sum.addRow([k, val]);
  sum.addRow([]);
  sum.addRow(['Conversion funnel']).font = { bold: true, size: 12 };
  for (const [k, val] of v.funnel) sum.addRow([k, val]);
  sum.addRow([]);
  for (const [k, text] of v.notes) { sum.addRow([k]).font = { bold: true }; sum.addRow([safe(text) || 'None recorded.']); }
  sum.addRow([]);
  sum.addRow(['Signature (prepared by)', '']);
  sum.addRow(['Signature (reviewed by)', '']);
  sum.addRow(['Owner approval and signature', '']);
  banner(sum, 2);
  const sheet = (name, cols, rows) => {
    const ws = wb.addWorksheet(name);
    ws.columns = cols.map(([key, label, w]) => ({ header: label, key, width: Math.max(8, w * 1.2) }));
    ws.getRow(1).font = { bold: true };
    for (const r of rows) ws.addRow(Object.fromEntries(cols.map(([k]) => [k, typeof r[k] === 'number' ? r[k] : safe(r[k])])));
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    banner(ws, cols.length);
    if (v.demo) { ws.autoFilter = undefined; ws.views = [{ state: 'frozen', ySplit: 2 }]; }
  };
  sheet('Student-wise', v.studentCols, v.students);
  sheet('Detailed', v.detailCols, v.details);
  for (const ws of wb.worksheets) {
    ws.pageSetup = { paperSize: 9, orientation: ws.name === 'Summary' ? 'portrait' : 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    ws.headerFooter.oddFooter = `&L${v.reportNo}&RPage &P of &N`;
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* ============================== CSV ============================== */
export function reportCsv(v) {
  const block = (cols, rows) => toCsv(cols.map(([key, label]) => ({ key, label })), rows).replace(/^\uFEFF/, '');
  const lines = [];
  if (v.demo) lines.push(WATERMARK, '');
  lines.push(`${config.collegeName} - FINAL REFERRAL REPORT`, `Report ID,${v.reportNo}`, `Period,${v.period}`, `Status,${v.status} v${v.version}`,
    `Generated,${v.generatedAt} IST`, '');
  lines.push('EXECUTIVE SUMMARY', block([['k', 'Measure'], ['v', 'Value']], v.kpis.map(([k, val]) => ({ k, v: val }))), '');
  lines.push('STUDENT-WISE REFERRAL REPORT', block(v.studentCols, v.students), '');
  lines.push('DETAILED REFERRAL REPORT', block(v.detailCols, v.details));
  return `\uFEFF${lines.join('\r\n')}`;
}

/* ============================== Print (A4 web page) ============================== */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function reportHtml(v, nonce) {
  const logoTag = logo ? `<img class="logo" alt="${esc(config.collegeName)}" src="data:image/png;base64,${logo.toString('base64')}">` : '';
  const bars = (rows, pair) => {
    const max = Math.max(1, ...rows.map((r) => r[1]));
    return rows.map((r) => `<div class="bar"><span class="bl">${esc(r[0])}</span><span class="bt"><i style="width:${(r[1] / max) * 100}%"></i>${pair ? `<b style="width:${(r[2] / max) * 100}%"></b>` : ''}</span><span class="bv">${pair ? `${r[2]} / ${r[1]}` : r[1]}</span></div>`).join('') || '<p class="muted">No data in this period.</p>';
  };
  const tbl = (cols, rows) => `<table><thead><tr>${cols.map((c) => `<th>${esc(c[1])}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c[0]])}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}">No records in this period.</td></tr>`}</tbody></table>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(v.reportNo)} — Final Referral Report</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<style>
@page{size:A4;margin:14mm 12mm 16mm}
@page{@bottom-right{content:"Page " counter(page) " of " counter(pages);font:9px Arial;color:#5B6B6B}@bottom-left{content:"${esc(v.reportNo)} · generated ${esc(v.generatedAt)} IST";font:9px Arial;color:#5B6B6B}}
@page wide{size:A4 landscape}
body{font-family:Arial,Helvetica,sans-serif;color:#1F2A2A;margin:0;font-size:11px}
.sheet{padding:0 4px}.cover{page-break-after:always;padding-top:30px}.logo{width:220px}
h1{color:${INK};font-size:30px;margin:28px 0 6px}h2{color:${INK};font-size:17px;border-bottom:2px solid ${ACCENT};padding-bottom:4px;margin:18px 0 10px}
.eyebrow{color:${ACCENT};font-weight:bold;letter-spacing:1px;font-size:12px;margin-top:30px}.sub{color:${BRAND};font-size:16px}
dl{display:grid;grid-template-columns:150px 1fr;gap:6px 10px;margin-top:26px;font-size:12px}dt{color:#5B6B6B}dd{margin:0;font-weight:bold;color:${INK}}
.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.kpi{border:1px solid #D7E3E1;background:#F3F7F6;border-radius:6px;padding:8px 10px}.kpi b{font-size:20px;color:${INK};display:block}.kpi span{color:#5B6B6B}
.bar{display:flex;align-items:center;gap:6px;margin:3px 0}.bl{width:170px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.bt{flex:1;position:relative;height:12px}
.bt i{position:absolute;left:0;top:0;bottom:0;background:${BRAND}}.bt b{position:absolute;left:0;top:0;bottom:0;background:${INK}}.bv{width:60px;color:#5B6B6B}
.accent .bt i{background:${ACCENT}}
.wide{page:wide;page-break-before:always}table{border-collapse:collapse;width:100%;font-size:8.5px}th{background:#E6F0EF;color:${INK};text-align:left}
th,td{border:1px solid #D7E3E1;padding:3px 4px;vertical-align:top}tr:nth-child(even) td{background:#FBFAF7}thead{display:table-header-group}tr{page-break-inside:avoid}
.note{white-space:pre-wrap;border:1px solid #E3E0D8;border-radius:6px;padding:8px;min-height:24px}.muted{color:#5B6B6B}
.sign{page-break-before:always}.sig{display:grid;grid-template-columns:1fr 1fr;gap:40px;margin:30px 0 40px}.line{border-top:1px solid #8AA4A1;padding-top:4px;color:#5B6B6B;margin-top:46px}
.wm{position:fixed;top:45%;left:-10%;width:120%;text-align:center;transform:rotate(-35deg);font:bold 54px Arial;color:rgba(180,35,24,.13);pointer-events:none;z-index:9}
.wmtop{color:#B42318;font-weight:bold;text-align:center;font-size:12px}
.tools{position:sticky;top:0;background:#fff;padding:8px 0;border-bottom:1px solid #eee;margin-bottom:8px}.tools button{font:bold 14px Arial;padding:8px 16px;border-radius:999px;border:0;background:${BRAND};color:#fff}
@media print{.tools{display:none}}
</style></head><body>
${v.demo ? `<div class="wm">${esc(WATERMARK)}</div>` : ''}
<div class="tools"><button id="p">Print or save as PDF (A4)</button></div>
<div class="sheet">
<section class="cover">${v.demo ? `<p class="wmtop">${esc(WATERMARK)}</p>` : ''}${logoTag}
<p class="eyebrow">${esc(config.collegeName.toUpperCase())}</p><h1>FINAL REFERRAL REPORT</h1><p class="sub">${esc(v.title)}</p>
<dl><dt>Report ID</dt><dd>${esc(v.reportNo)}</dd><dt>Reporting period</dt><dd>${esc(v.period)}</dd><dt>Data included</dt><dd>${esc(v.scope)}</dd>
<dt>Report status</dt><dd>${esc(v.status)} (version ${v.version})</dd><dt>Report generated</dt><dd>${esc(v.generatedAt)} IST</dd>
<dt>Last modified</dt><dd>${esc(v.lastModified)} IST</dd><dt>Prepared by</dt><dd>${esc(v.preparedBy || '—')}</dd>
<dt>Reviewed by</dt><dd>${esc(v.reviewedBy || '—')}</dd><dt>Approved by</dt><dd>${esc(v.approvedBy || '—')}</dd></dl>
<p class="muted" style="margin-top:40px">Confidential: contains personal contact details of students. Figures are calculated from the student records and cannot be edited by hand.</p></section>
<h2>Executive summary</h2><div class="kpis">${v.kpis.map(([k, val]) => `<div class="kpi"><b>${esc(val)}</b><span>${esc(k)}</span></div>`).join('')}</div>
<h2>Referral-to-admission conversion funnel</h2>${bars(v.funnel)}
<h2>Top referrers (confirmed / total)</h2><div class="accent">${bars(v.top, true)}</div>
${v.notes.map(([k, t]) => `<h2>${esc(k)}</h2><div class="note">${esc(t || 'None recorded.')}</div>`).join('')}
<section class="wide"><h2>Student-wise referral report</h2>${tbl(v.studentCols, v.students)}</section>
<section class="wide"><h2>Detailed referral report</h2>${tbl(v.detailCols, v.details)}</section>
<section class="sign"><h2>Review and approval</h2>
${[['Prepared by', v.preparedBy], ['Reviewed by', v.reviewedBy], ['Approved by (Rahini College owner)', v.approvedBy]].map(([r, w]) => `<p><b>${esc(r)}</b><br><span class="muted">${esc(w || 'Name: ______________________')}</span></p><div class="sig"><div class="line">Signature</div><div class="line">Date</div></div>`).join('')}
</section></div>
<script nonce="${nonce}">document.getElementById('p').addEventListener('click',function(){window.print()});</script>
</body></html>`;
}
