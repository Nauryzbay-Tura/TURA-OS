/**
 * Document export (PDF / DOCX) from the stored Markdown body, with TURA branding, metadata and version.
 * Internal approval in TURA OS is NOT a qualified electronic signature (ЭЦП) — stated on every document.
 */
import { FastifyInstance, FastifyReply } from 'fastify';
import { enc } from '../core/fieldcrypt.js';
import { z } from 'zod';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun, Footer, AlignmentType, Header } from 'docx';
import { getPool, one, q, tx } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, assertPatientAccess, familyPatientIds } from '../core/rbac.js';
import { audit } from '../core/audit.js';
import { hidden, conflict } from '../core/errors.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const asset = (p: string) => join(ROOT, 'assets', p);
const BRAND = '#1F3B00';
export const NOT_SIGNATURE = 'Внутреннее подтверждение в TURA OS не является электронной цифровой подписью (ЭЦП).';

export const DEFAULT_TEMPLATES: Record<string, { title: string; intro?: string; closing?: string; footer: string }> = {
  initial_conclusion: { title: 'Первичное консультативное заключение', footer: 'TURA Rehabilitation · Астана' },
  repeat_conclusion: { title: 'Повторное консультативное заключение', footer: 'TURA Rehabilitation · Астана' },
  rehab_plan: { title: 'Индивидуальный план реабилитации', footer: 'TURA Rehabilitation · Астана' },
  course_report: { title: 'Отчёт о прохождении курса', footer: 'TURA Rehabilitation · Астана' },
  family_recommendations: { title: 'Рекомендации для семьи', intro: 'Рекомендации подготовлены по результатам подтверждённых занятий. Выполняйте упражнения только в объёме, согласованном со специалистом.', footer: 'TURA Rehabilitation · Астана' },
  referrer_letter: { title: 'Заключение для направившего врача', intro: 'Уважаемый коллега! Благодарим за направление пациента.', footer: 'TURA Rehabilitation · Астана' },
};

export async function templateFor(db: any, orgId: string, kind: string) {
  const t = await one(db, `select * from document_templates where organization_id=$1 and kind=$2`, [orgId, kind]);
  return { ...DEFAULT_TEMPLATES[kind], ...(t ? { title: t.title, intro: t.intro ?? undefined, closing: t.closing ?? undefined, footer: t.footer ?? DEFAULT_TEMPLATES[kind]?.footer } : {}) };
}

type Block = { kind: 'h1' | 'h2' | 'h3' | 'li' | 'p' | 'hr'; runs: { text: string; bold?: boolean; italic?: boolean }[] };
/** Minimal, safe Markdown subset → blocks. No HTML is interpreted. */
export function parseMd(md: string): Block[] {
  const inline = (s: string) => {
    const runs: Block['runs'] = [];
    const re = /(\*\*[^*]+\*\*|_[^_]+_)/g; let last = 0; let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      if (m.index > last) runs.push({ text: s.slice(last, m.index) });
      const tok = m[0];
      runs.push(tok.startsWith('**') ? { text: tok.slice(2, -2), bold: true } : { text: tok.slice(1, -1), italic: true });
      last = m.index + tok.length;
    }
    if (last < s.length) runs.push({ text: s.slice(last) });
    return runs.length ? runs : [{ text: '' }];
  };
  return md.split(/\r?\n/).filter((l) => l.trim() !== '').map((l): Block => {
    if (/^---+$/.test(l.trim())) return { kind: 'hr', runs: [] };
    if (l.startsWith('### ')) return { kind: 'h3', runs: inline(l.slice(4)) };
    if (l.startsWith('## ')) return { kind: 'h2', runs: inline(l.slice(3)) };
    if (l.startsWith('# ')) return { kind: 'h1', runs: inline(l.slice(2)) };
    if (/^\s*[-*] /.test(l)) return { kind: 'li', runs: inline(l.replace(/^\s*[-*] /, '')) };
    return { kind: 'p', runs: inline(l) };
  });
}

export interface DocMeta { title: string; patient: string; createdAt: string; author: string; status: string; approvedBy?: string | null; approvedAt?: string | null; version: number; documentId: string }

