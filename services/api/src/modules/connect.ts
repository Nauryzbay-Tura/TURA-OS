import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { getPool, q, one, tx } from '../db/index.js';
import { auth, parse } from '../app.js';
import { requirePerm } from '../core/rbac.js';
import { audit, notify } from '../core/audit.js';
import { badRequest, hidden, conflict } from '../core/errors.js';
import { createLead } from './crm.js';

// Partner-visible status: coarse buckets only, never clinical details (§14).
const PARTNER_STATUS = `case
  when l.stage_code in ('new','awaiting_contact','qualification','fit_for_consultation') then 'Обращение принято'
  when l.stage_code in ('consultation_scheduled') then 'Консультация назначена'
  when l.stage_code in ('consultation_done','course_offered','awaiting_decision','awaiting_payment') then 'Консультация проведена'
  when l.stage_code in ('paid','specialist_matching','course_active','reassessment','repeat_course','long_term') then 'Пациент на сопровождении TURA'
  when l.stage_code in ('course_completed','next_course_recommended') then 'Курс завершён'
  else 'Обращение закрыто' end`;

export async function connectRoutes(app: FastifyInstance) {
  const db = getPool();

  app.get('/partners', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.read');
    return q(db, `select p.*, u.full_name as manager_name,
                         (select count(*)::int from referrals r where r.partner_id=p.id) as referrals,
                         (select count(*)::int from referrals r join leads l on l.id=r.lead_id join courses co on co.lead_id=l.id where r.partner_id=p.id and co.status <> 'cancelled') as converted
                    from partners p left join users u on u.id=p.manager_id where p.organization_id=$1 order by p.created_at desc`, [c.orgId]);
  });

  app.post('/partners', async (req, reply) => {
    const c = auth(req); requirePerm(c, 'partner.write');
    const b = parse(z.object({ name: z.string().min(1), category: z.string().min(2), model: z.enum(['medical', 'institutional', 'marketing']), contact: z.string().optional() }), req.body);
    const code = `${b.model === 'medical' ? 'MD' : b.model === 'institutional' ? 'IN' : 'MK'}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const r = await one(db, `insert into partners(organization_id, category, model, name, contact, referral_code, manager_id) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [c.orgId, b.category, b.model, b.name, b.contact ?? null, code, c.userId]);
    await audit(db, c, 'partner.create', 'partner', r.id);
    reply.status(201); return r;
  });

  app.patch('/partners/:id', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.write');
    const { id } = req.params as { id: string };
    const b = parse(z.object({ status: z.enum(['prospect', 'negotiation', 'active', 'paused', 'ended']).optional(), financialTermsEnabled: z.boolean().optional() }), req.body);
    // Enabling commercial terms needs legal confirmation; restrict to owner and log it explicitly.
    if (b.financialTermsEnabled && !c.roles.includes('owner')) throw badRequest('Финансовые условия партнёра включает только владелец после юридического подтверждения');
    const r = await q(db, `update partners set status=coalesce($3,status), financial_terms_enabled=coalesce($4,financial_terms_enabled) where id=$1 and organization_id=$2 returning id`,
      [id, c.orgId, b.status ?? null, b.financialTermsEnabled ?? null]);
    if (!r.length) throw hidden('partner');
    await audit(db, c, 'partner.update', 'partner', id, { details: b });
    return { ok: true };
  });

  // Public referral intake (personal link / QR). Minimal data, no diagnosis text. Rate-limited.
  app.post('/public/referral', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({ code: z.string().min(3).max(40), contactName: z.string().min(1).max(200), phone: z.string().min(5).max(40), consentPersonalData: z.literal(true),
      utm: z.record(z.string(), z.string().max(100)).optional() }), req.body);
    const partner = await one(db, `select id, organization_id, manager_id, status from partners where referral_code=$1`, [b.code]);
    if (!partner || partner.status === 'ended') throw badRequest('Ссылка недействительна');
    const branch = await one(db, `select id from branches where organization_id=$1 order by created_at limit 1`, [partner.organization_id]);
    const srcCode = (await one(db, `select model from partners where id=$1`, [partner.id])).model === 'marketing' ? 'marketing_partner' : 'medical_referral';
    try {
      const lead = await tx((t) => createLead(t, null, partner.organization_id, { contactName: b.contactName, phone: b.phone, partnerCode: b.code, sourceCode: srcCode, utm: { ...(b.utm ?? {}), channel: b.utm?.channel ?? 'link' } }, branch.id));
      await audit(db, null, 'referral.public', 'lead', lead.id, { orgId: partner.organization_id, details: { partner: partner.id } });
      if (partner.manager_id) await notify(db, partner.manager_id, 'referral', 'Новое направление от партнёра', b.contactName);
      reply.status(201); return { ok: true, message: 'Спасибо! Координатор TURA свяжется с вами.', leadId: lead.id };
    } catch (e: any) {
      if (e.status === 409) {
        // A-20: known patient referred again — keep the partner's attribution without revealing that the person exists.
        const leadId = e.details?.duplicateLeadId;
        if (leadId) await q(db, `insert into referrals(partner_id, lead_id, channel, note) select $1,$2,$3,'повторное направление' where not exists (select 1 from referrals where partner_id=$1 and lead_id=$2)`, [partner.id, leadId, b.utm?.channel ?? 'link']);
        reply.status(202); return { ok: true, message: 'Спасибо! Координатор TURA свяжется с вами.' };
      }
      throw e;
    }
  });

  // Patient self-request from the website / landing page (minimal data, explicit consent).
  app.post('/public/request', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = parse(z.object({ org: z.string().uuid().optional(), contactName: z.string().min(1).max(200), phone: z.string().min(5).max(40), consentPersonalData: z.literal(true),
      utm: z.record(z.string(), z.string().max(100)).optional() }), req.body);
    const org = b.org ? await one(db, `select id from organizations where id=$1`, [b.org]) : await one(db, `select id from organizations order by created_at limit 1`);
    if (!org) throw badRequest('unknown organisation');
    const branch = await one(db, `select id from branches where organization_id=$1 order by created_at limit 1`, [org.id]);
    try {
      const lead = await tx((t) => createLead(t, null, org.id, { contactName: b.contactName, phone: b.phone, sourceCode: 'website', utm: b.utm ?? {} }, branch.id));
      await audit(db, null, 'request.public', 'lead', lead.id, { orgId: org.id });
    } catch (e: any) { if (e.status !== 409) throw e; }
    reply.status(201); return { ok: true, message: 'Спасибо! Координатор TURA свяжется с вами.' };
  });

  // Partner portal: own referrals with coarse status only.
  app.get('/partner/referrals', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.portal');
    if (!c.partnerId) return [];
    return q(db, `select r.id, r.created_at, r.channel, left(l.contact_name, 1) || '.' as contact_initial, ${PARTNER_STATUS} as status
                    from referrals r join leads l on l.id=r.lead_id where r.partner_id=$1 order by r.created_at desc`, [c.partnerId]);
  });

  app.get('/partner/me', async (req) => {
    const c = auth(req); requirePerm(c, 'partner.portal');
    if (!c.partnerId) throw hidden('partner');
    return one(db, `select id, name, category, model, referral_code, status from partners where id=$1`, [c.partnerId]);
  });

  // Marketing analytics: aggregated, no personal or medical data (§18). Feeds TURA NeuroMedia attribution.
  app.get('/marketing/attribution', async (req) => {
    const c = auth(req); requirePerm(c, 'analytics.marketing');
    return q(db, `select coalesce(s.name,'Не указан') as source, coalesce(l.utm->>'utm_campaign','—') as campaign, coalesce(l.utm->>'utm_content','—') as content,
                         count(l.id)::int as leads,
                         count(l.id) filter (where exists (select 1 from consultations co2 where co2.lead_id=l.id))::int as consultations,
                         count(l.id) filter (where exists (select 1 from courses c where c.lead_id=l.id and c.status <> 'cancelled'))::int as courses,
                         coalesce(sum((select sum(c.price_minor - c.discount_minor) from courses c where c.lead_id=l.id and c.status <> 'cancelled')),0)::bigint as course_value_minor
                    from leads l left join lead_sources s on s.id=l.source_id
                   where l.organization_id=$1 and l.merged_into_id is null group by 1,2,3 order by leads desc`, [c.orgId]);
  });
}
