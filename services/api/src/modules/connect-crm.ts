/** TURA Connect — partner CRM, agreements, QR links, secure sharing of conclusions, partner network analytics. */
import { FastifyInstance } from 'fastify';
import { enc } from '../core/fieldcrypt.js';
import { z } from 'zod';
import QRCode from 'qrcode';
import { getPool, q, one, tx } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm, assertPatientAccess } from '../core/rbac.js';
import { audit, notify } from '../core/audit.js';
import { hidden, conflict, badRequest } from '../core/errors.js';
import { assertOrgUser } from '../core/guards.js';

const publicBase = () => (process.env.PUBLIC_BASE_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');

export async function connectCrmRoutes(app: FastifyInstance) {
  const db = getPool();

  async function partnerInOrg(id: string, orgId: string) {
    const p = await one(db, `select * from partners where id=$1 and organization_id=$2`, [id, orgId]);
    if (!p) throw hidden('partner');
    return p;
  }

  app.get('/partners/:id', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.read');
    const { id } = req.params as { id: string };
    const p = await partnerInOrg(id, c.orgId);
    const [interactions, agreements, stats] = await Promise.all([
      q(db, `select i.*, u.full_name author_name from partner_interactions i join users u on u.id=i.author_id where partner_id=$1 order by happened_at desc`, [id]),
      q(db, `select a.*, u.full_name legal_approved_by_name from partner_agreements a left join users u on u.id=a.legal_approved_by where partner_id=$1 order by starts_on desc`, [id]),
      one(db, `select count(r.id)::int referrals,
                      count(r.id) filter (where exists (select 1 from consultations co where co.lead_id=r.lead_id and co.status='done'))::int consulted,
                      count(r.id) filter (where exists (select 1 from courses co join leads l on l.id=r.lead_id where (co.lead_id=l.id or co.patient_id=l.patient_id) and co.status <> 'cancelled'))::int converted
                 from referrals r where r.partner_id=$1`, [id]),
    ]);
    return { ...p, interactions, agreements, stats, link: `${publicBase()}/r/${p.referral_code}` };
  });

  app.patch('/partners/:id/profile', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.write');
    const { id } = req.params as { id: string };
    await partnerInOrg(id, c.orgId);
    const b = parse(z.object({ specialty: z.string().max(120).optional(), organizationName: z.string().max(200).optional(), city: z.string().max(80).optional(),
      phone: z.string().max(40).optional(), email: z.string().email().optional(), notes: z.string().max(4000).optional(), managerId: z.string().uuid().optional(), parentPartnerId: z.string().uuid().optional() }), req.body);
    await assertOrgUser(db, c, b.managerId, 'manager');
    if (b.parentPartnerId) await partnerInOrg(b.parentPartnerId, c.orgId);
    await q(db, `update partners set specialty=coalesce($2,specialty), organization_name=coalesce($3,organization_name), city=coalesce($4,city), phone=coalesce($5,phone),
                 email=coalesce($6,email), notes=coalesce($7,notes), manager_id=coalesce($8,manager_id), parent_partner_id=coalesce($9,parent_partner_id) where id=$1`,
      [id, b.specialty ?? null, b.organizationName ?? null, b.city ?? null, b.phone ?? null, b.email ?? null, b.notes ?? null, b.managerId ?? null, b.parentPartnerId ?? null]);
    await audit(db, c, 'partner.profile.update', 'partner', id);
    return { ok: true };
  });

  app.post('/partners/:id/interactions', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'partner.write');
    const { id } = req.params as { id: string };
    const p = await partnerInOrg(id, c.orgId);
    const b = parse(z.object({ kind: z.enum(['call', 'meeting', 'message', 'event', 'negotiation', 'visit']), summary: z.string().min(2).max(4000),
      happenedAt: z.string().datetime({ offset: true }).optional(), nextStep: z.string().max(500).optional(), nextStepAt: z.string().datetime({ offset: true }).optional() }), req.body);
    const r = await tx(async (t) => {
      const task = b.nextStep ? await one(t, `insert into tasks(organization_id, title, assignee_id, due_at, created_by) values ($1,$2,$3,$4,$5) returning id`,
        [c.orgId, `${p.name}: ${b.nextStep}`, p.manager_id ?? c.userId, b.nextStepAt ?? null, c.userId]) : null;
      const r = await one(t, `insert into partner_interactions(partner_id, kind, summary, happened_at, next_step, next_step_at, task_id, author_id) values ($1,$2,$3,coalesce($4::timestamptz, now()),$5,$6,$7,$8) returning *`,
        [id, b.kind, b.summary, b.happenedAt ?? null, b.nextStep ?? null, b.nextStepAt ?? null, task?.id ?? null, c.userId]);
      if (p.status === 'prospect' && ['meeting', 'negotiation'].includes(b.kind)) await q(t, `update partners set status='negotiation' where id=$1`, [id]);
      await audit(t, c, 'partner.interaction', 'partner', id, { details: { kind: b.kind } });
      return r;
    });
    reply.status(201); return r;
  });

  app.post('/partners/:id/agreements', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'partner.write');
    const { id } = req.params as { id: string };
    await partnerInOrg(id, c.orgId);
    const b = parse(z.object({ kind: z.enum(['cooperation', 'information_exchange', 'marketing_services', 'b2b_services', 'event']), number: z.string().max(60).optional(),
      startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), commercial: z.boolean().default(false), terms: z.string().max(8000).optional() }), req.body);
    const r = await one(db, `insert into partner_agreements(partner_id, kind, number, starts_on, ends_on, commercial, terms, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [id, b.kind, b.number ?? null, b.startsOn, b.endsOn ?? null, b.commercial, b.terms ?? null, c.userId]);
    await audit(db, c, 'partner.agreement.create', 'partner_agreement', r.id, { details: { commercial: b.commercial } });
    reply.status(201); return r;
  });

  /** Legal approval of a commercial agreement is an explicit owner action (records who/when). */
  app.post('/partner-agreements/:id/legal-approve', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.write');
    if (!c.roles.includes('owner')) throw conflict('Юридическое подтверждение фиксирует только владелец');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ confirmation: z.literal('Юридическая проверка проведена') }), req.body);
    const r = await q(db, `update partner_agreements a set legal_approved_by=$3, legal_approved_at=now() from partners p
                            where a.id=$1 and p.id=a.partner_id and p.organization_id=$2 returning a.id`, [id, c.orgId, c.userId]);
    if (!r.length) throw hidden('agreement');
    await audit(db, c, 'partner.agreement.legal_approve', 'partner_agreement', id, { details: b });
    return { ok: true };
  });

  app.post('/partner-agreements/:id/status', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.write');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ status: z.enum(['draft', 'active', 'ended', 'terminated']) }), req.body);
    const a = await one(db, `select a.* from partner_agreements a join partners p on p.id=a.partner_id where a.id=$1 and p.organization_id=$2`, [id, c.orgId]);
    if (!a) throw hidden('agreement');
    if (b.status === 'active' && a.commercial && !a.legal_approved_at) throw conflict('Коммерческий договор нельзя активировать без юридического подтверждения');
    await q(db, `update partner_agreements set status=$2 where id=$1`, [id, b.status]);
    if (b.status === 'active') await q(db, `update partners set status='active' where id=$1 and status in ('prospect','negotiation')`, [a.partner_id]);
    await audit(db, c, 'partner.agreement.status', 'partner_agreement', id, { details: b });
    return { ok: true };
  });

  // Personal link + QR (SVG). The landing page /r/<code> is served by the web app and posts to /public/referral.
  app.get('/partners/:id/qr.svg', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'partner.read', 'partner.portal');
    const { id } = req.params as { id: string };
    const p = await one(db, `select * from partners where id=$1 and organization_id=$2`, [id, c.orgId]);
    if (!p || (!c.perms.has('partner.read') && c.partnerId !== id)) throw hidden('partner');
    const svg = await QRCode.toString(`${publicBase()}/r/${p.referral_code}?utm_source=partner&utm_medium=qr`, { type: 'svg', margin: 1, color: { dark: '#1F3B00', light: '#FFFFFF' }, errorCorrectionLevel: 'M' });
    return reply.type('image/svg+xml').header('cache-control', 'private, max-age=300').send(svg);
  });

  // Secure sharing of an approved conclusion with the referring partner — requires the patient's 'referrer_sharing' consent.
  app.post('/documents/:id/share-with-partner', async (req) => {
    const c = auth(req); requirePerm(c, 'document.approve');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ partnerId: z.string().uuid() }), req.body);
    const d = await one(db, `select d.*, p.organization_id from documents d join patients p on p.id=d.patient_id where d.id=$1`, [id]);
    if (!d || d.organization_id !== c.orgId) throw hidden('document');
    await assertPatientAccess(db, c, d.patient_id, 'clinical');
    if (d.status !== 'approved') throw conflict('Передавать можно только утверждённый документ');
    await partnerInOrg(b.partnerId, c.orgId);
    const consent = await one(db, `select id from consents where patient_id=$1 and kind='referrer_sharing' and revoked_at is null order by granted_at desc limit 1`, [d.patient_id]);
    if (!consent) throw conflict('Нет согласия пациента на передачу сведений направившему врачу');
    const pu = await one(db, `select user_id from partners where id=$1`, [b.partnerId]);
    await q(db, `insert into document_shares(document_id, partner_id, consent_id, shared_by) values ($1,$2,$3,$4)
                 on conflict (document_id, partner_id) do update set revoked_at=null, consent_id=excluded.consent_id, shared_by=excluded.shared_by, shared_at=now()`, [id, b.partnerId, consent.id, c.userId]);
    if (pu?.user_id) await notify(db, pu.user_id, 'shared_document', 'TURA передала вам заключение', d.title);
    await audit(db, c, 'document.share.partner', 'document', id, { patientId: d.patient_id, details: { partner: b.partnerId } });
    return { ok: true };
  });

  app.get('/partner/documents', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.portal');
    if (!c.partnerId) return [];
    // Access ends automatically if the patient revokes consent.
    return q(db, `select d.id, d.title, d.kind, d.approved_at, left(p.full_name, 1) || '.' as patient_initial, s.shared_at
                    from document_shares s join documents d on d.id=s.document_id join patients p on p.id=d.patient_id join consents cs on cs.id=s.consent_id
                   where s.partner_id=$1 and s.revoked_at is null and cs.revoked_at is null order by s.shared_at desc`, [c.partnerId]);
  });

  app.get('/partner/documents/:id', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.portal');
    const { id } = req.params as { id: string };
    const r = await one(db, `select d.id, d.title, d.body_md, d.approved_at, d.patient_id from document_shares s join documents d on d.id=s.document_id join consents cs on cs.id=s.consent_id
                              where s.document_id=$1 and s.partner_id=$2 and s.revoked_at is null and cs.revoked_at is null`, [id, c.partnerId]);
    if (!r) throw hidden('document');
    await q(db, `update document_shares set first_accessed_at=coalesce(first_accessed_at, now()) where document_id=$1 and partner_id=$2`, [id, c.partnerId]);
    await audit(db, c, 'partner.document.read', 'document', id, { patientId: r.patient_id });
    const { patient_id, ...doc } = r;
    return doc;
  });

  // Interdisciplinary consultation request from a partner → lead with attribution + task
  app.post('/partner/consultation-request', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'partner.portal');
    if (!c.partnerId) throw hidden('partner');
    const b = parse(z.object({ contactName: z.string().min(1).max(200), phone: z.string().min(5).max(40), question: z.string().min(5).max(2000), patientConsentConfirmed: z.literal(true) }), req.body);
    const p = await one(db, `select * from partners where id=$1`, [c.partnerId]);
    const branch = await one(db, `select id from branches where organization_id=$1 order by created_at limit 1`, [c.orgId]);
    const src = await one(db, `select id from lead_sources where organization_id=$1 and code='medical_referral'`, [c.orgId]);
    const r = await tx(async (t) => {
      const lead = await one(t, `insert into leads(organization_id, branch_id, contact_name, phone, phone_normalized, source_id, partner_id, utm, preliminary_info)
                                 values ($1,$2,$3,$4,regexp_replace($4,'\\D','','g'),$5,$6,'{"channel":"partner_portal"}',$7) returning id`,
        [c.orgId, branch.id, b.contactName, b.phone, src?.id ?? null, p.id, enc(`Запрос междисциплинарной консультации: ${b.question}`)]);
      await q(t, `insert into lead_stage_history(lead_id, to_stage, changed_by) values ($1,'new',$2)`, [lead.id, c.userId]);
      await q(t, `insert into referrals(partner_id, lead_id, channel, note) values ($1,$2,'e-referral',$3)`, [p.id, lead.id, b.question.slice(0, 500)]);
      await q(t, `insert into tasks(organization_id, title, lead_id, assignee_id, due_at, created_by) values ($1,$2,$3,$4, now() + interval '1 day', $5)`,
        [c.orgId, `Направление от ${p.name}: связаться`, lead.id, p.manager_id, c.userId]);
      await audit(t, c, 'partner.consultation_request', 'lead', lead.id);
      return lead;
    });
    reply.status(201); return { ok: true, leadId: r.id };
  });

  // Partner-network analytics: referrals → consultations → paid courses → delivered revenue; channel cost
  app.get('/connect/analytics', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.read');
    const f = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2000-01-01'), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2100-01-01') }), req.query);
    return q(db, `select p.id, p.name, p.category, p.model, p.status,
                         count(distinct r.id)::int referrals,
                         count(distinct r.id) filter (where exists (select 1 from consultations co where co.lead_id=r.lead_id and co.status='done'))::int consulted,
                         count(distinct l.patient_id) filter (where exists (select 1 from v_patient_first_payment fp where fp.patient_id=l.patient_id))::int paying_patients,
                         coalesce((select sum(s.earned_minor) from v_session_facts s where s.partner_id=p.id and s.service_date between $2::date and $3::date),0)::bigint delivered_revenue_minor,
                         coalesce((select sum(e.amount_minor) from expenses e where e.partner_id=p.id and e.incurred_on between $2::date and $3::date),0)::bigint channel_cost_minor
                    from partners p left join referrals r on r.partner_id=p.id and (r.created_at at time zone 'Asia/Almaty')::date between $2::date and $3::date
                    left join leads l on l.id=r.lead_id
                   where p.organization_id=$1 group by p.id order by referrals desc, p.name`, [c.orgId, f.from, f.to]);
  });
}
