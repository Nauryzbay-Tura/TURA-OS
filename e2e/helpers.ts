import { expect, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

export const PW = 'tura-demo-2026';
const changed: Record<string, string> = {};
const NEW_PW = 'E2e-Semya-Pass-2027';

/** Collects page JS errors and failed API calls (except the pre-login session probe). */
export function watch(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`JS: ${e.message}`));
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.url()}`); });
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused to/.test(m.text())) problems.push(`CSP: ${m.text()}`); });
  return problems;
}

export async function login(page: Page, email: string) {
  await page.goto('/');
  await page.locator('input[autocomplete=username]').fill(email);
  await page.locator('input[type=password]').fill(changed[email] ?? PW);
  await page.locator('button.primary').click();
  const gate = page.getByText('Смените временный пароль');
  await expect(gate.or(page.locator('.m-shell, .sidebar, .app-shell, main')).first()).toBeVisible({ timeout: 10_000 });
  if (await gate.isVisible()) { // staff-created family account
    const pw = page.locator('input[type=password]');
    await pw.nth(0).fill(PW); await pw.nth(1).fill(NEW_PW); await pw.nth(2).fill(NEW_PW);
    await page.locator('button.primary').click();
    changed[email] = NEW_PW;
  }
  await expect(page.locator('input[autocomplete=username]')).toHaveCount(0, { timeout: 10_000 });
}

/** Fails on critical accessibility violations (axe-core). */
export async function a11y(page: Page, where: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const critical = r.violations.filter((v) => v.impact === 'critical');
  expect(critical.map((v) => `${where}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}
