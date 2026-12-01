import { Db, one } from '../db/index.js';
import { conflict } from '../core/errors.js';

/** Closed financial periods are frozen: no new payments, expenses or accruals dated inside them. */
export async function assertPeriodOpen(db: Db, orgId: string, date: string | Date) {
  const d = typeof date === 'string' ? date.slice(0, 10) : date.toISOString().slice(0, 10);
  const r = await one(db, `select status from financial_periods where organization_id=$1 and period=date_trunc('month', $2::date)::date`, [orgId, d]);
  if (r?.status === 'closed') throw conflict(`Финансовый период ${d.slice(0, 7)} закрыт`);
}
