import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setup, login, expectOk, Client } from './helpers.js';
import { closePool, getPool } from '../src/db/index.js';

let app: FastifyInstance; let demo: any;
let mgr: Client, doc: Client, fin: Client, i1: Client, i2: Client, i3: Client;
// a Monday two weeks ahead (future, so sessions stay 'scheduled')
const MON = (() => { const d = new Date(Date.now() + 14 * 864e5); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })();
const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function paidCourse(name: string, district: string) {
  const lead = expectOk(await mgr.post('/crm/leads', { contactName: name, district }), 201);
  const p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: name, district }), 201);
  for (const kind of ['personal_data', 'medical_treatment']) expectOk(await mgr.post(`/patients/${p.id}/consents`, { kind, grantedByName: name }), 201);
  const co = expectOk(await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
  const pay = expectOk(await mgr.post(`/invoices/${co.invoice.id}/payments`, { amountMinor: co.invoice.amount_minor, method: 'cash' }), 201);
  expectOk(await fin.post(`/payments/${pay.id}/confirm`));
  return { p, co };
}
async function assignment(courseId: string, time: string, comps = ['stroke_rehab'], start = MON) {
  const a = expectOk(await mgr.post(`/courses/${courseId}/assignments`, { rehabType: 'Тест', requiredCompetencies: comps, startDate: start, sessionTime: time }), 201);
  expectOk(await doc.post(`/assignments/${a.id}/review`));
  return a;
}
async function take(a: any, who: Client, time: string) {
  expectOk(await mgr.post(`/assignments/${a.id}/publish`, { topN: 5 }));
  const off = (await who.get('/pro/offers')).body.find((o: any) => o.status === 'offered' && o.session_time.startsWith(time));
  expectOk(await who.post(`/pro/offers/${off.id}/accept`));
  expectOk(await doc.post(`/assignments/${a.id}/confirm`));
}

beforeAll(async () => {
  ({ app, demo } = await setup());
  [mgr, doc, fin, i1, i2, i3] = await Promise.all(['manager', 'doctor', 'finance', 'instructor1', 'instructor2', 'instructor3'].map((n) => login(app, `${n}@tura.test`)));
});
afterAll(async () => { await app.close(); await closePool(); });

describe('Рабочие часы, отпуска, дорога', () => {
  it('вне рабочих часов специалист не проходит подбор; в рабочие — проходит', async () => {
    expectOk(await i1.put(`/dispatch/specialists/${demo.specialists.s1.id}/working-hours`, { hours: [1, 2, 3, 4, 5].map((w) => ({ weekday: w, start: '09:00', end: '13:00' })) }));
    expect((await i1.put(`/dispatch/specialists/${demo.specialists.s3.id}/working-hours`, { hours: [] })).status).toBe(404); // not own
    const { co } = await paidCourse('Часы', 'Есиль');
    const late = await assignment(co.id, '15:00');
    const m = expectOk(await mgr.get(`/assignments/${late.id}/matches`));
    expect(m.ranking.find((r: any) => r.specialistId === demo.specialists.s1.id).blockers.join()).toMatch(/слотов/);
    expect(m.ranking.find((r: any) => r.specialistId === demo.specialists.s3.id).eligible).toBe(true);
  });

  it('отпуск сдвигает старт курса и показывается в объяснении подбора', async () => {
    const r = expectOk(await i3.post(`/dispatch/specialists/${demo.specialists.s3.id}/time-off`, { kind: 'vacation', startsAt: `${MON}T00:00:00+05:00`, endsAt: `${addDays(MON, 2)}T23:59:00+05:00` }), 201);
    expect(r.affectedSessions).toEqual([]);
    const { co } = await paidCourse('Отпуск', 'Есиль');
    const a = await assignment(co.id, '12:00');
    const m = expectOk(await mgr.get(`/assignments/${a.id}/matches`));
    const s3 = m.ranking.find((x: any) => x.specialistId === demo.specialists.s3.id);
    expect(s3.eligible).toBe(true);
    expect(s3.components.availability.why).toMatch(/сдвинется на 3/);
    await take(a, i3, '12:00');
    const ss = (await i3.get('/pro/sessions')).body.filter((s: any) => s.patient_id === co.patient_id);
    expect(ss).toHaveLength(10);
    expect(ss[0].scheduled_start.slice(0, 10)).toBe(addDays(MON, 3));
  });

  it('время на дорогу между районами учитывается в свободных слотах', async () => {
    expectOk(await doc.put('/dispatch/travel-matrix', { rows: [{ from: 'Есиль', to: 'Сарыарка', minutes: 40 }] }));
    // s3 has 12:00–13:00 sessions in Есиль from MON+3
    const day = addDays(MON, 3);
    const fs = expectOk(await i3.get(`/dispatch/free-slots?specialistId=${demo.specialists.s3.id}&date=${day}&minutes=60&district=${encodeURIComponent('Сарыарка')}`));
    expect(fs.startTimes).not.toContain('13:15');
    expect(fs.startTimes).toContain('13:45');
    expect(fs.startTimes).not.toContain('11:00'); // would end 12:00, needs 40 min before Есиль visit
    expect(fs.startTimes).toContain('10:15');
  });
});