function metaLines(m: DocMeta) {
  const dt = (s?: string | null) => (s ? new Date(s).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
  return [
    `Пациент: ${m.patient}`, `Дата документа: ${dt(m.createdAt)}`, `Автор: ${m.author}`,
    `Статус: ${m.status === 'approved' ? `утверждён (${m.approvedBy ?? '—'}, ${dt(m.approvedAt)})` : 'ЧЕРНОВИК — не для выдачи'}`,
    `Версия: ${m.version} · ID ${m.documentId.slice(0, 8)}`,
  ];
}

export function renderPdf(meta: DocMeta, blocks: Block[], tpl: { intro?: string; closing?: string; footer: string }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 64, left: 56, right: 56 }, info: { Title: meta.title, Author: meta.author, Creator: 'TURA OS' }, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    doc.registerFont('R', asset('fonts/DejaVuSans.ttf')); doc.registerFont('B', asset('fonts/DejaVuSans-Bold.ttf')); doc.registerFont('I', asset('fonts/DejaVuSans-Oblique.ttf'));
    if (existsSync(asset('brand/tura-logo.png'))) doc.image(asset('brand/tura-logo.png'), 56, 40, { width: 140 });
    doc.moveDown(4);
    doc.font('B').fontSize(16).fillColor(BRAND).text(meta.title);
    doc.moveDown(0.4).font('R').fontSize(9).fillColor('#444');
    for (const l of metaLines(meta)) doc.text(l);
    doc.moveDown(0.6).strokeColor('#cfd8cc').moveTo(56, doc.y).lineTo(539, doc.y).stroke().moveDown(0.6);
    if (tpl.intro) doc.font('R').fontSize(11).fillColor('#111').text(tpl.intro).moveDown(0.5);
    for (const b of blocks) {
      if (b.kind === 'hr') { doc.moveDown(0.3).strokeColor('#cfd8cc').moveTo(56, doc.y).lineTo(539, doc.y).stroke().moveDown(0.3); continue; }
      const size = b.kind === 'h1' ? 14 : b.kind === 'h2' ? 12.5 : b.kind === 'h3' ? 11.5 : 11;
      if (b.kind.startsWith('h')) { if (b.kind === 'h1' && b.runs.map((r) => r.text).join('') === meta.title) continue; doc.moveDown(0.4); }
      doc.fillColor(b.kind.startsWith('h') ? BRAND : '#111').fontSize(size);
      const prefix = b.kind === 'li' ? '•  ' : '';
      b.runs.forEach((r, i) => {
        doc.font(b.kind.startsWith('h') || r.bold ? 'B' : r.italic ? 'I' : 'R');
        doc.text((i === 0 ? prefix : '') + r.text, { continued: i < b.runs.length - 1, indent: b.kind === 'li' ? 10 : 0 });
      });
    }
    if (tpl.closing) doc.moveDown(0.6).font('R').fontSize(11).fillColor('#111').text(tpl.closing);
    doc.moveDown(1.2).font('R').fontSize(10).fillColor('#111').text(`Подготовил: ${meta.author}`);
    if (meta.status === 'approved') doc.text(`Утвердил: ${meta.approvedBy ?? '—'}`);
    doc.moveDown(0.4).font('I').fontSize(8).fillColor('#666').text(NOT_SIGNATURE);
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      if (meta.status !== 'approved') doc.save().rotate(-30, { origin: [300, 420] }).font('B').fontSize(64).fillColor('#e33').opacity(0.08).text('ЧЕРНОВИК', 80, 380).restore().opacity(1);
      const bm = doc.page.margins.bottom; doc.page.margins.bottom = 0; // writing inside the bottom margin must not add a page
      doc.font('R').fontSize(8).fillColor('#777').text(`${tpl.footer} · ${meta.title} · v${meta.version} · стр. ${i + 1}/${range.count}`, 56, 806, { width: 483, align: 'center', lineBreak: false });
      doc.page.margins.bottom = bm;
    }
    doc.end();
  });
}

