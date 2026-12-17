import { test, expect } from '@playwright/test';
import { a11y, login, watch } from './helpers';

test('instructor (TURA Pro): bottom navigation, offers, profile, report screen', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'instructor1@tura.test');
  await expect(page.locator('.bottom-nav')).toBeVisible();
  for (const label of ['Пациенты', 'Назначения', 'Финансы', 'Профиль', 'Сегодня']) {
    await page.locator('.bottom-nav').getByText(label).click();
    await expect(page.locator('.m-body .alert.err')).toHaveCount(0);
  }
  await page.locator('.bottom-nav').getByText('Профиль').click();
  await expect(page.getByText('Компетенции и допуски')).toBeVisible();
  // no horizontal scrolling on a phone
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await a11y(page, 'pro-profile');
  expect(problems).toEqual([]);
});

test('family (TURA Family): progress without composite %, payments, PDF', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'family@tura.test');
  await expect(page.getByText(/Оплачено|Төленді/).first()).toBeVisible();
  await page.locator('.bottom-nav a, .bottom-nav button').nth(2).click();
  await expect(page.getByText(/процент восстановления/i)).toBeVisible(); // the explanatory note that no composite % is computed
  await expect(page.locator('.m-body').getByText(/\d+\s?%\s*восстановлен/i)).toHaveCount(0);
  await page.locator('.bottom-nav a, .bottom-nav button').nth(3).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF' }).first().click()]);
  expect(require('node:fs').readFileSync(await dl.path()).subarray(0, 4).toString()).toBe('%PDF');
  await a11y(page, 'family-docs');
  expect(problems).toEqual([]);
});

test('referring doctor (partner portal): referral link and consent-gated consultation request', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'neurologist@partner.test');
  await expect(page.getByText('MD-DEMO01', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Консультация' }).click();
  const send = page.getByRole('button', { name: 'Отправить' });
  await page.getByLabel(/Имя пациента/).fill('Е2Е Пациент');
  await page.getByLabel('Телефон').fill('+77015550099');
  await page.getByLabel('Вопрос').fill('Нужна оценка реабилитационного потенциала (синтетика)');
  await expect(send).toBeDisabled(); // consent not confirmed yet
  await page.getByLabel(/Пациент согласен/).check();
  await send.click();
  await expect(page.getByText('Запрос передан координатору')).toBeVisible();
  expect(problems).toEqual([]);
});

test('TURA Pro offline: encrypted copy, queued report, automatic send, wipe on logout', async ({ page, context }) => {
  const problems = watch(page);
  await login(page, 'instructor1@tura.test');
  const home = await (await page.request.get('/api/v1/pro/home')).json();
  const target = home.week.flatMap((w: any) => w.items)[0] ?? home.today.find((x: any) => x.status === 'scheduled');
  expect(target, 'demo data has an upcoming visit').toBeTruthy();
  await page.goto('/#/pro/today');
  await expect(page.getByText('Неделя')).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null || location.reload(), null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(2500); // prefetch of this week's visits
  await page.reload(); await page.waitForTimeout(500); // page now controlled by the service worker

  await context.setOffline(true);
  await page.reload(); // app shell from the service worker, data from the encrypted copy
  await page.goto(`/#/pro/session/${target.id}`);
  await expect(page.getByText('Нет связи.')).toBeVisible();
  await page.locator('.cat').first().click();
  await page.getByRole('button', { name: 'Черновик' }).click();
  await expect(page.getByText('Нет связи: черновик сохранён на телефоне')).toBeVisible();
  await expect(page.getByText('Ждут отправки: 1')).toBeVisible();

  // nothing readable at rest: no API responses in Cache Storage, nothing in localStorage, IndexedDB holds only ciphertext
  const atRest = await page.evaluate(async () => {
    const cached: string[] = [];
    for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) cached.push(new URL(r.url).pathname);
    const db: IDBDatabase = await new Promise((res, rej) => { const r = indexedDB.open('tura-offline'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const rows: any[] = await new Promise((res) => { const r = db.transaction('cache').objectStore('cache').getAll(); r.onsuccess = () => res(r.result); });
    db.close();
    return { api: cached.filter((p) => p.startsWith('/api/')), ls: localStorage.length, plaintext: rows.filter((r) => !(r.ct instanceof ArrayBuffer) || typeof r.value !== 'undefined').length, n: rows.length };
  });
  expect(atRest.api).toEqual([]); expect(atRest.ls).toBe(0); expect(atRest.plaintext).toBe(0); expect(atRest.n).toBeGreaterThan(2);

  await context.setOffline(false);
  await expect(page.getByText(/Отправлено с телефона: 1/)).toBeVisible({ timeout: 20_000 });
  const s = await (await page.request.get(`/api/v1/pro/sessions/${target.id}`)).json();
  expect(s.report_status).toBe('draft');
  expect(s.structured.items.length).toBe(1);

  await page.goto('/#/pro/profile');
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page.locator('input[autocomplete=username]')).toBeVisible();
  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(dbs).not.toContain('tura-offline');
  expect(problems.filter((p) => !p.includes('Failed to fetch'))).toEqual([]);
});