describe('Перенос, отмена, замена', () => {
  let sess: any[]; let patientId: string;
  it('перенос: конфликт отклоняется, свободное время принимается, история пишется', async () => {
    const { co, p } = await paidCourse('Перенос', 'Есиль');
    patientId = p.id;
    const a = await assignment(co.id, '16:00', ['stroke_rehab', 'gait_training']);
    await take(a, i3, '16:00');
    sess = (await i3.get('/pro/sessions')).body.filter((s: any) => s.patient_id === p.id);
    const target = sess[1];
    const otherDay = sess[0].scheduled_start.slice(0, 10);
    const r = await mgr.post(`/dispatch/sessions/${target.id}/reschedule`, { date: otherDay, time: '16:00', reason: 'просьба семьи' });
    expect(r.status).toBe(409);
    expectOk(await mgr.post(`/dispatch/sessions/${target.id}/reschedule`, { date: target.scheduled_start.slice(0, 10), time: '18:30', reason: 'просьба семьи' }));
    const h = expectOk(await mgr.get(`/dispatch/sessions/${target.id}/history`));
    expect(h[0].change).toBe('reschedule');
    expect((await i1.post(`/dispatch/sessions/${target.id}/reschedule`, { date: otherDay, time: '19:00', reason: 'xxx' })).status).toBe(404); // not her session
  });

  it('отмена с компенсирующим занятием сохраняет число занятий курса', async () => {
    const r = expectOk(await mgr.post(`/dispatch/sessions/${sess[2].id}/cancel`, { reason: 'пациент болен', makeUp: true }));
    expect(r.makeUp).toBeTruthy();
    const now = (await i3.get('/pro/sessions')).body.filter((s: any) => s.patient_id === patientId);
    expect(now.filter((s: any) => s.status === 'scheduled')).toHaveLength(10);
  });

  it('начало визита, записанное без связи (T-32): время в пределах суток и не раньше 3 ч до плана', async () => {
    const s = sess[3];
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    expect((await i3.post(`/dispatch/sessions/${s.id}/start`, { at: at(3600e3) })).status).toBe(400);        // future
    expect((await i3.post(`/dispatch/sessions/${s.id}/start`, { at: at(-30 * 3600e3) })).status).toBe(400);  // older than 24 h
    expect((await i3.post(`/dispatch/sessions/${s.id}/start`, { at: at(-600e3) })).status).toBe(404);       // visit is 2 weeks ahead
    await getPool().query(`update therapy_sessions set scheduled_start=now() - interval '20 minutes', scheduled_end=now() + interval '40 minutes' where id=$1`, [s.id]);
    const startedAt = at(-15 * 60e3);
    const r = expectOk(await i3.post(`/dispatch/sessions/${s.id}/start`, { at: startedAt }));
    expect(new Date(r.actualStart).toISOString()).toBe(startedAt);
    const again = expectOk(await i3.post(`/dispatch/sessions/${s.id}/start`, { at: at(0) })); // queued twice → first time kept
    expect(new Date(again.actualStart).toISOString()).toBe(startedAt);
  });

  it('разовая замена: неподходящий специалист отклонён, подходящий получает доступ к карте', async () => {
    const r = await mgr.post(`/dispatch/sessions/${sess[3].id}/reassign`, { specialistId: demo.specialists.s2.id, reason: 'отпуск' });
    expect(r.status).toBe(409); // s2 lacks verified gait_training
    expect(r.body.details.blockers.join()).toMatch(/gait_training/);
    expect((await i1.get(`/patients/${patientId}/clinical`)).status).toBe(404);
    const busy = await mgr.post(`/dispatch/sessions/${sess[4].id}/reassign`, { specialistId: demo.specialists.s1.id, reason: 'x-отпуск' });
    expect(busy.body.message).toMatch(/Время занятия недоступно/);
    expectOk(await i1.put(`/dispatch/specialists/${demo.specialists.s1.id}/working-hours`, { hours: [1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, start: '08:00', end: '20:00' })) }));
    expectOk(await mgr.post(`/dispatch/sessions/${sess[4].id}/reassign`, { specialistId: demo.specialists.s1.id, reason: 'отпуск основного специалиста' }));
    expectOk(await i1.get(`/patients/${patientId}/clinical`));
  });

  it('календарь: специалист видит только своё; координатор — фильтры и конфликты', async () => {
    const own = expectOk(await i3.get(`/dispatch/calendar?from=${MON}&to=${addDays(MON, 30)}`));
    expect(own.sessions.every((s: any) => s.specialist_id === demo.specialists.s3.id)).toBe(true);
    const all = expectOk(await mgr.get(`/dispatch/calendar?from=${MON}&to=${addDays(MON, 30)}&patientId=${patientId}`));
    expect(all.sessions.every((s: any) => s.patient_id === patientId)).toBe(true);
    expect(all.conflicts).toEqual([]);
    const geo = expectOk(await mgr.get(`/dispatch/geo?date=${addDays(MON, 3)}`));
    expect(geo.find((g: any) => g.district === 'Есиль').sessions).toBeGreaterThan(0);
  });

  it('загрузка: доступные часы vs занятые (+дорога)', async () => {
    const u = expectOk(await mgr.get(`/dispatch/utilization?from=${MON}&to=${addDays(MON, 6)}`));
    const s1 = u.find((x: any) => x.specialistId === demo.specialists.s1.id);
    expect(s1.availableMinutes).toBe(6 * 12 * 60);
    expect(s1.defaultHours).toBe(false);
  });
});

