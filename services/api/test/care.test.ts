import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setup, login, expectOk, Client } from './helpers.js';
import { closePool } from '../src/db/index.js';

let app: FastifyInstance; let demo: any;
let mgr: Client, doc: Client, sup: Client, fin: Client, i1: Client, fam: Client;
const START = (() => { const d = new Date(Date.now() - 12 * 864e5); return d.toISOString().slice(0, 10); })();
const S: Record<string, any> = {};

beforeAll(async () => {
  ({ app, demo } = await setup());
  [mgr, doc, sup, fin, i1] = await Promise.all(['manager', 'doctor', 'supervisor', 'finance', 'instructor1'].map((n) => login(app, `${n}@tura.test`)));
  const lead = expectOk(await mgr.post('/crm/leads', { contactName: 'Уход Тест', district: 'Есиль' }), 201);
  S.p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: 'Уход Тест', district: 'Есиль' }), 201);
  for (const kind of ['personal_data', 'medical_treatment', 'family_access']) S[kind] = expectOk(await mgr.post(`/patients/${S.p.id}/consents`, { kind, grantedByName: 'x' }), 201);
  expectOk(await doc.put(`/patients/${S.p.id}/clinical-profile`, { riskLevel: 2, responsiblePhysicianId: demo.users.doctor.id }));
  S.plan = expectOk(await doc.post(`/patients/${S.p.id}/plans`, { summary: 'Ходьба', requiredMetrics: ['spo2'] }), 201);
  expectOk(await doc.post(`/plans/${S.plan.id}/approve`));
  S.b0 = expectOk(await doc.post(`/patients/${S.p.id}/assessments`, { templateCode: 'tug', kind: 'baseline', values: { seconds: 30 } }), 201);
  expectOk(await doc.post(`/assessments/${S.b0.id}/sign`));
  S.goal = expectOk(await doc.post(`/patients/${S.p.id}/goals`, { horizon: 'short', text: 'Трансфер с наблюдением' }), 201);
  S.co = expectOk(await mgr.post(`/patients/${S.p.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
  const pay = expectOk(await mgr.post(`/invoices/${S.co.invoice.id}/payments`, { amountMinor: 10_000_000, method: 'cash' }), 201);
  expectOk(await fin.post(`/payments/${pay.id}/confirm`));
  const a = expectOk(await mgr.post(`/courses/${S.co.id}/assignments`, { rehabType: 'Тест', requiredCompetencies: ['stroke_rehab'], startDate: START, sessionTime: '10:00' }), 201);
  expectOk(await doc.post(`/assignments/${a.id}/review`));
  expectOk(await mgr.post(`/assignments/${a.id}/publish`, { topN: 5 }));
  const off = (await i1.get('/pro/offers')).body.find((o: any) => o.status === 'offered');
  expectOk(await i1.post(`/pro/offers/${off.id}/accept`));
  expectOk(await doc.post(`/assignments/${a.id}/confirm`));
  S.sessions = (await i1.get('/pro/sessions')).body.filter((s: any) => s.patient_id === S.p.id).sort((x: any, y: any) => x.seq - y.seq);
  expectOk(await mgr.post(`/patients/${S.p.id}/family`, { fullName: 'Родственник', email: 'fam2@tura.test', relation: 'сын', consentId: S.family_access.id, initialPassword: 'Semya-2026-proba' }), 201);
  fam = await login(app, 'fam2@tura.test', 'Semya-2026-proba');
});
afterAll(async () => { await app.close(); await closePool(); });

const quick = { items: [{ category: 'transfers', reps: 10, assistance: 'moderate' as const }, { category: 'gait', distanceM: 40, minutes: 15, assistance: 'minimal' as const }],
  aids: ['walker' as const], tolerance: 'good' as const, fatigue: 3, bpBefore: { sys: 135, dia: 80 }, bpAfter: { sys: 140, dia: 85 }, hr: 82, spo2: 97 };

describe('Быстрый структурированный отчёт', () => {
  it('конфигурация формы: обязательные показатели по риску и плану, категории', async () => {
    const cfg = expectOk(await i1.get(`/pro/sessions/${S.sessions[0].id}/report-config`));
    expect(cfg.required.sort()).toEqual(['bp', 'hr', 'spo2']);
    expect(cfg.categories.length).toBeGreaterThanOrEqual(10);
  });
  it('без обязательных показателей отчёт не отправляется; с ними — краткое резюме формируется автоматически', async () => {
    const r = await i1.put(`/pro/sessions/${S.sessions[0].id}/report`, { structured: { ...quick, spo2: undefined }, submit: true });
    expect(r.status).toBe(400);
    expect(r.body.details.missing).toContain('SpO2');
    const ok = expectOk(await i1.put(`/pro/sessions/${S.sessions[0].id}/report`, { structured: quick, familyRecommendations: 'Вставание со стула 3×5', submit: true }));
    expect(ok.safetyAlerts).toEqual([]);
    const cl = expectOk(await doc.get(`/patients/${S.p.id}/clinical`));
    const s0 = cl.sessions.find((s: any) => s.id === S.sessions[0].id);
    expect(s0.interventions).toMatch(/Трансферы, 10 повт., умеренная помощь; Ходьба, 15 мин, 40 м/);
    expect(s0.assistance_level).toBe('moderate'); // the highest assistance among items
  });
  it('сигнал безопасности (АД ≥ 180/110) создаёт инцидент и уведомляет врача', async () => {
    const r = expectOk(await i1.put(`/pro/sessions/${S.sessions[1].id}/report`, { structured: { ...quick, bpBefore: { sys: 185, dia: 100 } }, submit: true }));
    expect(r.safetyAlerts[0]).toMatch(/185\/100/);
    const cl = expectOk(await doc.get(`/patients/${S.p.id}/clinical`));
    expect(cl.incidents.some((i: any) => /Сигнал безопасности/.test(i.description))).toBe(true);
  });
});

describe('TURA Pro — главный экран', () => {
  it('отчёты к заполнению, начисления месяца, ожидаемая выплата, предупреждения', async () => {
    const h = expectOk(await i1.get('/pro/home'));
    expect(h.reportsDue.length).toBeGreaterThan(0);
    expect(h.money.monthAccruedMinor).toBeGreaterThanOrEqual(0); // depends on calendar month
    expect(h.money.expectedPayoutMinor).toBe(2 * 1_000_000);
    expect(h.activeCourses).toBe(1);
    const pts = expectOk(await i1.get('/pro/patients'));
    expect(pts[0].sessions_done).toBe(2);
  });
  it('запрос супервизии попадает в рабочее место медицинского руководителя', async () => {
    expectOk(await i1.post('/pro/supervision', { patientId: S.p.id, question: 'Нарастает спастичность в кисти, корректировать план?', urgency: 'urgent' }), 201);
    const q = expectOk(await doc.get('/quality/overview'));
    expect(q.supervisionRequests[0].urgency).toBe('urgent');
    expectOk(await doc.post(`/quality/supervision/${q.supervisionRequests[0].id}/answer`, { answer: 'Добавить позиционирование, осмотр врача в пятницу' }));
    expect((await i1.get('/quality/overview')).status).toBe(403);
  });
});

describe('TURA Family — корректная динамика и оплаты', () => {
  it('одна оценка показывается как исходный показатель, без «улучшения»', async () => {
    const v = expectOk(await fam.get(`/family/patients/${S.p.id}`));
    const tug = v.scales.find((x: any) => x.code === 'tug');
    expect(tug.singleMeasurement).toBe(true);
    expect(tug.direction).toBe('baseline_only');
    expect(tug.absoluteChange).toBeNull();
    expect(v.payments.paidMinor).toBe(10_000_000);
    expect(v.payments.upcomingMinor).toBe(15_000_000 - 10_000_000); // contracted, not delivered & not paid
    expect(v).toHaveProperty('next');
  });
  it('после повторной подписанной оценки: исходное, текущее, изменение и направление с учётом шкалы', async () => {
    const re = expectOk(await doc.post(`/patients/${S.p.id}/assessments`, { templateCode: 'tug', kind: 'reassessment', courseId: S.co.id, values: { seconds: 22 } }), 201);
    expectOk(await doc.post(`/assessments/${re.id}/sign`));
    const v = expectOk(await fam.get(`/family/patients/${S.p.id}`));
    const tug = v.scales.find((x: any) => x.code === 'tug');
    expect(tug.baseline.value).toBe(30); expect(tug.current.value).toBe(22);
    expect(tug.absoluteChange).toBe(-8);
    expect(tug.direction).toBe('improved'); // lower is better for TUG
    expect(tug.series).toHaveLength(2);
    expect(v).not.toHaveProperty('recoveryPercent');
  });
  it('обратная связь семьи', async () => {
    expectOk(await fam.post(`/family/patients/${S.p.id}/feedback`, { courseId: S.co.id, rating: 2, text: 'Опоздания' }), 201);
    const q = expectOk(await doc.get('/quality/overview'));
    expect(q.complaints[0].rating).toBe(2);
  });
});

describe('TURA Retention', () => {
  it('сигналы «осталось 3 / 1 занятие», задачи ответственным, клиническое решение', async () => {
    // complete sessions 3..7 → 3 left
    for (const s of S.sessions.slice(2, 7)) expectOk(await i1.put(`/pro/sessions/${s.id}/report`, { structured: quick, submit: true }));
    let b = expectOk(await mgr.get('/retention/board'));
    expect(b.groups.three_left?.length).toBe(1);
    expect(b.groups.awaiting_clinical_decision?.length).toBe(1); // reassessment signed, no decision yet
    for (const s of S.sessions.slice(7, 9)) expectOk(await i1.put(`/pro/sessions/${s.id}/report`, { structured: quick, submit: true }));
    b = expectOk(await mgr.get('/retention/board'));
    expect(b.groups.one_left?.length).toBe(1);
    expect((await mgr.post(`/retention/courses/${S.co.id}/decision`, { decision: 'goals_achieved' })).status).toBe(403); // physician only
    expect((await doc.post(`/retention/courses/${S.co.id}/decision`, { decision: 'declined' })).status).toBe(400); // reason required
    expectOk(await doc.post(`/retention/courses/${S.co.id}/decision`, { decision: 'declined', nonRenewalReason: 'price' }));
    b = expectOk(await mgr.get('/retention/board'));
    expect(b.groups.awaiting_clinical_decision).toBeUndefined();
    const an = expectOk(await mgr.get('/retention/analytics'));
    expect(an.nonRenewalReasons[0]).toEqual({ reason: 'price', n: 1 });
  });
});

describe('TURA Quality', () => {
  it('профиль качества без сводного балла; недостаток данных помечен', async () => {
    const r = expectOk(await doc.get('/quality/specialists'));
    const s1 = r.specialists.find((x: any) => x.specialistId === demo.specialists.s1.id);
    expect(s1.sessionsDelivered).toBe(9);
    expect(s1.documentation.vitalsForRiskPatients.pct).toBe(100);
    expect(s1.dataSufficient).toBe(false);
    expect(s1.feedback.sufficient).toBe(false);
    expect(s1).not.toHaveProperty('score');
    expect(r.method).toMatch(/не рассчитывается/);
  });
  it('история изменений плана с причиной', async () => {
    expect((await doc.post(`/patients/${S.p.id}/plans`, { summary: 'Ходьба + баланс', revisesPlanId: S.plan.id })).status).toBe(400);
    expectOk(await doc.post(`/patients/${S.p.id}/plans`, { summary: 'Ходьба + баланс', revisesPlanId: S.plan.id, changeReason: 'Улучшение TUG, добавить баланс' }), 201);
    const h = expectOk(await doc.get(`/quality/patients/${S.p.id}/plan-history`));
    expect(h.map((x: any) => x.version)).toEqual([1, 2]);
    expect(h[1].change_reason).toMatch(/TUG/);
  });
});
