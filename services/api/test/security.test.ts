import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { setup, login, expectOk } from './helpers.js';
import { closePool, getPool, q, one } from '../src/db/index.js';
import { totp, verifyTotp, base32Decode, base32Encode, encrypt, decrypt, checkPassword } from '../src/core/crypto.js';
import { DEMO_PASSWORD } from '../src/db/seed.js';

let app: FastifyInstance; let demo: any;
const rawLogin = (email: string, password: string, cookie?: string) => app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password }, headers: { 'x-tura-csrf': '1', ...(cookie ? { cookie } : {}) } });
const cookieOf = (r: any) => String([r.headers['set-cookie']].flat()[0]).split(';')[0];
const call = (method: any, url: string, cookie: string, payload?: unknown) => app.inject({ method, url: '/api/v1' + url, payload: payload as any, headers: { cookie, 'x-tura-csrf': '1' } });

beforeAll(async () => { ({ app, demo } = await setup()); });
afterAll(async () => { await app.close(); await closePool(); });

describe('Криптография', () => {
  it('RFC 6238 тестовый вектор (SHA-1, 59 c → 94287082 → 287082)', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totp(secret, 59_000)).toBe('287082');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(verifyTotp(secret, '287082', 59_000)).toBe(true);
    expect(verifyTotp(secret, '000000', 59_000)).toBe(false);
  });
  it('AES-GCM: шифрование и обнаружение подмены', () => {
    const c = encrypt('секрет');
    expect(decrypt(c)).toBe('секрет');
    const parts = c.split('.'); parts[3] = Buffer.from('x').toString('base64');
    expect(() => decrypt(parts.join('.'))).toThrow();
  });
  it('политика паролей', () => {
    expect(checkPassword('short1!')).toMatch(/12/);
    expect(checkPassword('qwertyqwerty1')).toMatch(/простой/);
    expect(checkPassword('ivanov-2026-xyz', 'ivanov@x.kz')).toMatch(/имя/);
    expect(checkPassword('Надёжный-пароль-2026')).toBeNull();
  });
});

