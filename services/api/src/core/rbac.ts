import { Db, q, one } from '../db/index.js';
import { hidden, forbidden } from './errors.js';

export const PERMISSIONS = [
  'lead.read', 'lead.write', 'patient.read', 'patient.write',
  'clinical.read', 'clinical.write', 'clinical.sign', 'document.approve',
  'course.read', 'course.write', 'assignment.manage', 'assignment.confirm',
  'marketplace.participate', 'session.report', 'session.confirm',
  'incident.report', 'incident.review',
  'finance.read', 'finance.write', 'finance.confirm', 'payout.manage',
  'partner.read', 'partner.write', 'partner.portal',
  'dashboard.read', 'analytics.marketing', 'settings.manage', 'users.manage', 'audit.read',
  'family.portal', 'specialist.verify', 'quality.read', 'retention.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL_MGMT: Permission[] = PERMISSIONS.filter(
  (p) => !['marketplace.participate', 'session.report', 'family.portal', 'partner.portal'].includes(p),
);
const PRO: Permission[] = ['marketplace.participate', 'session.report', 'incident.report'];

/** Role → permission matrix. Stored into role_permissions by the seed; this is the source of truth. */
export const ROLE_MATRIX: Record<string, { name: string; privileged?: boolean; perms: Permission[] }> = {
  owner: { name: 'Владелец', privileged: true, perms: ALL_MGMT },
  super_admin: { name: 'Супер-администратор', privileged: true, perms: ALL_MGMT },
  medical_director: { name: 'Медицинский директор', privileged: true, perms: ['specialist.verify', 'quality.read', 'retention.manage', 'lead.read', 'patient.read', 'patient.write', 'clinical.read', 'clinical.write', 'clinical.sign', 'document.approve', 'course.read', 'course.write', 'assignment.manage', 'assignment.confirm', 'session.confirm', 'incident.report', 'incident.review', 'dashboard.read'] },
  clinical_supervisor: { name: 'Клинический руководитель', privileged: true, perms: ['quality.read', 'retention.manage', 'patient.read', 'clinical.read', 'clinical.write', 'course.read', 'assignment.manage', 'session.confirm', 'incident.report', 'incident.review', 'dashboard.read'] },
  regional_manager: { name: 'Региональный менеджер', perms: ['retention.manage', 'lead.read', 'lead.write', 'patient.read', 'patient.write', 'course.read', 'course.write', 'assignment.manage', 'assignment.confirm', 'finance.read', 'dashboard.read', 'partner.read'] },
  partnership_manager: { name: 'Менеджер партнёрств', perms: ['partner.read', 'partner.write', 'lead.read', 'analytics.marketing'] },
  sales_manager: { name: 'Менеджер продаж', perms: ['retention.manage', 'lead.read', 'lead.write', 'patient.read', 'patient.write', 'course.read', 'course.write', 'assignment.manage', 'finance.write', 'partner.read'] },
  finance_manager: { name: 'Финансовый менеджер', privileged: true, perms: ['patient.read', 'course.read', 'finance.read', 'finance.write', 'finance.confirm', 'payout.manage', 'dashboard.read'] },
  marketing_manager: { name: 'Маркетолог', perms: ['analytics.marketing'] },
  instructor: { name: 'Инструктор', perms: PRO },
  physical_therapist: { name: 'Физический терапевт', perms: PRO },
  physician: { name: 'Врач', perms: ['lead.read', 'patient.read', 'patient.write', 'clinical.read', 'clinical.write', 'clinical.sign', 'document.approve', 'course.read', 'incident.report', 'incident.review', ...PRO] },
  speech_therapist: { name: 'Логопед', perms: PRO },
  clinical_partner: { name: 'Клинический партнёр', perms: ['partner.portal'] },
  institutional_partner: { name: 'Институциональный партнёр', perms: ['partner.portal'] },
  marketing_partner: { name: 'Маркетинговый партнёр', perms: ['partner.portal'] },
  patient: { name: 'Пациент', perms: ['family.portal'] },
  family_member: { name: 'Родственник', perms: ['family.portal'] },
  auditor: { name: 'Аудитор', perms: ['audit.read', 'finance.read', 'dashboard.read'] },
  // Technical admin manages users/settings but has NO medical access by default (§6).
  technical_administrator: { name: 'Технический администратор', privileged: true, perms: ['users.manage', 'settings.manage'] },
};

export interface Ctx {
  userId: string;
  orgId: string;
  name: string;
  roles: string[];
  perms: Set<Permission>;
  /** null = whole organisation; otherwise the branches the user's grants are scoped to */
  branchScope: string[] | null;
  specialistId: string | null;
  partnerId: string | null;
  ip?: string;
  /** privileged role + organisation policy requires MFA */
  mfaRequiredByPolicy?: boolean;
  /** ...and the user has not enrolled yet */
  mfaSetupRequired?: boolean;
}

