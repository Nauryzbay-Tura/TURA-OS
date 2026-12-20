import { test, expect } from '@playwright/test';
import { a11y, login, watch } from './helpers';

test.describe.configure({ mode: 'serial' });

test('security headers and session cookie', async ({ page, request }) => {
  const r = await request.get('/');
  expect(r.headers()['content-security-policy']).toContain("script-src 'self'");
  expect(r.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  const res = await request.post('/api/v1/auth/login', { data: { email: 'owner@tura.test', password: 'tura-demo-2026' }, headers: { 'x-tura-csrf': '1' } });
  const ck = res.headers()['set-cookie'];
  expect(ck).toMatch(/HttpOnly/i); expect(ck).toMatch(/SameSite=Strict/i);
  const noCsrf = await request.post('/api/v1/crm/leads', { data: { contactName: 'x' } });
  expect([401, 403]).toContain(noCsrf.status());
});

test('owner: dashboard KPIs, drill-down, every main section opens', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'owner@tura.test');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.getByText('Выручка (оказано)').first().click();
  await expect(page.locator('.drawer')).toBeVisible();
  await page.keyboard.press('Escape');
  for (const [path, h] of [['/crm', 'CRM'], ['/patients', 'Пациенты'], ['/dispatch', 'Расписание'], ['/retention', 'Удержание'], ['/quality', 'Качество'],
    ['/finance/pnl', 'Финансы'], ['/finance/cash', 'Финансы'], ['/units', 'Партнёрские подразделения'], ['/partners', 'TURA Connect'], ['/settings', 'Настройки']] as const) {
    await page.goto(`/#${path}`);
    await expect(page.getByRole('heading', { level: 1, name: new RegExp(h) })).toBeVisible();
    await expect(page.locator('.alert.err')).toHaveCount(0);
  }
  await a11y(page, 'settings');
  expect(problems).toEqual([]);
});

test('manager: create a lead in CRM; duplicate phone is detected', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'manager@tura.test');
  await page.goto('/#/crm');
  const name = `E2E Заявка ${Date.now()}`;
  await page.getByRole('button', { name: /Новая заявка|Заявка/ }).first().click();
  await page.getByLabel('Контактное лицо').fill(name);
  await page.locator('.drawer').getByLabel('Телефон', { exact: true }).fill('+7 701 555 00 11');
  await page.getByRole('button', { name: 'Создать' }).click();
  await expect(page.getByText(name).first()).toBeVisible();
  await page.goto('/#/crm');
  await page.getByRole('button', { name: /Новая заявка|Заявка/ }).first().click();
  await page.getByLabel('Контактное лицо').fill('Дубль');
  await page.locator('.drawer').getByLabel('Телефон', { exact: true }).fill('87015550011');
  await page.getByRole('button', { name: 'Создать' }).click();
  await expect(page.getByText('Найдена заявка с тем же телефоном')).toBeVisible();
  expect(problems).toEqual([]);
});

test('doctor: patient card → approved document downloads as PDF and DOCX', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'doctor@tura.test');
  await page.goto('/#/patients');
  await page.locator('tr.click', { hasText: 'Ерлан' }).first().click();
  await page.getByRole('button', { name: 'Клиника' }).click();
  const docs = page.locator('.card', { has: page.getByRole('heading', { name: 'Документы' }) });
  await docs.locator('tr.click').first().click();
  for (const [btn, magic] of [['PDF', '%PDF'], ['DOCX', 'PK']] as const) {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.drawer').getByRole('button', { name: btn }).click()]);
    const buf = require('node:fs').readFileSync(await dl.path());
    expect(buf.subarray(0, magic.length).toString('latin1')).toBe(magic);
  }
  expect(problems).toEqual([]);
});

test('finance: P&L and cash forecast render with numbers', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'finance@tura.test');
  await page.goto('/#/finance/pnl');
  await expect(page.getByText('Выручка по оказанным услугам')).toBeVisible();
  await page.goto('/#/finance/cash');
  await expect(page.getByText('Прогноз денежного потока, 8 недель')).toBeVisible();
  await expect(page.locator('table tbody tr')).toHaveCount(8);
  expect(problems).toEqual([]);
});

test('owner: patient map in Dispatch (T-42) renders without CSP or JS errors', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'owner@tura.test');
  await page.goto('/#/dispatch');
  await page.getByRole('tab', { name: 'Карта' }).click();
  await expect(page.locator('.pmap.leaflet-container')).toBeVisible();
  await page.getByRole('button', { name: 'Месяц' }).click();
  await expect(page.getByText(/Точных точек: \d+ из \d+/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Центры районов' })).toBeVisible();
  await expect(page.locator('.alert.err')).toHaveCount(0);
  await a11y(page, 'dispatch-map');
  expect(problems).toEqual([]);
});
