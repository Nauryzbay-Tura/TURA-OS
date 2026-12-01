/** Regression tests for AUDIT_V0.1.0.md findings. Each test is named after the finding id. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setup, login, expectOk, Client } from './helpers.js';
import { closePool, getPool, q, one } from '../src/db/index.js';
import { seedOrg, createUser, createSpecialist } from '../src/db/seed.js';

let app: FastifyInstance; let demo: any;
let mgr: Client, doc: Client, fin: Client, owner: Client, i1: Client, i3: Client;
let bOwner: Client, bMgr: Client; let orgB: any;
const START = (() => { const d = new Date(Date.now() - 21 * 864e5); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })();

async function patientWithConsents(name: string, phone?: string) {
  const lead = expectOk(await mgr.post('/crm/leads', { contactName: name, phone, sourceCode: 'instagram', district: 'Есиль' }), 201);
  const p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: name }), 201);
  for (const kind of ['personal_data', 'medical_treatment']) expectOk(await mgr.post(`/patients/${p.id}/consents`, { kind, grantedByName: name }), 201);
  return { lead, p };
}
async function paidCourse(pid: string, svc = 'course_instructor_10') {
  const co = expectOk(await mgr.post(`/patients/${pid}/courses`, { serviceCode: svc }), 201);
  const pay = expectOk(await mgr.post(`/invoices/${co.invoice.id}/payments`, { amountMinor: co.invoice.amount_minor, method: 'cash' }), 201);
  expectOk(await fin.post(`/payments/${pay.id}/confirm`));
  return co;
}
async function assigned(courseId: string, startDate = START, who: Client = i1, time = '15:00') {
  const a = expectOk(await mgr.post(`/courses/${courseId}/assignments`, { rehabType: 'Тест', requiredCompetencies: ['stroke_rehab'], startDate, sessionTime: time }), 201);
  expectOk(await doc.post(`/assignments/${a.id}/review`));
  expectOk(await mgr.post(`/assignments/${a.id}/publish`, { topN: 5 }));
  const offers = (await who.get('/pro/offers')).body.filter((o: any) => o.status === 'offered' && o.session_time.startsWith(time) && o.start_date === startDate);
  expectOk(await who.post(`/pro/offers/${offers[0].id}/accept`));
  return a;
}

beforeAll(async () => {
  ({ app, demo } = await setup());
  [mgr, doc, fin, owner, i1, i3] = await Promise.all(['manager', 'doctor', 'finance', 'owner', 'instructor1', 'instructor3'].map((n) => login(app, `${n}@tura.test`)));
  const db = getPool();
  const b = await seedOrg(db, 'Другая организация (синтетика)');
  orgB = b;
  await q(db, `update settings set value='false' where organization_id=$1 and key='security.mfa_required_for_privileged'`, [b.org.id]);
  await createUser(db, b.org.id, 'owner@other.test', 'Владелец B', ['owner']);
  await createUser(db, b.org.id, 'manager@other.test', 'Менеджер B', ['sales_manager']);
  [bOwner, bMgr] = await Promise.all([login(app, 'owner@other.test'), login(app, 'manager@other.test')]);
});
afterAll(async () => { await app.close(); await closePool(); });

describe('Межорганизационная изоляция', () => {
  it('ISO: сотрудник другой организации не видит пациентов, заявки, назначения, аудит', async () => {
    const { lead, p } = await patientWithConsents('Изоляция Тест');
    expect((await bOwner.get(`/patients/${p.id}`)).status).toBe(404);
    expect((await bOwner.get(`/patients/${p.id}/clinical`)).status).toBe(404);
    expect((await bMgr.get(`/crm/leads/${lead.id}`)).status).toBe(404);
    expect((await bMgr.patch(`/crm/leads/${lead.id}/stage`, { to: 'qualification' })).status).toBe(404);
    expect((await bOwner.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' })).status).toBe(404);
    expect(expectOk(await bMgr.get('/crm/leads')).length).toBe(0);
    expect(expectOk(await bOwner.get('/patients')).length).toBe(0);
  });

  it('A-02: журнал аудита организации B не содержит записей организации A (в т.ч. без автора)', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/public/referral', payload: { code: 'MD-DEMO01', contactName: 'Публичное направление', phone: '+77010001234', consentPersonalData: true } });
    expect(r.statusCode).toBe(201);
    const auditB = expectOk(await bOwner.get('/admin/audit?limit=1000'));
    expect(auditB.some((a: any) => a.action === 'referral.public' || a.action === 'lead.create')).toBe(false);
    const auditA = expectOk(await owner.get('/admin/audit?limit=1000'));
    expect(auditA.some((a: any) => a.action === 'referral.public')).toBe(true);
  });

  it('A-01: нельзя привязать как «родственника» учётку другой организации или сотрудника', async () => {
    const { p } = await patientWithConsents('Семья Тест');
    const fc = expectOk(await mgr.post(`/patients/${p.id}/consents`, { kind: 'family_access', grantedByName: 'x' }), 201);
    const base = { fullName: 'X', relation: 'сын', consentId: fc.id, initialPassword: 'long-enough-1' };
    expect((await mgr.post(`/patients/${p.id}/family`, { ...base, email: 'owner@other.test' })).status).toBe(409);
    expect((await mgr.post(`/patients/${p.id}/family`, { ...base, email: 'doctor@tura.test' })).status).toBe(409);
  });

  it('A-03: ссылки на пользователей и филиалы другой организации отклоняются', async () => {
    const otherUser = await one(getPool(), `select id from users where email='manager@other.test'`);
    const { lead } = await patientWithConsents('Ссылки Тест');
    expect((await mgr.post('/crm/tasks', { title: 'x', leadId: lead.id, assigneeId: otherUser.id })).status).toBe(400);
    expect((await mgr.patch(`/crm/leads/${lead.id}`, { managerId: otherUser.id })).status).toBe(400);
    const tech = await login(app, 'tech@tura.test');
    expect((await tech.post('/admin/users', { fullName: 'x', email: 'x@tura.test', password: 'long-enough-1', roles: [{ role: 'sales_manager', branchId: orgB.branch.id }] })).status).toBe(400);
  });
});

describe('Надёжность и ошибки', () => {
  it('A-04: некорректный идентификатор → 404, не 500', async () => {
    expect((await mgr.get('/patients/not-a-uuid')).status).toBe(404);
    expect((await mgr.get('/crm/leads/123')).status).toBe(404);
    expect((await fin.post('/payments/xyz/confirm')).status).toBe(404);
  });

  it('A-05: номера счетов уникальны в параллельных запросах и не конфликтуют между организациями', async () => {
    const { p } = await patientWithConsents('Счета Тест');
    const res = await Promise.all(Array.from({ length: 6 }, () => mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' })));
    expect(res.every((r) => r.status === 201)).toBe(true);
    const nums = res.map((r) => r.body.invoice.number);
    expect(new Set(nums).size).toBe(6);
    // org B gets its own sequence starting at 00001 without clashing
    const lb = expectOk(await bMgr.post('/crm/leads', { contactName: 'B' }), 201);
    const pb = expectOk(await bMgr.post(`/crm/leads/${lb.id}/patient`, { fullName: 'B пациент' }), 201);
    const cb = expectOk(await bMgr.post(`/patients/${pb.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
    expect(cb.invoice.number).toMatch(/-00001$/);
  });

  it('A-06: параллельные оплаты не превышают сумму счёта', async () => {
    const { p } = await patientWithConsents('Гонка оплат');
    const co = expectOk(await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
    const res = await Promise.all(Array.from({ length: 4 }, () => mgr.post(`/invoices/${co.invoice.id}/payments`, { amountMinor: co.invoice.amount_minor, method: 'cash' })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
  });

  it('A-08: повтор запроса с тем же Idempotency-Key не создаёт дубль', async () => {
    const { p } = await patientWithConsents('Идемпотентность');
    const r1 = await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' }, { 'idempotency-key': 'course-k1' });
    const r2 = await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' }, { 'idempotency-key': 'course-k1' });
    expect(r1.status).toBe(201); expect(r2.status).toBe(201);
    expect(r2.body.id).toBe(r1.body.id);
    const n = await one(getPool(), `select count(*)::int n from courses where patient_id=$1`, [p.id]);
    expect(n.n).toBe(1);
    const r3 = await mgr.post(`/invoices/${r1.body.invoice.id}/payments`, { amountMinor: 100, method: 'cash' }, { 'idempotency-key': 'course-k1' });
    expect(r3.status).toBe(409);
  });

  it('A-22: повторное завершение консультации не создаёт второй счёт', async () => {
    const lead = expectOk(await mgr.post('/crm/leads', { contactName: 'Консультация 2×' }), 201);
    const co = expectOk(await mgr.post(`/crm/leads/${lead.id}/consultations`, { physicianId: demo.users.doctor.id, scheduledAt: new Date().toISOString() }), 201);
    const p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: 'Консультация 2×' }), 201);
    const [a, b] = await Promise.all([doc.post(`/consultations/${co.id}/complete`), doc.post(`/consultations/${co.id}/complete`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const n = await one(getPool(), `select count(*)::int n from invoices where patient_id=$1`, [p.id]);
    expect(n.n).toBe(1);
  });

  it('A-23: параллельное создание карточки пациента из одной заявки → одна карточка', async () => {
    const lead = expectOk(await mgr.post('/crm/leads', { contactName: 'Дубль карточки' }), 201);
    const res = await Promise.all([1, 2, 3].map(() => mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: 'Дубль карточки' })));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
  });
});

describe('Клиническая безопасность', () => {
  it('A-09: подписанная оценка неизменяема даже прямым SQL', async () => {
    const { p } = await patientWithConsents('Неизменяемость');
    const a = expectOk(await doc.post(`/patients/${p.id}/assessments`, { templateCode: 'fac', kind: 'baseline', values: { fac: 2 } }), 201);
    expectOk(await doc.post(`/assessments/${a.id}/sign`));
    await expect(q(getPool(), `update assessments set total=5 where id=$1`, [a.id])).rejects.toThrow(/immutable/);
    await expect(q(getPool(), `delete from audit_log where id=(select max(id) from audit_log)`)).rejects.toThrow(/append-only/);
  });

  it('A-10: назначение не подтверждается без согласий пациента', async () => {
    const lead = expectOk(await mgr.post('/crm/leads', { contactName: 'Без согласий' }), 201);
    const p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: 'Без согласий' }), 201);
    const co = await paidCourse(p.id);
    const a = await assigned(co.id, START, i1);
    const r = await doc.post(`/assignments/${a.id}/confirm`);
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/согласий/);
    for (const kind of ['personal_data', 'medical_treatment']) expectOk(await mgr.post(`/patients/${p.id}/consents`, { kind, grantedByName: 'x' }), 201);
    expectOk(await doc.post(`/assignments/${a.id}/confirm`));
    // A-14: the assigned specialist has no false conflict with her own assignment
    const m = expectOk(await mgr.get(`/assignments/${a.id}/matches`));
    const me = m.ranking.find((x: any) => x.specialistId === demo.specialists.s1.id);
    expect(me.blockers.join()).not.toMatch(/Конфликт расписания/);
  });

  it('A-11: доступ инструктора к карте заканчивается через 30 дней после завершения курса', async () => {
    const { p } = await patientWithConsents('Окно доступа');
    const co = await paidCourse(p.id);
    const a = await assigned(co.id, START, i3, '12:00');
    expectOk(await doc.post(`/assignments/${a.id}/confirm`));
    for (const s of (await i3.get('/pro/sessions')).body.filter((x: any) => x.patient_id === p.id))
      expectOk(await i3.put(`/pro/sessions/${s.id}/report`, { interventions: 'x', patientResponse: 'y', assistanceLevel: 'minimal', submit: true }));
    expectOk(await doc.post(`/courses/${co.id}/complete`));
    expectOk(await i3.get(`/patients/${p.id}/clinical`));
    await q(getPool(), `update courses set completed_at = now() - interval '31 days' where id=$1`, [co.id]);
    expect((await i3.get(`/patients/${p.id}/clinical`)).status).toBe(404);
  });

  it('A-15: после отказа всех специалистов назначение можно опубликовать повторно', async () => {
    const { p } = await patientWithConsents('Повторная публикация');
    const co = await paidCourse(p.id);
    const a = expectOk(await mgr.post(`/courses/${co.id}/assignments`, { rehabType: 'Тест', requiredCompetencies: ['stroke_rehab'], startDate: START, sessionTime: '18:00' }), 201);
    expectOk(await doc.post(`/assignments/${a.id}/review`));
    expectOk(await mgr.post(`/assignments/${a.id}/publish`, { topN: 5 }));
    for (const cl of [i1, i3]) for (const o of (await cl.get('/pro/offers')).body.filter((o: any) => o.status === 'offered')) await cl.post(`/pro/offers/${o.id}/decline`);
    expectOk(await mgr.post(`/assignments/${a.id}/publish`, { topN: 5 }));
  });
});

describe('Финансы', () => {
  it('A-12: выручка по занятиям в сумме точно равна цене курса (нет потери тиынов)', async () => {
    await q(getPool(), `update services set price_minor=10000003 where code='course_lead_10' and organization_id=$1`, [demo.org.id]);
    const { p } = await patientWithConsents('Округление');
    const co = await paidCourse(p.id, 'course_lead_10');
    const a = await assigned(co.id, START, i3, '08:00');
    expectOk(await doc.post(`/assignments/${a.id}/confirm`));
    for (const s of (await i3.get('/pro/sessions')).body.filter((x: any) => x.patient_id === p.id))
      expectOk(await i3.put(`/pro/sessions/${s.id}/report`, { interventions: 'x', patientResponse: 'y', assistanceLevel: 'minimal', submit: true }));
    const m = expectOk(await fin.get('/finance/course-margins')).find((x: any) => x.id === co.id);
    expect(m.earned_minor).toBe(10000003);
  });

  it('A-17: досрочное завершение — счёт уменьшается до оказанного, задолженность корректна', async () => {
    const { p } = await patientWithConsents('Досрочное завершение');
    const co = expectOk(await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
    const pay = expectOk(await mgr.post(`/invoices/${co.invoice.id}/payments`, { amountMinor: 5_000_000, method: 'cash' }), 201);
    expectOk(await fin.post(`/payments/${pay.id}/confirm`));
    const a = await assigned(co.id, START, i3, '19:00');
    expectOk(await doc.post(`/assignments/${a.id}/confirm`));
    const ss = (await i3.get('/pro/sessions')).body.filter((x: any) => x.patient_id === p.id).slice(0, 4);
    for (const s of ss) expectOk(await i3.put(`/pro/sessions/${s.id}/report`, { interventions: 'x', patientResponse: 'y', assistanceLevel: 'minimal', submit: true }));
    const r = expectOk(await doc.post(`/courses/${co.id}/cancel`, { reason: 'госпитализация' }));
    expect(r.sessionsDone).toBe(4);
    expect(r.deliveredMinor).toBe(6_000_000);
    const card = expectOk(await mgr.get(`/patients/${p.id}`));
    const inv = card.invoices.find((i: any) => i.id === co.invoice.id);
    expect(inv.adjusted_amount_minor).toBe(6_000_000);
    expect(inv.amount_minor).toBe(15_000_000); // original kept for history
  });
});
