import { Db, one } from '../db/index.js';
import { mulDiv } from '../core/money.js';

/**
 * Resolve the remuneration plan valid on `date` for a specialist and service.
 * Priority: specialist+service > specialist > service > organisation default. Falls back to the assignment rate.
 */
export async function resolvePlan(db: Db, orgId: string, specialistId: string, serviceId: string, date: string) {
  return one(db, `select * from compensation_plans
                   where organization_id=$1 and (specialist_id=$2 or specialist_id is null) and (service_id=$3 or service_id is null)
                     and valid_from <= $4::date and (valid_to is null or valid_to >= $4::date)
                   order by (specialist_id is not null) desc, (service_id is not null) desc, valid_from desc limit 1`, [orgId, specialistId, serviceId, date]);
}

/** Per-session accrual amount for a completed session. Returns null for per_course plans (accrued on course completion). */
export function sessionAccrual(plan: any | null, fallbackPerSession: number, sessionEarned: number, minutes: number): { amount: number; planId: string | null } | null {
  if (!plan) return { amount: fallbackPerSession, planId: null };
  switch (plan.model) {
    case 'per_session': return { amount: plan.amount_minor, planId: plan.id };
    case 'percent_of_session': return { amount: mulDiv(sessionEarned, plan.percent_bp, 10000), planId: plan.id };
    case 'hourly': return { amount: mulDiv(plan.amount_minor, minutes, 60), planId: plan.id };
    case 'per_course': return null;
  }
  return { amount: fallbackPerSession, planId: null };
}
