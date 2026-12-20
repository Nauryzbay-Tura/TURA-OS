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

test('instructor (TURA Pro): own patient map opens from Today (T-42)', async ({ page }) => {
  const problems = watch(page);
  await login(page, 'instructor1@tura.test');
  await page.locator('.bottom-nav').getByText('Сегодня').click();
  await page.getByRole('button', { name: 'Карта' }).click();
  await expect(page.locator('.pmap.leaflet-container')).toBeVisible();
  await expect(page.getByText('Вы видите только своих пациентов')).toBeVisible();
  await expect(page.locator('.m-body .alert.err')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await a11y(page, 'pro-map');
  expect(problems).toEqual([]);
});
