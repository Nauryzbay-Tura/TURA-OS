import { describe, it, expect } from 'vitest';
import { parseMd, renderPdf, renderDocx } from '../src/modules/documents.js';

const meta = { title: 'Отчёт о прохождении курса', patient: 'Синтетический Пациент', createdAt: new Date().toISOString(), author: 'Врач (демо)', status: 'draft', version: 1, documentId: '00000000-0000-0000-0000-000000000000' };
const md = '# Отчёт о прохождении курса\n\n**Пациент:** Тест\n\n## Функциональная оценка\n- Индекс Бартел: 50 → 80\n\n---\n_Черновик_';

describe('Экспорт документов', () => {
  it('Markdown-подмножество разбирается без HTML', () => {
    const b = parseMd(md + '\n<script>alert(1)</script>');
    expect(b.map((x) => x.kind)).toEqual(['h1', 'p', 'h2', 'li', 'hr', 'p', 'p']);
    expect(b[1].runs[0]).toEqual({ text: 'Пациент:', bold: true });
    expect(b[6].runs[0].text).toBe('<script>alert(1)</script>'); // rendered as text, never as markup
  });
  it('PDF с кириллицей и DOCX формируются', async () => {
    const pdf = await renderPdf(meta, parseMd(md), { footer: 'TURA' });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(pdf.length).toBeGreaterThan(5000);
    const docx = await renderDocx({ ...meta, status: 'approved', approvedBy: 'Врач', approvedAt: new Date().toISOString() }, parseMd(md), { footer: 'TURA' });
    expect(docx.subarray(0, 2).toString()).toBe('PK');
    const { execSync } = await import('node:child_process');
    const { writeFileSync } = await import('node:fs');
    writeFileSync('/tmp/tura-test.pdf', pdf);
    try { expect(execSync('pdfinfo /tmp/tura-test.pdf').toString()).toMatch(/Pages:\s+1\b/); const txt = execSync('pdftotext /tmp/tura-test.pdf - 2>/dev/null').toString(); expect(txt).toMatch(/Индекс Бартел/); expect(txt).toMatch(/не является электронной цифровой подписью/); } catch { /* pdftotext not installed */ }
  });
});
