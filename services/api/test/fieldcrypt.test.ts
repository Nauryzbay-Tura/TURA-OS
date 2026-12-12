import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setup, login, expectOk, Client } from './helpers.js';
import { closePool, getPool } from '../src/db/index.js';
import { dec, decDeep, enc, isEncrypted, primaryKid, resetKeys } from '../src/core/fieldcrypt.js';
import { reencrypt } from '../src/db/reencrypt.js';

const raw = (sql: string, p: unknown[] = []) => getPool().query(sql, p).then((r) => r.rows);
const A = 'a'.repeat(64), B = 'b'.repeat(64);

describe('fieldcrypt unit', () => {
  afterEach(() => { delete process.env.TURA_DATA_KEY; delete process.env.TURA_DATA_KEY_PREVIOUS; resetKeys(); });

  it('round-trips, uses random IVs, passes through null/empty/plaintext', () => {
    const x = enc('Красные флаги: АД > 180');
    expect(isEncrypted(x)).toBe(true);
    expect(x).not.toContain('АД');
    expect(enc('Красные флаги: АД > 180')).not.toBe(x);
    expect(dec(x)).toBe('Красные флаги: АД > 180');
    expect(enc(null)).toBeNull(); expect(enc(undefined)).toBeUndefined(); expect(enc('')).toBe('');
    expect(enc(x)).toBe(x); // no double encryption
    expect(dec('обычный текст')).toBe('обычный текст');
  });

  it('detects tampering', () => {
    const x = enc('секрет');
    const parts = x.split(':'); const ct = Buffer.from(parts[5], 'base64'); ct[0] ^= 1; parts[5] = ct.toString('base64');
    expect(() => dec(parts.join(':'))).toThrow();
  });

  it('decrypts nested values (rows, jsonb) and leaves other types alone', () => {
    const d = new Date(0);
    const row = decDeep({ a: enc('x'), n: 5, d, j: { s: enc('y'), arr: [enc('z'), null] } });
    expect(row).toEqual({ a: 'x', n: 5, d, j: { s: 'y', arr: ['z', null] } });
  });

  it('key rotation: old ciphertext readable with TURA_DATA_KEY_PREVIOUS, new writes use the new key', () => {
    process.env.TURA_DATA_KEY = A; resetKeys();
    const old = enc('до ротации'); const kidA = primaryKid();
    process.env.TURA_DATA_KEY = B; resetKeys();
    expect(() => dec(old)).toThrow(/unknown key/);
    process.env.TURA_DATA_KEY_PREVIOUS = A; resetKeys();
    expect(dec(old)).toBe('до ротации');
    expect(enc('после').includes(`:${kidA}:`)).toBe(false);
  });

  it('rejects malformed keys', () => {
    process.env.TURA_DATA_KEY = 'short'; resetKeys();
    expect(() => enc('x')).toThrow(/64 hex/);
  });
});

describe('fieldcrypt integration', () => {
  let app: FastifyInstance; let demo: any; let mgr: Client, doc: Client; let pid: string;
  beforeAll(async () => {
    ({ app, demo } = await setup());
    [mgr, doc] = await Promise.all(['manager', 'doctor'].map((n) => login(app, `${n}@tura.test`)));
    const lead = expectOk(await mgr.post('/crm/leads', { contactName: 'Шифр Тест', district: 'Есиль', preliminaryInfo: 'Инсульт 2 мес назад, гемипарез справа' }), 201);
    const p = expectOk(await mgr.post(`/crm/leads/${lead.id}/patient`, { fullName: 'Шифр Тест', district: 'Есиль' }), 201);
    pid = p.id;
    for (const kind of ['personal_data', 'medical_treatment']) expectOk(await mgr.post(`/patients/${pid}/consents`, { kind, grantedByName: 'x' }), 201);
  });
  afterAll(async () => { await app.close(); await closePool(); });

  it('stores clinical free text encrypted and returns plaintext through the API', async () => {
    expectOk(await doc.put(`/patients/${pid}/clinical-profile`, { riskLevel: 2, redFlags: 'АД > 180/110 — стоп', history: 'ИБС', responsiblePhysicianId: demo.users.doctor.id }));
    const [r] = await raw(`select red_flags, history, primary_diagnosis from clinical_profiles where patient_id=$1`, [pid]);
    expect(isEncrypted(r.red_flags)).toBe(true); expect(isEncrypted(r.history)).toBe(true);
    const api = expectOk(await doc.get(`/patients/${pid}/clinical`));
    expect(api.profile.red_flags).toBe('АД > 180/110 — стоп');
    const [l] = await raw(`select preliminary_info from leads where patient_id=$1`, [pid]);
    expect(isEncrypted(l.preliminary_info)).toBe(true);
  });

  it('documents: body encrypted at rest, approved document readable and exportable', async () => {
    const d = expectOk(await doc.post(`/patients/${pid}/documents/generate`, { kind: 'rehab_plan' }), 201);
    expect(d.body_md).not.toMatch(/^enc:/);
    expectOk(await doc.post(`/documents/${d.id}/approve`, { visibleToFamily: false }));
    const [r] = await raw(`select body_md from documents where id=$1`, [d.id]);
    expect(isEncrypted(r.body_md)).toBe(true);
    const pdf = await app.inject({ method: 'GET', url: `/api/v1/documents/${d.id}/export?format=pdf`, headers: { cookie: (await loginCookie(app)), 'x-tura-csrf': '1' } });
    expect(pdf.statusCode).toBe(200); expect(pdf.body.slice(0, 4)).toBe('%PDF');
  });

  it('backfill encrypts legacy plaintext, including locked rows, without opening them to normal edits', async () => {
    const [d] = await raw(`insert into documents(patient_id, kind, title, body_md, status, approved_at, author_id) values ($1,'rehab_plan','Старый документ','Старый открытый текст','approved',now(),$2) returning id`, [pid, demo.users.doctor.id]);
    await raw(`update clinical_profiles set contraindications='Открытый текст' where patient_id=$1`, [pid]);
    const counts = await reencrypt(() => {});
    expect(counts.documents).toBeGreaterThanOrEqual(1);
    const [r] = await raw(`select body_md from documents where id=$1`, [d.id]);
    expect(isEncrypted(r.body_md)).toBe(true); expect(dec(r.body_md)).toBe('Старый открытый текст');
    const [cp] = await raw(`select contraindications from clinical_profiles where patient_id=$1`, [pid]);
    expect(dec(cp.contraindications)).toBe('Открытый текст');
    await expect(raw(`update documents set body_md='подмена' where id=$1`, [d.id])).rejects.toThrow(/immutable/);
    const c = await getPool().connect();
    try { // even with the job's flag, plaintext (non-ciphertext) replacement is refused
      await c.query('begin'); await c.query(`set local tura.reencrypt='on'`);
      await expect(c.query(`update documents set body_md='подмена' where id=$1`, [d.id])).rejects.toThrow(/immutable/);
    } finally { await c.query('rollback'); c.release(); }
    const again = await reencrypt(() => {});
    expect(Object.values(again).reduce((a, b) => a + b, 0)).toBe(0); // idempotent
    const [a] = await raw(`select details from audit_log where action='security.reencrypt' order by id desc limit 1`);
    expect(a.details.rows.documents).toBeGreaterThanOrEqual(1);
  });

  async function loginCookie(app: FastifyInstance) {
    const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'doctor@tura.test', password: 'tura-demo-2026' }, headers: { 'x-tura-csrf': '1' } });
    const ck = r.headers['set-cookie'] as string | string[];
    return (Array.isArray(ck) ? ck[0] : ck).split(';')[0];
  }
});