export async function renderDocx(meta: DocMeta, blocks: Block[], tpl: { intro?: string; closing?: string; footer: string }): Promise<Buffer> {
  const run = (r: Block['runs'][number], extra: object = {}) => new TextRun({ text: r.text, bold: r.bold, italics: r.italic, font: 'Arial', ...extra });
  const children: Paragraph[] = [];
  if (existsSync(asset('brand/tura-logo.png'))) children.push(new Paragraph({ children: [new ImageRun({ type: 'png', data: readFileSync(asset('brand/tura-logo.png')), transformation: { width: 180, height: 68 } })] }));
  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: meta.title, bold: true, color: '1F3B00', font: 'Arial', size: 32 })] }));
  for (const l of metaLines(meta)) children.push(new Paragraph({ children: [new TextRun({ text: l, size: 18, color: '444444', font: 'Arial' })] }));
  if (meta.status !== 'approved') children.push(new Paragraph({ children: [new TextRun({ text: 'ЧЕРНОВИК', bold: true, color: 'CC2222', font: 'Arial', size: 28 })] }));
  if (tpl.intro) children.push(new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: tpl.intro, font: 'Arial' })] }));
  for (const b of blocks) {
    if (b.kind === 'hr') { children.push(new Paragraph({ border: { bottom: { color: 'CFD8CC', space: 1, style: 'single', size: 6 } }, children: [] })); continue; }
    if (b.kind === 'h1' && b.runs.map((r) => r.text).join('') === meta.title) continue;
    if (b.kind.startsWith('h')) children.push(new Paragraph({ heading: b.kind === 'h1' ? HeadingLevel.HEADING_1 : b.kind === 'h2' ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3, children: b.runs.map((r) => run(r, { color: '1F3B00', bold: true })) }));
    else if (b.kind === 'li') children.push(new Paragraph({ bullet: { level: 0 }, children: b.runs.map((r) => run(r)) }));
    else children.push(new Paragraph({ children: b.runs.map((r) => run(r)) }));
  }
  if (tpl.closing) children.push(new Paragraph({ spacing: { before: 200 }, children: [new TextRun({ text: tpl.closing, font: 'Arial' })] }));
  children.push(new Paragraph({ spacing: { before: 300 }, children: [new TextRun({ text: `Подготовил: ${meta.author}`, font: 'Arial' })] }));
  if (meta.status === 'approved') children.push(new Paragraph({ children: [new TextRun({ text: `Утвердил: ${meta.approvedBy ?? '—'}`, font: 'Arial' })] }));
  children.push(new Paragraph({ spacing: { before: 120 }, children: [new TextRun({ text: NOT_SIGNATURE, italics: true, size: 16, color: '666666', font: 'Arial' })] }));
  const d = new Document({
    creator: 'TURA OS', title: meta.title, description: `v${meta.version}`,
    sections: [{
      headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: meta.status === 'approved' ? '' : 'ЧЕРНОВИК', color: 'CC2222', size: 16, font: 'Arial' })] })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `${tpl.footer} · ${meta.title} · v${meta.version}`, size: 16, color: '777777', font: 'Arial' })] })] }) },
      children,
    }],
  });
  return Buffer.from(await Packer.toBuffer(d));
}

async function loadMeta(docId: string) {
  return one(getPool(), `select d.*, p.full_name as patient_name, p.organization_id, ua.full_name as author_name, uap.full_name as approved_by_name
                           from documents d join patients p on p.id=d.patient_id join users ua on ua.id=d.author_id left join users uap on uap.id=d.approved_by where d.id=$1`, [docId]);
}

async function send(reply: FastifyReply, d: any, format: 'pdf' | 'docx') {
  const meta: DocMeta = { title: d.title, patient: d.patient_name, createdAt: d.created_at, author: d.author_name, status: d.status, approvedBy: d.approved_by_name, approvedAt: d.approved_at, version: d.version, documentId: d.id };
  const tpl = await templateFor(getPool(), d.organization_id, d.kind);
  const blocks = parseMd(d.body_md);
  const name = `TURA-${d.kind}-v${d.version}-${d.id.slice(0, 8)}.${format}`;
  reply.header('cache-control', 'private, no-store').header('content-disposition', `attachment; filename="${name}"`);
  if (format === 'pdf') return reply.type('application/pdf').send(await renderPdf(meta, blocks, tpl));
  return reply.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(await renderDocx(meta, blocks, tpl));
}