export async function loadCtx(db: Db, userId: string): Promise<Ctx | null> {
  const u = await one(db, `select id, organization_id, full_name, mfa_enabled from users where id=$1 and is_active`, [userId]);
  if (!u) return null;
  const grants = await q<{ role_code: string; branch_id: string | null }>(db,
    `select role_code, branch_id from user_roles
      where user_id=$1 and revoked_at is null and (valid_until is null or valid_until > now())`, [userId]);
  const perms = new Set<Permission>();
  let orgWide = false;
  const branches = new Set<string>();
  for (const g of grants) {
    for (const p of ROLE_MATRIX[g.role_code]?.perms ?? []) perms.add(p);
    if (g.branch_id) branches.add(g.branch_id); else orgWide = true;
  }
  const sp = await one<{ id: string }>(db, `select id from specialists where user_id=$1 and is_active`, [userId]);
  const pa = await one<{ id: string }>(db, `select id from partners where user_id=$1`, [userId]);
  const privileged = grants.some((g) => ROLE_MATRIX[g.role_code]?.privileged);
  const policy = privileged ? await one(db, `select value from settings where organization_id=$1 and key='security.mfa_required_for_privileged'`, [u.organization_id]) : null;
  const mfaRequiredByPolicy = privileged && (policy ? policy.value === true : true);
  return {
    mfaRequiredByPolicy, mfaSetupRequired: mfaRequiredByPolicy && !u.mfa_enabled,
    userId, orgId: u.organization_id, name: u.full_name,
    roles: [...new Set(grants.map((g) => g.role_code))], perms,
    branchScope: orgWide ? null : [...branches],
    specialistId: sp?.id ?? null, partnerId: pa?.id ?? null,
  };
}

export function requirePerm(ctx: Ctx, ...anyOf: Permission[]) {
  if (!anyOf.some((p) => ctx.perms.has(p))) throw forbidden(`requires ${anyOf.join(' | ')}`);
}

export const has = (ctx: Ctx, p: Permission) => ctx.perms.has(p);

/** SQL fragment restricting a branch_id column to the caller's scope. Returns [sql, params]. */
export function branchFilter(ctx: Ctx, col: string, startIdx: number): [string, unknown[]] {
  if (ctx.branchScope === null) return ['true', []];
  return [`${col} = any($${startIdx}::uuid[])`, [ctx.branchScope]];
}

export type PatientAccess = 'identity' | 'clinical';

/**
 * Record-level guard for patient data.
 *  - staff with patient.read / clinical.read: patients in own org + branch scope
 *  - specialists: only patients of courses where they hold a CONFIRMED assignment
 *  - family: only linked patients with an active family_access consent (family endpoints only)
 * Anything else → 404 (do not reveal existence).
 */
export async function assertPatientAccess(db: Db, ctx: Ctx, patientId: string, kind: PatientAccess) {
  const p = await one<{ organization_id: string; branch_id: string }>(db,
    `select organization_id, branch_id from patients where id=$1`, [patientId]);
  if (!p || p.organization_id !== ctx.orgId) throw hidden('patient');
  const inScope = ctx.branchScope === null || ctx.branchScope.includes(p.branch_id);
  const staffPerm = kind === 'clinical' ? 'clinical.read' : 'patient.read';
  if (inScope && ctx.perms.has(staffPerm)) return;
  if (inScope && kind === 'identity' && ctx.perms.has('clinical.read')) return;
  if (ctx.specialistId) {
    const a = await one(db,
      `select 1 from assignments a join courses c on c.id=a.course_id
        where c.patient_id=$1 and a.specialist_id=$2
          and (a.status in ('assigned','active')
               -- A-11: after completion access lasts 30 days (final reports, handover), then ends
               or (a.status='completed' and coalesce(c.completed_at, now()) > now() - interval '30 days'))`,
      [patientId, ctx.specialistId]);
    if (a) return;
    // one-off substitute: access while the visit is scheduled and for 30 days after it took place
    const sub = await one(db,
      `select 1 from therapy_sessions ts join courses c on c.id=ts.course_id left join assignments a on a.id=ts.assignment_id
        where c.patient_id=$1 and ts.specialist_id=$2 and a.specialist_id is distinct from $2
          and (ts.status='scheduled' or (ts.status='completed' and ts.scheduled_start > now() - interval '30 days'))`,
      [patientId, ctx.specialistId]);
    if (sub) return;
  }
  throw hidden('patient');
}

export async function familyPatientIds(db: Db, ctx: Ctx): Promise<string[]> {
  const rows = await q<{ patient_id: string }>(db,
    `select fm.patient_id from family_members fm join consents c on c.id=fm.consent_id
      where fm.user_id=$1 and fm.revoked_at is null and c.revoked_at is null and c.kind='family_access'`, [ctx.userId]);
  return rows.map((r) => r.patient_id);
}