describe('Вход', () => {
  it('блокировка после 5 неудач; ответ не раскрывает существование учётки', async () => {
    for (let i = 0; i < 5; i++) expect((await rawLogin('supervisor@tura.test', 'wrong-password-x')).statusCode).toBe(401);
    const locked = await rawLogin('supervisor@tura.test', DEMO_PASSWORD);
    const unknown = await rawLogin('nobody@tura.test', DEMO_PASSWORD);
    expect(locked.statusCode).toBe(401); expect(unknown.statusCode).toBe(401);
    expect(JSON.parse(locked.body).message).toBe(JSON.parse(unknown.body).message);
    await q(getPool(), `update users set locked_until = now() - interval '1 second' where email='supervisor@tura.test'`);
    expect((await rawLogin('supervisor@tura.test', DEMO_PASSWORD)).statusCode).toBe(200);
  });

  it('MFA: обязательна для привилегированных по политике; настройка, вход с кодом, код восстановления одноразовый', async () => {
    await q(getPool(), `update settings set value='true' where organization_id=$1 and key='security.mfa_required_for_privileged'`, [demo.org.id]);
    let ck = cookieOf(await rawLogin('finance@tura.test', DEMO_PASSWORD));
    const blocked = await call('GET', '/finance/payments', ck);
    expect(blocked.statusCode).toBe(403);
    expect(JSON.parse(blocked.body).error).toBe('mfa_setup_required');
    expect(JSON.parse((await call('GET', '/auth/me', ck)).body).mfaSetupRequired).toBe(true);
    const setupR = JSON.parse((await call('POST', '/auth/mfa/setup', ck, {})).body);
    expect(setupR.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    expect((await call('POST', '/auth/mfa/enable', ck, { code: '000000' })).statusCode).toBe(400);
    const en = JSON.parse((await call('POST', '/auth/mfa/enable', ck, { code: totp(setupR.secret) })).body);
    expect(en.recoveryCodes).toHaveLength(8);
    const stored = await one(getPool(), `select totp_secret from users where email='finance@tura.test'`);
    expect(stored.totp_secret).not.toContain(setupR.secret); // encrypted at rest
    expect((await call('GET', '/finance/payments', ck)).statusCode).toBe(200);
    // new login → pending session cannot use the API
    const l = await rawLogin('finance@tura.test', DEMO_PASSWORD);
    expect(JSON.parse(l.body).mfaRequired).toBe(true);
    const pend = cookieOf(l);
    expect((await call('GET', '/finance/payments', pend)).statusCode).toBe(401);
    expect((await call('POST', '/auth/mfa/verify', pend, { code: '123456' })).statusCode).toBe(401);
    const v = await call('POST', '/auth/mfa/verify', pend, { code: en.recoveryCodes[0] });
    expect(v.statusCode).toBe(200);
    ck = cookieOf(v);
    expect((await call('GET', '/finance/payments', ck)).statusCode).toBe(200);
    expect((await call('GET', '/finance/payments', pend)).statusCode).toBe(401); // pending token revoked (no fixation)
    const l2 = cookieOf(await rawLogin('finance@tura.test', DEMO_PASSWORD));
    expect((await call('POST', '/auth/mfa/verify', l2, { code: en.recoveryCodes[0] })).statusCode).toBe(401); // used once
    expect((await call('POST', '/auth/mfa/disable', ck, { password: DEMO_PASSWORD, code: totp(setupR.secret) })).statusCode).toBe(409); // policy
    await q(getPool(), `update settings set value='false' where organization_id=$1 and key='security.mfa_required_for_privileged'`, [demo.org.id]);
  });

  it('сессии: список, отзыв других, смена пароля завершает остальные сессии', async () => {
    const a = cookieOf(await rawLogin('manager@tura.test', DEMO_PASSWORD));
    const b = cookieOf(await rawLogin('manager@tura.test', DEMO_PASSWORD));
    const list = JSON.parse((await call('GET', '/auth/sessions', a)).body);
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list.filter((s: any) => s.current)).toHaveLength(1);
    expectOk({ status: (await call('POST', '/auth/sessions/revoke-others', a, {})).statusCode, body: null });
    expect((await call('GET', '/crm/leads', b)).statusCode).toBe(401);
    const c2 = cookieOf(await rawLogin('manager@tura.test', DEMO_PASSWORD));
    expect((await call('POST', '/auth/password', a, { currentPassword: DEMO_PASSWORD, newPassword: '123' })).statusCode).toBe(400);
    expect((await call('POST', '/auth/password', a, { currentPassword: DEMO_PASSWORD, newPassword: 'Новый-пароль-2026' })).statusCode).toBe(200);
    expect((await call('GET', '/crm/leads', c2)).statusCode).toBe(401);
    expect((await call('GET', '/crm/leads', a)).statusCode).toBe(200);
  });

  it('простой сессии > 2 ч завершает её', async () => {
    const a = cookieOf(await rawLogin('doctor@tura.test', DEMO_PASSWORD));
    await q(getPool(), `update sessions_auth set last_seen_at = now() - interval '3 hours' where user_id=(select id from users where email='doctor@tura.test')`);
    expect((await call('GET', '/auth/me', a)).statusCode).toBe(401);
  });

  it('восстановление доступа: одноразовый токен от администратора, все сессии отзываются', async () => {
    const tech = cookieOf(await rawLogin('tech@tura.test', DEMO_PASSWORD));
    const victim = cookieOf(await rawLogin('instructor2@tura.test', DEMO_PASSWORD));
    const r = JSON.parse((await call('POST', `/admin/users/${demo.users.i2.id}/reset-token`, tech, {})).body);
    expect(r.token).toBeTruthy();
    expect((await call('GET', '/auth/me', victim)).statusCode).toBe(401);
    const reset = (pw: string) => app.inject({ method: 'POST', url: '/api/v1/auth/reset', payload: { token: r.token, newPassword: pw }, headers: { 'x-tura-csrf': '1' } });
    expect((await reset('weak')).statusCode).toBe(400);
    expect((await reset('Восстановлен-2026')).statusCode).toBe(200);
    expect((await reset('Восстановлен-2027')).statusCode).toBe(400); // single use
    expect((await rawLogin('instructor2@tura.test', 'Восстановлен-2026')).statusCode).toBe(200);
    // only the owner can reset someone's MFA
    expect((await call('POST', `/admin/users/${demo.users.i2.id}/reset-token`, tech, { resetMfa: true })).statusCode).toBe(409);
  });
});
