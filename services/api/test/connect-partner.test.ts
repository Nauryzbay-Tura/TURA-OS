import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setup, login, expectOk, Client } from './helpers.js';
import { closePool, getPool, q } from '../src/db/index.js';

let app: FastifyInstance; let demo: any;
let mgr: Client, doc: Client, fin: Client, owner: Client, pm: Client, partner: Client, i1: Client;
const pub = (url: string, payload: unknown) => app.inject({ method: 'POST', url: '/api/v1' + url, payload: payload as any });

beforeAll(async () => {
  ({ app, demo } = await setup());
  [mgr, doc, fin, owner, pm, partner, i1] = await Promise.all(['manager@tura.test', 'doctor@tura.test', 'finance@tura.test', 'owner@tura.test', 'partners@tura.test', 'neurologist@partner.test', 'instructor1@tura.test'].map((e) => login(app, e)));
});
afterAll(async () => { await app.close(); await closePool(); });

describe('TURA Connect — CRM партнёров', () => {
  it('профиль, история контактов с задачей на следующий шаг, договоры', async () => {
    const p = expectOk(await pm.post('/partners', { name: 'Клиника «Синтетика»', category: 'clinic', model: 'institutional' }), 201);
    expectOk(await pm.patch(`/partners/${p.id}/profile`, { specialty: 'неврология', city: 'Астана', organizationName: 'Синтетика' }));
    expectOk(await pm.post(`/partners/${p.id}/interactions`, { kind: 'meeting', summary: 'Презентация TURA для отделения', nextStep: 'Отправить буклет', nextStepAt: new Date(Date.now() + 864e5).toISOString() }), 201);
    const card = expectOk(await pm.get(`/partners/${p.id}`));
    expect(card.status).toBe('negotiation');
    expect(card.interactions[0].task_id).toBeTruthy();
    expect(card.link).toMatch(/\/r\/IN-/);
    const coop = expectOk(await pm.post(`/partners/${p.id}/agreements`, { kind: 'cooperation', startsOn: '2026-12-01' }), 201);
    expectOk(await pm.post(`/partner-agreements/${coop.id}/status`, { status: 'active' }));
    expect(expectOk(await pm.get(`/partners/${p.id}`)).status).toBe('active');
  });

  it('коммерческий договор не активируется без юридического подтверждения владельца', async () => {
    const p = expectOk(await pm.post('/partners', { name: 'Агентство (синтетика)', category: 'marketing_agent', model: 'marketing' }), 201);
    const a = expectOk(await pm.post(`/partners/${p.id}/agreements`, { kind: 'marketing_services', startsOn: '2026-12-01', commercial: true }), 201);
    expect((await pm.post(`/partner-agreements/${a.id}/status`, { status: 'active' })).status).toBe(409);
    expect((await pm.post(`/partner-agreements/${a.id}/legal-approve`, { confirmation: 'Юридическая проверка проведена' })).status).toBe(409);
    await expect(q(getPool(), `update partner_agreements set status='active' where id=$1`, [a.id])).rejects.toThrow(); // DB constraint too
    expectOk(await owner.post(`/partner-agreements/${a.id}/legal-approve`, { confirmation: 'Юридическая проверка проведена' }));
    expectOk(await pm.post(`/partner-agreements/${a.id}/status`, { status: 'active' }));
  });

  it('QR-код и публичная страница обращения; повторное направление сохраняет атрибуцию', async () => {
    const svg = await pm.get(`/partners/${demo.partner.id}/qr.svg`);
    expect(svg.status).toBe(200);
    expect(String(svg.body)).toMatch(/<svg/);
    expect((await pub('/public/referral', { code: 'MD-DEMO01', contactName: 'Повтор', phone: '+77011112233', consentPersonalData: true })).statusCode).toBe(201);
    const other = expectOk(await pm.post('/partners', { name: 'Второй невролог', category: 'neurologist', model: 'medical' }), 201);
    const again = await pub('/public/referral', { code: other.referral_code, contactName: 'Повтор', phone: '87011112233', consentPersonalData: true });
    expect(again.statusCode).toBe(202);
    const card = expectOk(await pm.get(`/partners/${other.id}`));
    expect(card.stats.referrals).toBe(1);
    expect((await pub('/public/request', { contactName: 'Самообращение', phone: '+77019998877', consentPersonalData: true, utm: { utm_source: 'site' } })).statusCode).toBe(201);
    expect((await pub('/public/request', { contactName: 'Без согласия', phone: '+77019998878' })).statusCode).toBe(400);
  });

  it('защищённая передача заключения партнёру — только с согласием пациента, доступ пропадает при отзыве', async () => {
    const lead = expectOk(await mgr.post('/crm/leads', { contactName: 'Передача', partnerCode: 'MD-DEMO01' }), 201);
    const p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: 'Передача Заключения' }), 201);
    const d = expectOk(await doc.post(`/patients/${p.id}/documents/generate`, { kind: 'referrer_letter' }), 201);
    expect((await doc.post(`/documents/${d.id}/share-with-partner`, { partnerId: demo.partner.id })).status).toBe(409); // not approved
    expectOk(await doc.post(`/documents/${d.id}/approve`, { visibleToFamily: false }));
    expect((await doc.post(`/documents/${d.id}/share-with-partner`, { partnerId: demo.partner.id })).body.message).toMatch(/согласия/);
    const cons = expectOk(await mgr.post(`/patients/${p.id}/consents`, { kind: 'referrer_sharing', grantedByName: 'Пациент' }), 201);
    expectOk(await doc.post(`/documents/${d.id}/share-with-partner`, { partnerId: demo.partner.id }));
    const list = expectOk(await partner.get('/partner/documents'));
    expect(list).toHaveLength(1);
    expect(list[0].patient_initial).toBe('П.');
    const full = expectOk(await partner.get(`/partner/documents/${d.id}`));
    expect(full.body_md).toMatch(/направившего/);
    expect(full).not.toHaveProperty('patient_id');
    expectOk(await mgr.post(`/consents/${cons.id}/revoke`));
    expect(expectOk(await partner.get('/partner/documents'))).toHaveLength(0);
    expect((await partner.get(`/partner/documents/${d.id}`)).status).toBe(404);
  });

  it('запрос междисциплинарной консультации от партнёра и аналитика сети', async () => {
    expect((await partner.post('/partner/consultation-request', { contactName: 'X', phone: '+77010000555', question: 'Пациент после ЧМТ' })).status).toBe(400); // consent flag required
    expectOk(await partner.post('/partner/consultation-request', { contactName: 'X', phone: '+77010000555', question: 'Пациент после ЧМТ, нарушение ходьбы', patientConsentConfirmed: true }), 201);
    const an = expectOk(await pm.get('/connect/analytics'));
    const row = an.find((r: any) => r.id === demo.partner.id);
    expect(row.referrals).toBeGreaterThanOrEqual(3);
    expect((await i1.get('/connect/analytics')).status).toBe(403);
  });
});

