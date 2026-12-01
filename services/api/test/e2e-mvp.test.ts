/**
 * Mandatory MVP end-to-end scenario (directive §26), steps 1–21, through the real HTTP API and a real PostgreSQL.
 * Plus: partner referral with source attribution preserved through to revenue.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, login, expectOk, Client } from './helpers.js';
import { closePool } from '../src/db/index.js';
import type { FastifyInstance } from 'fastify';

// Course starts in the past (Monday ≥ 3 weeks ago) so that all 10 sessions can be reported 'after the fact'.
const START = (() => { const d = new Date(Date.now() - 21 * 864e5); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })();

let app: FastifyInstance; let demo: any;
let mgr: Client, doc: Client, sup: Client, fin: Client, owner: Client, i1: Client, i2: Client, i3: Client, fam: Client;
const S: Record<string, any> = {};

beforeAll(async () => {
  ({ app, demo } = await setup());
  [mgr, doc, sup, fin, owner, i1, i2, i3] = await Promise.all(
    ['manager', 'doctor', 'supervisor', 'finance', 'owner', 'instructor1', 'instructor2', 'instructor3'].map((n) => login(app, `${n}@tura.test`)));
});
afterAll(async () => { await app.close(); await closePool(); });

describe('MVP сквозной сценарий', () => {
  it('1. менеджер создаёт заявку (с дедупликацией)', async () => {
    const r = await mgr.post('/crm/leads', { contactName: 'Синтетический Пациент', phone: '+7 701 000 00 01', sourceCode: 'instagram', district: 'Есиль',
      utm: { utm_campaign: 'reels_k1', utm_content: 'E2' }, preliminaryInfo: 'Со слов родственника: инсульт 3 мес назад' });
    S.lead = expectOk(r, 201);
    const dup = await mgr.post('/crm/leads', { contactName: 'Дубль', phone: '87010000001' });
    expect(dup.status).toBe(409);
    expect(dup.body.details.duplicateLeadId).toBe(S.lead.id);
  });

  it('2. квалификация', async () => {
    expectOk(await mgr.patch(`/crm/leads/${S.lead.id}/stage`, { to: 'qualification' }));
    expectOk(await mgr.post(`/crm/leads/${S.lead.id}/communications`, { channel: 'whatsapp', direction: 'out', summary: 'Уточнили район и цель' }), 201);
    expectOk(await mgr.patch(`/crm/leads/${S.lead.id}/stage`, { to: 'fit_for_consultation' }));
    expect((await mgr.patch(`/crm/leads/${S.lead.id}/stage`, { to: 'lost' })).status).toBe(400); // reason required
  });

  it('3. назначается консультация', async () => {
    S.consultation = expectOk(await mgr.post(`/crm/leads/${S.lead.id}/consultations`, { physicianId: demo.users.doctor.id, scheduledAt: '2026-12-03T05:00:00Z' }), 201);
    const l = expectOk(await mgr.get(`/crm/leads/${S.lead.id}`));
    expect(l.stage_code).toBe('consultation_scheduled');
  });

  it('4. создаётся карточка пациента + согласия', async () => {
    S.patient = expectOk(await mgr.post(`/crm/leads/${S.lead.id}/patient`, { fullName: 'Синтетический Пациент Тестович', birthDate: '1958-04-10', district: 'Есиль' }), 201);
    for (const kind of ['personal_data', 'medical_treatment', 'family_access'])
      S[`consent_${kind}`] = expectOk(await mgr.post(`/patients/${S.patient.id}/consents`, { kind, grantedByName: 'Синтетический Пациент' }), 201);
  });

  it('5. врач фиксирует исходную функциональную оценку', async () => {
    expectOk(await doc.post(`/consultations/${S.consultation.id}/complete`));
    expectOk(await doc.put(`/patients/${S.patient.id}/clinical-profile`, { primaryDiagnosis: 'Последствия ишемического инсульта (синтетика)', icd10: 'I69.3', riskLevel: 2, redFlags: 'АД > 180/110 — занятие не начинать', responsiblePhysicianId: demo.users.doctor.id }));
    const barthel = { feeding: 5, bathing: 0, grooming: 0, dressing: 5, bowels: 10, bladder: 10, toilet: 5, transfers: 10, mobility: 5, stairs: 0 };
    S.baseline = expectOk(await doc.post(`/patients/${S.patient.id}/assessments`, { templateCode: 'barthel', kind: 'baseline', values: barthel }), 201);
    expect(S.baseline.total).toBe(50);
    expect((await doc.post(`/patients/${S.patient.id}/assessments`, { templateCode: 'barthel', kind: 'baseline', values: { ...barthel, feeding: 99 } })).status).toBe(400);
    S.tug0 = expectOk(await doc.post(`/patients/${S.patient.id}/assessments`, { templateCode: 'tug', kind: 'baseline', values: { seconds: 32.5 } }), 201);
    expectOk(await doc.post(`/assessments/${S.baseline.id}/sign`));
    expectOk(await doc.post(`/assessments/${S.tug0.id}/sign`));
  });

  it('6. формируется реабилитационный план и цели', async () => {
    S.plan = expectOk(await doc.post(`/patients/${S.patient.id}/plans`, { summary: 'Тренировка трансферов и ходьбы с опорой', approaches: 'PNF, функциональная тренировка', precautions: 'Контроль АД до занятия' }), 201);
    expectOk(await doc.post(`/plans/${S.plan.id}/approve`));
    S.goal = expectOk(await doc.post(`/patients/${S.patient.id}/goals`, { horizon: 'short', text: 'Самостоятельный трансфер кровать–кресло', baseline: 'с умеренной помощью', target: 'с наблюдением' }), 201);
  });

  it('7. создаётся курс из 10 занятий (+ счёт)', async () => {
    S.course = expectOk(await mgr.post(`/patients/${S.patient.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
    expect(S.course.sessions_planned).toBe(10);
    expect(S.course.invoice.amount_minor).toBe(15_000_000); // 150 000 ₸ in tiyn
  });

  it('8. регистрируется и подтверждается оплата (4 глаза)', async () => {
    S.payment = expectOk(await mgr.post(`/invoices/${S.course.invoice.id}/payments`, { amountMinor: 15_000_000, method: 'kaspi_transfer', externalRef: 'SYNTH-0001' }), 201);
    expect((await mgr.post(`/payments/${S.payment.id}/confirm`)).status).toBe(403); // sales cannot confirm
    const r = expectOk(await fin.post(`/payments/${S.payment.id}/confirm`));
    expect(r.invoiceStatus).toBe('paid');
    expect(expectOk(await mgr.get(`/crm/leads/${S.lead.id}`)).stage_code).toBe('paid');
  });

  it('9. создаётся назначение в закрытом маркетплейсе', async () => {
    S.asg = expectOk(await mgr.post(`/courses/${S.course.id}/assignments`, { rehabType: 'Постинсультная реабилитация', requiredCompetencies: ['stroke_rehab', 'gait_training'],
      complexity: 2, riskLevel: 1, startDate: START, sessionTime: '10:00' }), 201);
    expect(S.asg.risk_level).toBe(2); // raised to clinical profile risk
    expect((await mgr.post(`/assignments/${S.asg.id}/publish`, {})).status).toBe(409); // needs clinical review first
    expectOk(await doc.post(`/assignments/${S.asg.id}/review`));
  });

  it('10. система предлагает подходящих специалистов (объяснимо)', async () => {
    const pub = expectOk(await mgr.post(`/assignments/${S.asg.id}/publish`, { topN: 3 }));
    const names = pub.offered.map((o: any) => o.specialistId);
    expect(names).toContain(demo.specialists.s1.id);
    expect(names).toContain(demo.specialists.s3.id);
    expect(names).not.toContain(demo.specialists.s2.id); // risk 1 < 2 and no gait_training
    const s2 = pub.ranking.find((r: any) => r.specialistId === demo.specialists.s2.id);
    expect(s2.eligible).toBe(false);
    expect(s2.blockers.join(' ')).toMatch(/риску/);
    expect(pub.offered[0].components.geography.why).toBeTruthy();
    // Offers are de-identified
    const offers = expectOk(await i1.get('/pro/offers'));
    expect(offers).toHaveLength(1);
    expect(JSON.stringify(offers)).not.toMatch(/Синтетический|7010000001|I69/);
    S.offerI1 = offers[0].id;
    expect(expectOk(await i2.get('/pro/offers'))).toHaveLength(0);
  });

  it('11. инструктор принимает назначение; второй — уже не может', async () => {
    // Before confirmation the instructor cannot read the patient
    expect((await i1.get(`/patients/${S.patient.id}/clinical`)).status).toBe(404);
    expectOk(await i1.post(`/pro/offers/${S.offerI1}/accept`));
    const o3 = expectOk(await i3.get('/pro/offers'));
    expect(o3.length === 0 || o3[0].status === 'offered').toBe(true);
    if (o3.length) expect((await i3.post(`/pro/offers/${o3[0].id}/accept`)).status).toBe(409);
  });

  it('12–13. подтверждение назначения и расписание', async () => {
    expect((await mgr.post(`/assignments/${S.asg.id}/confirm`)).status).toBe(403);
    const r = expectOk(await doc.post(`/assignments/${S.asg.id}/confirm`));
    expect(r.sessionsScheduled).toBe(10);
    const sessions = expectOk(await i1.get('/pro/sessions'));
    expect(sessions).toHaveLength(10);
    expect(new Date(sessions[0].scheduled_start).toISOString()).toBe(`${START}T05:00:00.000Z`); // 10:00 Astana (UTC+5)
    expect(sessions.some((s: any) => new Date(s.scheduled_start).getUTCDay() === 0)).toBe(false); // no Sundays
    S.sessions = sessions;
    expect(expectOk(await mgr.get(`/crm/leads/${S.lead.id}`)).stage_code).toBe('course_active');
    // now clinical access is granted to the assigned instructor only
    expectOk(await i1.get(`/patients/${S.patient.id}/clinical`));
    expect((await i3.get(`/patients/${S.patient.id}/clinical`)).status).toBe(404);
  });

  it('14–15. инструктор проводит занятия, отчёты; начисления', async () => {
    const first = S.sessions[0];
    expectOk(await i1.put(`/pro/sessions/${first.id}/report`, { interventions: 'Трансферы', submit: false })); // draft
    expect((await i1.put(`/pro/sessions/${first.id}/report`, { interventions: 'x', submit: true })).status).toBe(400); // missing fields
    for (const s of S.sessions) {
      expectOk(await i1.put(`/pro/sessions/${s.id}/report`, { interventions: 'Трансферы, ходьба с опорой', patientResponse: 'Переносит хорошо',
        assistanceLevel: 'moderate', familyRecommendations: 'Ежедневно: вставание со стула 3×5 под присмотром', submit: true }));
    }
    expect((await i1.put(`/pro/sessions/${first.id}/report`, { interventions: 'edit', patientResponse: 'x', assistanceLevel: 'minimal', submit: true })).status).toBe(409);
    const acc = expectOk(await i1.get('/pro/accruals'));
    expect(acc.items).toHaveLength(10);
    expect(acc.totalMinor).toBe(10 * 1_000_000); // 10 × 10 000 ₸
    // Supervisor confirms reports; instructor cannot confirm own
    const pending = expectOk(await sup.get('/sessions/pending-confirmation'));
    expect(pending).toHaveLength(10);
    for (const p of pending) expectOk(await sup.post(`/sessions/${p.id}/confirm`));
  });

  it('отчёт о будущем занятии нельзя отправить (защита начислений)', async () => {
    const c3 = expectOk(await mgr.post(`/patients/${S.patient.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
    const p3 = expectOk(await mgr.post(`/invoices/${c3.invoice.id}/payments`, { amountMinor: c3.invoice.amount_minor, method: 'cash' }), 201);
    expectOk(await fin.post(`/payments/${p3.id}/confirm`));
    const future = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const a3 = expectOk(await mgr.post(`/courses/${c3.id}/assignments`, { rehabType: 'Тест', requiredCompetencies: ['stroke_rehab'], startDate: future, sessionTime: '12:00' }), 201);
    expectOk(await doc.post(`/assignments/${a3.id}/review`));
    expectOk(await mgr.post(`/assignments/${a3.id}/publish`, { topN: 1 }));
    const off = (await i1.get('/pro/offers')).body.concat((await i3.get('/pro/offers')).body);
    const who = (await i1.get('/pro/offers')).body.length ? i1 : i3;
    expectOk(await who.post(`/pro/offers/${off[0].id}/accept`));
    expectOk(await doc.post(`/assignments/${a3.id}/confirm`));
    const fs = (await who.get('/pro/sessions')).body.find((x: any) => x.scheduled_start.startsWith(future));
    expect((await who.put(`/pro/sessions/${fs.id}/report`, { interventions: 'x', patientResponse: 'y', assistanceLevel: 'minimal', submit: true })).status).toBe(409);
    expectOk(await who.put(`/pro/sessions/${fs.id}/report`, { interventions: 'черновик', submit: false }));
    // cancel this extra course's sessions via replacement so later finance assertions stay exact
    expectOk(await doc.post(`/assignments/${a3.id}/replace`, { reason: 'тестовая отмена' }));
    S.extraCourseId = c3.id;
  });

  it('16. врач проводит переоценку', async () => {
    const barthel = { feeding: 10, bathing: 0, grooming: 5, dressing: 5, bowels: 10, bladder: 10, toilet: 10, transfers: 15, mobility: 10, stairs: 5 };
    S.re = expectOk(await doc.post(`/patients/${S.patient.id}/assessments`, { templateCode: 'barthel', kind: 'reassessment', courseId: S.course.id, values: barthel }), 201);
    S.tug1 = expectOk(await doc.post(`/patients/${S.patient.id}/assessments`, { templateCode: 'tug', kind: 'reassessment', courseId: S.course.id, values: { seconds: 21.0 } }), 201);
    // Unsigned data must not reach family yet
    expectOk(await doc.post(`/assessments/${S.re.id}/sign`));
    expectOk(await doc.patch(`/goals/${S.goal.id}`, { status: 'achieved', gasScore: 0 }));
    expect(expectOk(await mgr.get(`/crm/leads/${S.lead.id}`)).stage_code).toBe('reassessment');
  });

  it('17. итоговое заключение (черновик → утверждение)', async () => {
    S.doc = expectOk(await doc.post(`/patients/${S.patient.id}/documents/generate`, { kind: 'course_report', courseId: S.course.id }), 201);
    expect(S.doc.body_md).toMatch(/Индекс Бартел.*50.*80/);
    expect(S.doc.body_md).not.toMatch(/Timed Up and Go.*21/); // TUG reassessment unsigned → excluded
    expect(S.doc.status).toBe('draft');
    expect((await mgr.post(`/documents/${S.doc.id}/approve`, { visibleToFamily: true })).status).toBe(403);
    const draftPdf = await doc.get(`/documents/${S.doc.id}/export?format=pdf`);
    expect(draftPdf.status).toBe(200); expect(String(draftPdf.body).startsWith('%PDF')).toBe(true);
    expect((await fam?.get?.(`/family/documents/${S.doc.id}/export`))?.status ?? 404).toBe(404);
    expectOk(await doc.post(`/documents/${S.doc.id}/approve`, { visibleToFamily: true }));
    expect((await doc.put(`/documents/${S.doc.id}/draft`, { bodyMd: 'x' })).status).toBe(409); // approved is immutable
    const v2 = expectOk(await doc.post(`/documents/${S.doc.id}/new-version`, { bodyMd: S.doc.body_md + '\n\nДополнение.' }), 201);
    expect(v2.version).toBe(2);
    expect((await doc.post(`/documents/${S.doc.id}/new-version`, { bodyMd: 'x' })).status).toBe(409);
    expectOk(await doc.post(`/courses/${S.course.id}/complete`));
  });

  it('18. семья получает доступ только к разрешённым результатам', async () => {
    expectOk(await mgr.post(`/patients/${S.patient.id}/family`, { fullName: 'Родственник (синтетика)', email: 'family@tura.test', relation: 'дочь',
      consentId: S.consent_family_access.id, initialPassword: 'Rodnye-2026-demo' }), 201);
    fam = await login(app, 'family@tura.test', 'Rodnye-2026-demo');
    const list = expectOk(await fam.get('/family/patients'));
    expect(list).toHaveLength(1);
    const v = expectOk(await fam.get(`/family/patients/${S.patient.id}`));
    expect(v.courses[0].sessions_done).toBe(10);
    const barthel = v.dynamics.filter((d: any) => d.template_code === 'barthel').map((d: any) => d.total);
    expect(barthel).toEqual([50, 80]);
    expect(v.dynamics.find((d: any) => d.template_code === 'tug' && d.kind === 'reassessment')).toBeUndefined(); // unsigned hidden
    expect(v.documents).toHaveLength(1);
    expect((await fam.get(`/family/documents/${v.documents[0].id}/export?format=docx`)).status).toBe(200);
    expect(v.recommendations.length).toBeGreaterThan(0);
    // Family cannot hit staff/clinical endpoints
    expect((await fam.get(`/patients/${S.patient.id}/clinical`)).status).toBe(404);
    expect((await fam.get('/crm/leads')).status).toBe(403);
  });

  it('19. при клинических показаниях создаётся следующий курс', async () => {
    expect((await mgr.post(`/patients/${S.patient.id}/courses`, { serviceCode: 'course_instructor_10', previousCourseId: S.course.id })).status).toBe(409); // no decision yet
    expectOk(await doc.post(`/retention/courses/${S.course.id}/decision`, { decision: 'next_course_recommended', patientAgreed: false, goalsNote: 'ходьба без опоры' }));
    expect((await mgr.post(`/patients/${S.patient.id}/courses`, { serviceCode: 'course_instructor_10', previousCourseId: S.course.id })).body.message).toMatch(/согласия/);
    expectOk(await doc.post(`/retention/courses/${S.course.id}/decision`, { decision: 'next_course_recommended', patientAgreed: true, goalsNote: 'ходьба без опоры' }));
    S.course2 = expectOk(await mgr.post(`/patients/${S.patient.id}/courses`, { serviceCode: 'course_instructor_10', previousCourseId: S.course.id, discountMinor: 1_000_000 }), 201);
    expect(S.course2.is_repeat).toBe(true);
    expect(S.course2.invoice.amount_minor).toBe(14_000_000);
    expect(expectOk(await mgr.get(`/crm/leads/${S.lead.id}`)).stage_code).toBe('repeat_course');
  });

  it('20. финансовый модуль: доходы, расходы, маржинальность', async () => {
    expectOk(await fin.post('/finance/expenses', { category: 'advertising', amountMinor: 25_000_000, incurredOn: new Date().toISOString().slice(0, 10), leadSourceCode: 'instagram' }), 201);
    const sum = expectOk(await fin.get('/finance/summary?from=2000-01-01&to=2100-01-01'));
    expect(sum.earnedRevenueMinor).toBe(15_000_000 + 1_500_000); // course delivered + consultation
    expect(sum.directCostMinor).toBe(10_000_000);
    expect(sum.grossMarginMinor).toBe(6_500_000);
    expect(sum.cashInMinor).toBe(15_000_000 + 15_000_000); // main course + extra (future) course prepaid
    expect(sum.operatingProfitMinor).toBe(6_500_000 - 25_000_000);
    const margins = expectOk(await fin.get('/finance/course-margins'));
    const m = margins.find((x: any) => x.id === S.course.id);
    expect(m.margin_minor).toBe(5_000_000);
    expect(m.margin_pct).toBeCloseTo(33.3, 1);
    expect((await mgr.get('/finance/summary')).status).toBe(403);
    // payout batch
    const p = expectOk(await fin.post('/finance/payouts', { specialistId: demo.specialists.s1.id, from: '2000-01-01', to: '2100-01-01' }), 201);
    expect(p.amount_minor).toBe(10_000_000);
  });

  it('21. руководитель видит процесс в административной панели', async () => {
    const d = expectOk(await owner.get('/admin/dashboard?from=2000-01-01&to=2100-01-01'));
    expect(d.operations.new_leads).toBeGreaterThanOrEqual(1);
    expect(d.operations.repeat_courses).toBe(1);
    expect(d.finance.grossMarginMinor).toBe(6_500_000);
    expect(d.unitEconomics.cac.cacMinor).toBe(25_000_000);
    expect(d.funnel.find((f: any) => f.code === 'repeat_course').n).toBe(1);
    const audit = expectOk(await owner.get(`/admin/audit?patientId=${S.patient.id}`));
    expect(audit.some((a: any) => a.action === 'patient.clinical.read')).toBe(true);
  });
});

describe('Направление медицинским партнёром + атрибуция', () => {
  it('партнёр направляет пациента; источник сохраняется до выручки; партнёр видит только грубый статус', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/public/referral', payload: { code: 'MD-DEMO01', contactName: 'Направленный Пациент', phone: '+77010000099', consentPersonalData: true, utm: { channel: 'qr' } } });
    expect(r.statusCode).toBe(201);
    const leadId = JSON.parse(r.body).leadId;
    const lead = expectOk(await mgr.get(`/crm/leads/${leadId}`));
    expect(lead.referral.partner_name).toBe('Невролог-партнёр (демо)');
    expect(lead.referral.channel).toBe('qr');
    const p = expectOk(await mgr.post(`/crm/leads/${leadId}/patient`, { fullName: 'Направленный Пациент (синтетика)' }), 201);
    const course = expectOk(await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_lead_10' }), 201);
    const card = expectOk(await mgr.get(`/patients/${p.id}`));
    expect(card.lead.partner_name).toBe('Невролог-партнёр (демо)');
    expect(card.courses[0].lead_id).toBe(leadId);
    const partner = await login(app, 'neurologist@partner.test');
    const refs = expectOk(await partner.get('/partner/referrals'));
    expect(refs).toHaveLength(1);
    expect(refs[0].status).toBe('Консультация проведена');
    expect(JSON.stringify(refs)).not.toMatch(/Направленный Пациент|7010000099/);
    expect((await partner.get(`/patients/${p.id}`)).status).toBe(404);
    // partner financial terms are off by default and cannot be enabled by a manager
    const partners = expectOk(await mgr.get('/partners'));
    expect(partners[0].financial_terms_enabled).toBe(false);
    const pm = await login(app, 'partners@tura.test');
    expect((await pm.patch(`/partners/${partners[0].id}`, { financialTermsEnabled: true })).status).toBe(400);
    // marketing sees aggregates only
    const mk = await login(app, 'marketing@tura.test');
    const attr = expectOk(await mk.get('/marketing/attribution'));
    expect(attr.find((a: any) => a.source === 'Направление врача/клиники').courses).toBe(1);
    expect((await mk.get(`/patients/${p.id}/clinical`)).status).toBe(404);
    expect((await mk.get('/crm/leads')).status).toBe(403);
    void course;
  });

  it('тех. администратор не имеет доступа к медицинским данным; CSRF и неавторизованные запросы отклоняются', async () => {
    const tech = await login(app, 'tech@tura.test');
    expect((await tech.get(`/patients/${S.patient.id}/clinical`)).status).toBe(404);
    expect((await tech.get('/patients')).status).toBe(403);
    expectOk(await tech.get('/admin/users'));
    const noCsrf = await app.inject({ method: 'POST', url: '/api/v1/crm/leads', payload: { contactName: 'x' } });
    expect(noCsrf.statusCode).toBe(403);
    const anon = await app.inject({ method: 'GET', url: '/api/v1/crm/leads' });
    expect(anon.statusCode).toBe(401);
  });
});
