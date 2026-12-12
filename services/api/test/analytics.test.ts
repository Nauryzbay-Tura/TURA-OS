/**
 * Analytics correctness on a hand-computed synthetic book (docs/METRICS.md).
 *  A (instagram):       course 150 000, paid 150 000, 10/10 sessions   → earned 150 000, cost 100 000
 *  B (medical referral): course 150 000, paid  50 000,  4/10 sessions   → earned  60 000, cost  40 000, receivable 10 000
 *  C (instagram):       course 150 000, paid 150 000,  2/10 sessions   → earned  30 000, cost  20 000, prepayment 120 000
 *  Expenses: advertising 60 000 (instagram), marketing 20 000 (untagged), IT 30 000.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setup, login, expectOk, Client } from './helpers.js';
import { closePool, getPool, q } from '../src/db/index.js';

let app: FastifyInstance; let demo: any;
let mgr: Client, doc: Client, fin: Client, owner: Client, i1: Client, i3: Client, mk: Client;
const K = (tenge: number) => tenge * 100;
// Calendar dates in Astana time (UTC+5), like the server; UTC dates made this test fail between 00:00 and 05:00 local time.
const day = (offset: number) => new Date(Date.now() + 5 * 3600e3 + offset * 864e5).toISOString().slice(0, 10);
const monday = (back: number) => { const d = new Date(Date.now() - back * 864e5); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const FROM = day(-60), TO = day(0), Q = `from=${FROM}&to=${TO}`;
const ids: Record<string, any> = {};

async function patient(name: string, source: string) {
  const lead = expectOk(await mgr.post('/crm/leads', { contactName: name, sourceCode: source, district: 'Есиль' }), 201);
  const p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: name }), 201);
  for (const kind of ['personal_data', 'medical_treatment']) expectOk(await mgr.post(`/patients/${p.id}/consents`, { kind, grantedByName: name }), 201);
  return p;
}
async function run(name: string, source: string, paid: number, delivered: number, who: Client, time: string, start: string) {
  const p = await patient(name, source);
  const co = expectOk(await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
  const pay = expectOk(await mgr.post(`/invoices/${co.invoice.id}/payments`, { amountMinor: K(paid), method: 'kaspi_transfer', paidAt: new Date(start + 'T03:00:00Z').toISOString() }), 201);
  expectOk(await fin.post(`/payments/${pay.id}/confirm`));
  const a = expectOk(await mgr.post(`/courses/${co.id}/assignments`, { rehabType: 'Тест', requiredCompetencies: ['stroke_rehab'], startDate: start, sessionTime: time }), 201);
  expectOk(await doc.post(`/assignments/${a.id}/review`));
  expectOk(await mgr.post(`/assignments/${a.id}/publish`, { topN: 5 }));
  const off = (await who.get('/pro/offers')).body.find((o: any) => o.status === 'offered' && o.session_time.startsWith(time));
  expectOk(await who.post(`/pro/offers/${off.id}/accept`));
  expectOk(await doc.post(`/assignments/${a.id}/confirm`));
  const ss = (await who.get('/pro/sessions')).body.filter((s: any) => s.patient_id === p.id).sort((x: any, y: any) => x.seq - y.seq).slice(0, delivered);
  for (const s of ss) expectOk(await who.put(`/pro/sessions/${s.id}/report`, { interventions: 'x', patientResponse: 'y', assistanceLevel: 'minimal', submit: true }));
  return { p, co };
}

beforeAll(async () => {
  ({ app, demo } = await setup());
  [mgr, doc, fin, owner, i1, i3, mk] = await Promise.all(['manager', 'doctor', 'finance', 'owner', 'instructor1', 'instructor3', 'marketing'].map((n) => login(app, `${n}@tura.test`)));
  ids.A = await run('Пациент A', 'instagram', 150000, 10, i1, '09:00', monday(28));
  ids.B = await run('Пациент B', 'medical_referral', 50000, 4, i1, '11:00', monday(28));
  ids.C = await run('Пациент C', 'instagram', 150000, 2, i3, '13:00', monday(14));
  expectOk(await fin.post('/finance/expenses', { category: 'advertising', amountMinor: K(60000), incurredOn: day(-20), leadSourceCode: 'instagram' }), 201);
  expectOk(await fin.post('/finance/expenses', { category: 'marketing', amountMinor: K(20000), incurredOn: day(-20) }), 201);
  expectOk(await fin.post('/finance/expenses', { category: 'it', amountMinor: K(30000), incurredOn: day(-10) }), 201);
});
afterAll(async () => { await app.close(); await closePool(); });

describe('Показатели за период (M-01…M-07)', () => {
  it('P&L из первичных записей', async () => {
    const m = expectOk(await fin.get(`/analytics/period?${Q}`));
    expect(m.earnedRevenueMinor).toBe(K(240000));
    expect(m.directCostMinor).toBe(K(160000));
    expect(m.grossMarginMinor).toBe(K(80000));
    expect(m.grossMarginPct).toBeCloseTo(33.3, 1);
    expect(m.cashInMinor).toBe(K(350000));
    expect(m.invoicedMinor).toBe(K(450000));
    expect(m.operatingExpensesMinor).toBe(K(110000));
    expect(m.marketingSpendMinor).toBe(K(80000));
    expect(m.operatingProfitMinor).toBe(K(-30000));
  });
  it('фильтры: специалист, источник; нераспределяемые показатели становятся null', async () => {
    const bySp = expectOk(await fin.get(`/analytics/period?${Q}&specialistId=${demo.specialists.s3.id}`));
    expect(bySp.earnedRevenueMinor).toBe(K(30000));
    expect(bySp.cashInMinor).toBeNull();
    expect(bySp.operatingExpensesMinor).toBeNull();
    const bySrc = expectOk(await fin.get(`/analytics/period?${Q}&sourceCode=medical_referral`));
    expect(bySrc.earnedRevenueMinor).toBe(K(60000));
    expect(bySrc.cashInMinor).toBe(K(50000));
  });
  it('первичные vs повторные курсы', async () => {
    const mix = expectOk(await fin.get(`/analytics/course-mix?${Q}`));
    expect(mix.primary.earnedMinor).toBe(K(240000));
    expect(mix.repeat.courses).toBe(0);
  });
  it('динамика по месяцам суммируется в итог периода', async () => {
    const ts = expectOk(await fin.get(`/analytics/timeseries?${Q}&grain=month`));
    expect(ts.reduce((s: number, x: any) => s + x.earnedMinor, 0)).toBe(K(240000));
    expect(ts.reduce((s: number, x: any) => s + x.cashInMinor, 0)).toBe(K(350000));
    expect(ts.reduce((s: number, x: any) => s + x.opexMinor, 0)).toBe(K(110000));
  });
});

describe('Состояние на сегодня (M-20…M-25)', () => {
  it('дебиторка за оказанное, предоплаты, будущие обязательства не смешиваются', async () => {
    const s = expectOk(await fin.get('/analytics/state'));
    expect(s.receivableForDeliveredMinor).toBe(K(10000));   // B
    expect(s.prepaymentsMinor).toBe(K(120000));             // C
    expect(s.contractedNotDueMinor).toBe(K(90000));         // B: 150 − max(60, 50)
    expect(s.invoiceBalanceMinor).toBe(s.receivableForDeliveredMinor + s.contractedNotDueMinor);
    expect(s.specialistPayableMinor).toBe(K(160000));
    expect(s.futureSpecialistObligationsMinor).toBe(K((6 + 8) * 10000));
  });
});

describe('CAC, LTV, конверсии (M-10…M-15)', () => {
  it('CAC blended и по источникам — знаменатель: оплатившие впервые', async () => {
    const c = expectOk(await fin.get(`/analytics/cac?${Q}`));
    expect(c.blended.spendMinor).toBe(K(80000));
    expect(c.blended.newPayingPatients).toBe(3);
    expect(c.blended.cacMinor).toBe(Math.round(K(80000) / 3));
    const ig = c.bySource.find((r: any) => r.code === 'instagram');
    expect(ig.new_paying).toBe(2);
    expect(ig.cac_minor).toBe(K(30000));
    expect(c.unattributedSpendMinor).toBe(K(20000));
    // marketing manager can read CAC (aggregates) but not finance P&L
    expectOk(await mk.get(`/analytics/cac?${Q}`));
    expect((await mk.get(`/analytics/period?${Q}`)).status).toBe(403);
  });
  it('LTV: выручка, вклад, деньги — по когорте оплативших; мало наблюдений помечено', async () => {
    const l = expectOk(await fin.get(`/analytics/ltv?${Q}`));
    expect(l.cohortPatients).toBe(3);
    expect(l.revenueLtvMinor).toBe(K(80000));
    expect(l.contributionLtvMinor).toBe(Math.round(K(80000) / 3));
    expect(l.cashLtvMinor).toBe(Math.round(K(350000) / 3));
    expect(l.sufficient).toBe(false);
  });
  it('конверсии: когорта и поток разделены', async () => {
    const cv = expectOk(await owner.get(`/analytics/conversions?${Q}`));
    expect(cv.cohort.leads).toBe(3);
    expect(cv.cohort.paid).toBe(3);
    expect(cv.flow.newPayingPatients).toBe(3);
  });
  it('дашборд: заявки по источникам не дублируются при нескольких курсах', async () => {
    expectOk(await mgr.post(`/patients/${ids.A.p.id}/courses`, { serviceCode: 'course_instructor_10' }), 201); // second (unpaid) course for A
    const d = expectOk(await owner.get(`/admin/dashboard?${Q}`));
    const ig = d.bySource.find((r: any) => r.source === 'Instagram');
    expect(ig.leads).toBe(2);
  });
});

describe('Drill-down и стол владельца', () => {
  it('drill-down суммируется в агрегат', async () => {
    const rows = expectOk(await fin.get(`/analytics/drill?metric=earned&${Q}`));
    expect(rows.reduce((s: number, r: any) => s + r.amount_minor, 0)).toBe(K(240000)); // equals M-01 (no consultations in this book)
  });
  it('стол владельца: проблемы ранжированы, решения перечислены', async () => {
    const d = expectOk(await owner.get('/admin/owner-desk'));
    expect(d.problems.length).toBeGreaterThan(0);
    for (let i = 1; i < d.problems.length; i++) expect(d.problems[i - 1].score).toBeGreaterThanOrEqual(d.problems[i].score);
    expect(d.decisions.some((x: any) => x.kind === 'period_close')).toBe(true);
    expect((await i1.get('/admin/owner-desk')).status).toBe(403);
  });
});

describe('Прогноз, план-факт, ЦФО, периоды, вознаграждение', () => {
  it('прогноз cash flow перечисляет допущения и учитывает предстоящие выплаты', async () => {
    const f = expectOk(await fin.get('/analytics/cashflow-forecast?weeks=6'));
    expect(f.weeks).toHaveLength(6);
    expect(f.assumptions.length).toBeGreaterThanOrEqual(5);
    const out = f.weeks.reduce((s: number, w: any) => s + w.outflowMinor, 0);
    expect(out).toBeGreaterThanOrEqual(K(160000)); // at least the payable
  });
  it('план-факт по месяцу', async () => {
    const period = TO.slice(0, 7);
    expectOk(await fin.put('/finance/budgets', { period, metric: 'opex', planned: K(50000) }));
    const pf = expectOk(await fin.get(`/analytics/plan-fact?from=${period}-01&to=${TO}`));
    const row = pf.find((r: any) => r.metric === 'opex');
    expect(row.planned).toBe(K(50000));
    expect(typeof row.actual).toBe('number');
  });
  it('P&L ЦФО с распределением общих расходов', async () => {
    const r = expectOk(await fin.get(`/analytics/profit-centers?${Q}`));
    expect(r.centers).toHaveLength(1);
    expect(r.centers[0].earnedRevenueMinor).toBe(K(240000));
    expect(r.sharedCostsMinor).toBe(K(110000));
    expect(r.centers[0].allocatedSharedCostMinor).toBe(K(110000));
  });
  it('закрытый период блокирует новые записи; закрывать текущий нельзя', async () => {
    expect((await fin.post(`/finance/periods/${TO.slice(0, 7)}/close`)).status).toBe(409);
    const prev = new Date(); prev.setUTCDate(1); prev.setUTCMonth(prev.getUTCMonth() - 3);
    const pm = prev.toISOString().slice(0, 7);
    expectOk(await fin.post(`/finance/periods/${pm}/close`));
    expect((await fin.post('/finance/expenses', { category: 'it', amountMinor: 100, incurredOn: `${pm}-15` })).status).toBe(409);
    expect((await fin.post(`/finance/periods/${pm}/reopen`)).status).toBe(409); // only owner
    expectOk(await owner.post(`/finance/periods/${pm}/reopen`));
  });
  it('модель «% от занятия» и «за курс» применяются к начислениям; история сохраняется', async () => {
    expectOk(await fin.post('/finance/compensation-plans', { specialistId: demo.specialists.s3.id, model: 'percent_of_session', percentBp: 6000, validFrom: day(-90) }), 201);
    expect((await fin.post('/finance/compensation-plans', { model: 'per_session', percentBp: 10, validFrom: day(0) })).status).toBe(400);
    const sess = (await i3.get('/pro/sessions')).body.find((s: any) => s.patient_id === ids.C.p.id && s.status === 'scheduled' && new Date(s.scheduled_start) < new Date());
    expectOk(await i3.put(`/pro/sessions/${sess.id}/report`, { interventions: 'x', patientResponse: 'y', assistanceLevel: 'minimal', submit: true }));
    const acc = expectOk(await i3.get('/pro/accruals'));
    expect(acc.items[0].amount_minor).toBe(K(9000)); // 60% of 15 000
    // superseding plan closes the previous one
    expectOk(await fin.post('/finance/compensation-plans', { specialistId: demo.specialists.s3.id, model: 'per_course', amountMinor: K(90000), validFrom: day(0) }), 201);
    const plans = expectOk(await fin.get('/finance/compensation-plans')).filter((p: any) => p.specialist_id === demo.specialists.s3.id);
    expect(plans).toHaveLength(2);
    expect(plans.find((p: any) => p.model === 'percent_of_session').valid_to).not.toBeNull();
    void q; void getPool;
  });
});
