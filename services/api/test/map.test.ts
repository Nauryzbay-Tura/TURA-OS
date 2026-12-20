import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setup, login, expectOk, Client } from './helpers.js';
import { closePool, getPool, q } from '../src/db/index.js';
import { jitter } from '../src/modules/dispatch/map.js';

let app: FastifyInstance; let demo: any;
let mgr: Client, doc: Client, fin: Client, own: Client, i1: Client, i2: Client, i3: Client;
const MON = (() => { const d = new Date(Date.now() + 14 * 864e5); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); })();
const addDays = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const range = `from=${MON}&to=${addDays(MON, 20)}`;

async function paidCourse(name: string, district: string | null) {
  const lead = expectOk(await mgr.post('/crm/leads', { contactName: name, ...(district ? { district } : {}) }), 201);
  const p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: name, ...(district ? { district } : {}) }), 201);
  for (const kind of ['personal_data', 'medical_treatment']) expectOk(await mgr.post(`/patients/${p.id}/consents`, { kind, grantedByName: name }), 201);
  const co = expectOk(await mgr.post(`/patients/${p.id}/courses`, { serviceCode: 'course_instructor_10' }), 201);
  const pay = expectOk(await mgr.post(`/invoices/${co.invoice.id}/payments`, { amountMinor: co.invoice.amount_minor, method: 'cash' }), 201);
  expectOk(await fin.post(`/payments/${pay.id}/confirm`));
  return { p, co };
}
async function courseFor(name: string, district: string | null, who: Client, time: string) {
  const { p, co } = await paidCourse(name, district);
  const a = expectOk(await mgr.post(`/courses/${co.id}/assignments`, { rehabType: 'Тест', requiredCompetencies: ['stroke_rehab'], startDate: MON, sessionTime: time }), 201);
  expectOk(await doc.post(`/assignments/${a.id}/review`));
  expectOk(await mgr.post(`/assignments/${a.id}/publish`, { topN: 5 }));
  const off = (await who.get('/pro/offers')).body.find((o: any) => o.status === 'offered' && o.session_time.startsWith(time));
  expectOk(await who.post(`/pro/offers/${off.id}/accept`));
  expectOk(await doc.post(`/assignments/${a.id}/confirm`));
  return p;
}

let pA: any, pB: any, pC: any;
beforeAll(async () => {
  ({ app, demo } = await setup());
  [mgr, doc, fin, own, i1, i2, i3] = await Promise.all(['manager', 'doctor', 'finance', 'owner', 'instructor1', 'instructor2', 'instructor3'].map((n) => login(app, `${n}@tura.test`)));
  for (const [c, id] of [[i1, demo.specialists.s1.id], [i3, demo.specialists.s3.id]] as const)
    expectOk(await c.put(`/dispatch/specialists/${id}/working-hours`, { hours: [1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, start: '08:00', end: '20:00' })) }));
  pA = await courseFor('Карта А', 'Есиль', i1, '09:00');
  pB = await courseFor('Карта Б', 'Есиль', i3, '11:00');
  pC = await courseFor('Карта В', null, i3, '15:00');
});
afterAll(async () => { await app.close(); await closePool(); });

