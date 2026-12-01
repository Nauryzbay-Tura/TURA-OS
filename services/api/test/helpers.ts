import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { resetDatabase } from '../src/db/migrate.js';
import { getPool } from '../src/db/index.js';
import { seedDemo, DEMO_PASSWORD } from '../src/db/seed.js';

export async function setup() {
  await resetDatabase();
  const demo = await seedDemo(getPool());
  const app = await buildApp();
  return { app, demo };
}

export interface Client {
  get: (url: string) => Promise<{ status: number; body: any }>;
  post: (url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  put: (url: string, body?: unknown) => Promise<{ status: number; body: any }>;
  patch: (url: string, body?: unknown) => Promise<{ status: number; body: any }>;
}

export async function login(app: FastifyInstance, email: string, password = DEMO_PASSWORD): Promise<Client> {
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password }, headers: { 'x-tura-csrf': '1' } });
  if (r.statusCode !== 200) throw new Error(`login ${email} failed: ${r.statusCode} ${r.body}`);
  const cookie = (r.headers['set-cookie'] as string | string[]);
  const sid = (Array.isArray(cookie) ? cookie[0] : cookie).split(';')[0];
  const call = (method: any) => async (url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method, url: '/api/v1' + url, payload: payload as any, headers: { cookie: sid, 'x-tura-csrf': '1', ...headers } });
    let body: any = res.body;
    try { body = JSON.parse(res.body); } catch { /* text */ }
    return { status: res.statusCode, body };
  };
  return { get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH') };
}

export function expectOk(r: { status: number; body: any }, status = 200) {
  if (r.status !== status) throw new Error(`expected ${status}, got ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
}