export async function documentRoutes(app: FastifyInstance) {
  const db = getPool();
  const Fmt = z.object({ format: z.enum(['pdf', 'docx']).default('pdf') });

  app.get('/documents/:id/export', async (req, reply) => {
    const c = auth(req);
    const { id } = req.params as { id: string };
    const { format } = parse(Fmt, req.query);
    const d = await loadMeta(id);
    if (!d || d.organization_id !== c.orgId) throw hidden('document');
    await assertPatientAccess(db, c, d.patient_id, 'clinical');
    await audit(db, c, 'document.export', 'document', id, { patientId: d.patient_id, details: { format, status: d.status } });
    return send(reply, d, format);
  });

  // Family: only approved & released documents
  app.get('/family/documents/:id/export', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'family.portal');
    const { id } = req.params as { id: string };
    const { format } = parse(Fmt, req.query);
    const d = await loadMeta(id);
    if (!d || d.status !== 'approved' || !d.visible_to_family || !(await familyPatientIds(db, c)).includes(d.patient_id)) throw hidden('document');
    await audit(db, c, 'family.document.export', 'document', id, { patientId: d.patient_id, details: { format } });
    return send(reply, d, format);
  });

  // New version of a document (approved versions are immutable)
  app.post('/documents/:id/new-version', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ bodyMd: z.string().min(1).max(50000) }), req.body);
    const r = await tx(async (t) => {
      const d = await one(t, `select d.*, p.organization_id from documents d join patients p on p.id=d.patient_id where d.id=$1 for update of d`, [id]);
      if (!d || d.organization_id !== c.orgId) throw hidden('document');
      await assertPatientAccess(t, c, d.patient_id, 'clinical');
      const newer = await one(t, `select 1 from documents where previous_id=$1`, [id]);
      if (newer) throw conflict('Новая версия уже создана — редактируйте последнюю');
      const n = await one(t, `insert into documents(patient_id, course_id, kind, title, body_md, author_id, version, previous_id) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
        [d.patient_id, d.course_id, d.kind, d.title, enc(b.bodyMd), c.userId, d.version + 1, id]);
      await audit(t, c, 'document.new_version', 'document', n.id, { patientId: d.patient_id, details: { previous: id, version: n.version } });
      return n;
    });
    reply.status(201); return r;
  });

  app.put('/documents/:id/draft', async (req) => {
    const c = auth(req); requirePerm(c, 'clinical.write');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ bodyMd: z.string().min(1).max(50000) }), req.body);
    const d = await one(db, `select d.*, p.organization_id from documents d join patients p on p.id=d.patient_id where d.id=$1`, [id]);
    if (!d || d.organization_id !== c.orgId) throw hidden('document');
    await assertPatientAccess(db, c, d.patient_id, 'clinical');
    if (d.status !== 'draft') throw conflict('Утверждённый документ не редактируется — создайте новую версию');
    await q(db, `update documents set body_md=$2 where id=$1`, [id, enc(b.bodyMd)]);
    await audit(db, c, 'document.edit', 'document', id, { patientId: d.patient_id });
    return { ok: true };
  });

  // Editable templates
  app.get('/documents/templates', async (req) => {
    const c = auth(req); requirePerm(c, 'document.approve', 'settings.manage');
    const rows = await q(db, `select * from document_templates where organization_id=$1`, [c.orgId]);
    return Object.entries(DEFAULT_TEMPLATES).map(([kind, def]) => { const r = rows.find((x) => x.kind === kind); return { kind, title: r?.title ?? def.title, intro: r?.intro ?? def.intro ?? '', closing: r?.closing ?? def.closing ?? '', footer: r?.footer ?? def.footer, customised: !!r }; });
  });

  app.put('/documents/templates/:kind', async (req) => {
    const c = auth(req); requirePerm(c, 'document.approve', 'settings.manage');
    const { kind } = req.params as { kind: string };
    if (!DEFAULT_TEMPLATES[kind]) throw hidden('template');
    const b = parse(z.object({ title: z.string().min(3).max(200), intro: z.string().max(3000).optional(), closing: z.string().max(3000).optional(), footer: z.string().max(300).optional() }), req.body);
    await q(db, `insert into document_templates(organization_id, kind, title, intro, closing, footer, updated_by) values ($1,$2,$3,$4,$5,$6,$7)
                 on conflict (organization_id, kind) do update set title=excluded.title, intro=excluded.intro, closing=excluded.closing, footer=excluded.footer, updated_by=excluded.updated_by, updated_at=now()`,
      [c.orgId, kind, b.title, b.intro ?? null, b.closing ?? null, b.footer ?? null, c.userId]);
    await audit(db, c, 'document.template.update', 'document_template', kind);
    return { ok: true };
  });
}