describe('Карта пациентов', () => {
  it('диспетчер видит всех пациентов периода; без своей точки — в центре района, без района — в списке «без точки»', async () => {
    const m = expectOk(await mgr.get(`/dispatch/map?${range}`));
    expect(m.own).toBe(false);
    const a = m.points.find((x: any) => x.patientId === pA.id);
    expect(a.precision).toBe('district');
    expect(Math.abs(a.lat - 51.105)).toBeLessThan(0.01);
    expect(m.points.find((x: any) => x.patientId === pB.id).specialists.map((s: any) => s.id)).toEqual([demo.specialists.s3.id]);
    expect(m.unplaced.map((x: any) => x.patientId)).toContain(pC.id);
    expect(m.tiles.url).toMatch(/^https:\/\//);
    const only = expectOk(await mgr.get(`/dispatch/map?${range}&specialistId=${demo.specialists.s1.id}`));
    expect(only.points.map((x: any) => x.patientId)).toEqual([pA.id]);
  });

  it('инструктор видит только пациентов своих визитов', async () => {
    const m1 = expectOk(await i1.get(`/dispatch/map?${range}`));
    expect(m1.own).toBe(true);
    expect([...m1.points, ...m1.unplaced].map((x: any) => x.patientId)).toEqual([pA.id]);
    // фильтр по чужому специалисту не расширяет обзор
    const spoof = expectOk(await i1.get(`/dispatch/map?${range}&specialistId=${demo.specialists.s3.id}`));
    expect([...spoof.points, ...spoof.unplaced].map((x: any) => x.patientId)).toEqual([pA.id]);
    const m2 = expectOk(await i2.get(`/dispatch/map?${range}`));
    expect(m2.points).toEqual([]);
    expect((await fin.get(`/dispatch/map?${range}`)).status).toBe(404); // ни диспетчер, ни специалист
  });

  it('инструктор ставит точку своему пациенту по GPS; чужому — нельзя', async () => {
    expectOk(await i1.put(`/patients/${pA.id}/geo`, { lat: 51.1283, lon: 71.4305, source: 'gps' }));
    expect((await i1.put(`/patients/${pB.id}/geo`, { lat: 51.1, lon: 71.4 })).status).toBe(404);
    expect((await i2.put(`/patients/${pA.id}/geo`, { lat: 51.1, lon: 71.4 })).status).toBe(404);
    const m = expectOk(await mgr.get(`/dispatch/map?${range}`));
    const a = m.points.find((x: any) => x.patientId === pA.id);
    expect([a.precision, a.source, a.lat, a.lon]).toEqual(['exact', 'gps', 51.1283, 71.4305]);
  });

  it('координаты вне Казахстана и перепутанные широта/долгота отклоняются', async () => {
    expect((await mgr.put(`/patients/${pC.id}/geo`, { lat: 71.43, lon: 51.12 })).status).toBe(400);
    expect((await mgr.put(`/patients/${pC.id}/geo`, { lat: 55.75, lon: 37.61 })).status).toBe(400);
    expectOk(await mgr.put(`/patients/${pC.id}/geo`, { lat: 51.09, lon: 71.41 }));
    const m = expectOk(await mgr.get(`/dispatch/map?${range}`));
    expect(m.unplaced.map((x: any) => x.patientId)).not.toContain(pC.id);
    expectOk(await mgr.put(`/patients/${pC.id}/geo`, { clear: true }));
    expect(expectOk(await mgr.get(`/dispatch/map?${range}`)).unplaced.map((x: any) => x.patientId)).toContain(pC.id);
  });

  it('в журнал аудита координаты не пишутся', async () => {
    const rows = await q(getPool(), `select action, details::text as d from audit_log where entity='patient' and entity_id=$1 and action like 'patient.geo.%'`, [pA.id]);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.d ?? '').not.toMatch(/51\.12|71\.43/);
  });

  it('центры районов меняет только координатор или администратор', async () => {
    expect((await i1.put('/dispatch/district-geo', { rows: [{ district: 'Есиль', lat: 51.1, lon: 71.4 }] })).status).toBe(403);
    expectOk(await doc.put('/dispatch/district-geo', { rows: [{ district: 'Есиль', lat: 51.11, lon: 71.43 }, { district: 'Нура', lat: 51.06, lon: 71.39 }] }));
    const c = expectOk(await own.get('/dispatch/district-geo'));
    expect(c.map((x: any) => x.district)).toEqual(['Есиль', 'Нура']);
  });

  it('период ограничен двумя месяцами', async () => {
    expect((await mgr.get(`/dispatch/map?from=${MON}&to=${addDays(MON, 90)}`)).status).toBe(400);
    expect((await mgr.get(`/dispatch/map?from=${MON}&to=${addDays(MON, -1)}`)).status).toBe(400);
  });

  it('сдвиг примерных точек стабилен и не больше ~400 м', () => {
    const [a, b] = jitter('00000000-0000-0000-0000-000000000001', 51.1, 71.4);
    expect(jitter('00000000-0000-0000-0000-000000000001', 51.1, 71.4)).toEqual([a, b]);
    const dy = (a - 51.1) * 111_000, dx = (b - 71.4) * 111_000 * Math.cos(51.1 * Math.PI / 180);
    expect(Math.hypot(dx, dy)).toBeLessThan(400);
  });
});