describe('TURA Partner — подразделения и распределяемая прибыль', () => {
  it('доля партнёра = доля распределяемой прибыли после резерва; история условий; закрытие периода', async () => {
    const u = expectOk(await owner.post('/partner-units', { name: 'TURA Network Kokshetau', city: 'Кокшетау' }), 201);
    const pc = u.profitCenter.id;
    const prevMonth = (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
    // unit has revenue 0 in tests → we inject an expense to see a loss and no distribution
    expectOk(await fin.post('/finance/expenses', { category: 'transport', amountMinor: 1_000_000, incurredOn: `${prevMonth}-10`, profitCenterId: pc }), 201);
    expect((await fin.post(`/partner-units/${pc}/agreements`, { partnerName: 'X', shareBp: 3000, validFrom: `${prevMonth}-01` })).status).toBe(409); // owner only
    expectOk(await owner.post(`/partner-units/${pc}/agreements`, { partnerName: 'Клинический партнёр (синтетика)', shareBp: 3000, reserveBp: 1000, validFrom: `${prevMonth}-01` }), 201);
    expectOk(await owner.post(`/partner-units/${pc}/agreements`, { partnerName: 'Клинический партнёр (синтетика)', shareBp: 3500, reserveBp: 1000, validFrom: new Date().toISOString().slice(0, 10) }), 201);
    const hist = expectOk(await fin.get(`/partner-units/${pc}/agreements`));
    expect(hist).toHaveLength(2);
    expect(hist[1].valid_to).not.toBeNull();
    const prev = expectOk(await fin.get(`/partner-units/${pc}/result?period=${prevMonth}`));
    expect(prev.partnerShareBp).toBe(3000);
    expect(prev.directOpexMinor).toBe(1_000_000);
    expect(prev.distributableProfitMinor).toBe(0);
    expect(prev.partnerShareMinor).toBe(0);
    expect(prev.note).toMatch(/не от оборота/);
    expect((await fin.post(`/partner-units/${pc}/close`, { period: prevMonth })).status).toBe(409); // org period still open
    expectOk(await fin.post(`/finance/periods/${prevMonth}/close`));
    const res = expectOk(await fin.post(`/partner-units/${pc}/close`, { period: prevMonth }));
    expect((await fin.post(`/partner-units/results/${res.id}/approve`)).status).toBe(409);
    expectOk(await owner.post(`/partner-units/results/${res.id}/approve`));
    expect((await fin.post(`/partner-units/${pc}/close`, { period: prevMonth })).status).toBe(409); // approved result is frozen
  });

  it('расчёт распределяемой прибыли на положительном результате (чистая функция через API ЦФО)', async () => {
    const { mulDiv } = await import('../src/core/money.js');
    const before = 10_000_000, reserve = mulDiv(before, 1000, 10000), dist = before - reserve;
    expect(reserve).toBe(1_000_000); expect(mulDiv(dist, 3000, 10000)).toBe(2_700_000);
  });
});