describe('Профиль специалиста и допуски', () => {
  it('запрос компетенции не даёт допуска до подтверждения медицинским руководителем', async () => {
    const id = demo.specialists.s2.id;
    expectOk(await i2.post(`/specialists/${id}/competencies/request`, { code: 'gait_training' }), 201);
    let p = expectOk(await i2.get(`/specialists/${id}/profile`));
    expect(p.competencies.find((c: any) => c.competency_code === 'gait_training').state).toBe('pending');
    expect((await i2.post(`/specialists/${id}/competencies/verify`, { code: 'gait_training' })).status).toBe(403);
    expect((await mgr.post(`/specialists/${id}/competencies/verify`, { code: 'gait_training' })).status).toBe(403);
    expectOk(await doc.post(`/specialists/${id}/competencies/verify`, { code: 'gait_training', validUntil: addDays(MON, 10) }));
    p = expectOk(await i2.get(`/specialists/${id}/profile`));
    expect(p.competencies.find((c: any) => c.competency_code === 'gait_training').state).toBe('expiring');
    expect(p.contact).toBeTruthy();
    expect((await i1.get(`/specialists/${id}/profile`)).status).toBe(404); // colleagues cannot read profiles
  });

  it('изменение уровня и допуска по риску — с причиной и историей', async () => {
    const id = demo.specialists.s2.id;
    expect((await doc.post(`/specialists/${id}/clearance`, { level: 'practitioner', maxRiskLevel: 2, reason: '' })).status).toBe(400);
    expectOk(await doc.post(`/specialists/${id}/clearance`, { level: 'practitioner', maxRiskLevel: 2, reason: 'Аттестация пройдена, супервизия 3 случаев' }));
    const p = expectOk(await doc.get(`/specialists/${id}/profile`));
    expect(p.tura_level).toBe('practitioner');
    expect(p.clearanceHistory[0].from_level).toBe('associate');
  });

  it('документы: проверка типа по содержимому, доступ к файлу только своим', async () => {
    const id = demo.specialists.s2.id;
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    expect((await i2.post(`/specialists/${id}/documents`, { kind: 'certificate', title: 'x', file: { base64: Buffer.from('not a pdf').toString('base64'), mime: 'application/pdf' } })).status).toBe(400);
    const d = expectOk(await i2.post(`/specialists/${id}/documents`, { kind: 'photo', title: 'Фото', file: { base64: png, mime: 'image/png' } }), 201);
    const f = await app.inject({ method: 'GET', url: `/api/v1/specialists/documents/${d.id}/file`, headers: { cookie: (await loginCookie('instructor2@tura.test')) } });
    expect(f.statusCode).toBe(200);
    expect(f.headers['content-type']).toBe('image/png');
    const g = await app.inject({ method: 'GET', url: `/api/v1/specialists/documents/${d.id}/file`, headers: { cookie: (await loginCookie('instructor1@tura.test')) } });
    expect(g.statusCode).toBe(404);
    expectOk(await doc.post(`/specialists/documents/${d.id}/verify`));
    const exp = expectOk(await doc.get('/specialists/expiring'));
    expect(exp.some((e: any) => e.what === 'competency')).toBe(true);
  });
});

async function loginCookie(email: string) {
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password: 'tura-demo-2026' }, headers: { 'x-tura-csrf': '1' } });
  return String([r.headers['set-cookie']].flat()[0]).split(';')[0];
}
