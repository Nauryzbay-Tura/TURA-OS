import { fileURLToPath } from 'node:url';
import { Db, getPool, q, one, closePool } from './index.js';
import { migrate } from './migrate.js';
import { ROLE_MATRIX } from '../core/rbac.js';
import { hashPassword } from '../core/auth.js';
import { STAGES } from '../modules/crm.js';
import { DEFAULT_WEIGHTS } from '../modules/marketplace/matching.js';
import { kzt } from '../core/money.js';
import { DEFAULT_CATEGORIES } from '../modules/marketplace/report.js';

/** ALL DATA HERE IS SYNTHETIC. Never put real patient data in seeds or fixtures (§22). */
// Synthetic demo stand only (documented in README). Override with TURA_DEMO_PASSWORD.
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_password
export const DEMO_PASSWORD = process.env.TURA_DEMO_PASSWORD || 'tura-demo-2026';

export async function seedReference(db: Db) {
  for (const [code, r] of Object.entries(ROLE_MATRIX)) {
    await q(db, `insert into roles(code, name, privileged) values ($1,$2,$3) on conflict (code) do update set name=excluded.name, privileged=excluded.privileged`, [code, r.name, !!r.privileged]);
    await q(db, `delete from role_permissions where role_code=$1`, [code]);
    for (const p of new Set(r.perms)) await q(db, `insert into role_permissions(role_code, permission) values ($1,$2)`, [code, p]);
  }
  const comps: [string, string][] = [
    ['stroke_rehab', 'Постинсультная реабилитация'], ['sci_rehab', 'Реабилитация при ПСМТ'], ['parkinson', 'Болезнь Паркинсона'],
    ['tbi', 'Черепно-мозговая травма'], ['vestibular', 'Вестибулярная реабилитация'], ['gait_training', 'Тренировка ходьбы'],
    ['pnf', 'PNF'], ['bobath', 'Bobath/NDT'], ['dysphagia', 'Дисфагия'], ['aphasia', 'Афазия'], ['cognitive', 'Когнитивная реабилитация'],
    ['high_risk_transfers', 'Трансферы при высоком риске'],
  ];
  for (const [c, n] of comps) await q(db, `insert into competencies(code, name) values ($1,$2) on conflict do nothing`, [c, n]);
  const T = (code: string, name: string, schema: object, lic: string, note: string) =>
    q(db, `insert into assessment_templates(code, name, schema, license_status, license_note) values ($1,$2,$3,$4,$5)
           on conflict (code) do update set name=excluded.name, schema=excluded.schema, license_status=excluded.license_status, license_note=excluded.license_note`,
      [code, name, JSON.stringify(schema), lic, note]);
  const item = (key: string, label: string, max: number) => ({ key, label, type: 'int', min: 0, max });
  await T('barthel', 'Индекс Бартел (0–100)', { total: 'sum', higherIsBetter: true, unit: 'балл', fields: [
    item('feeding', 'Приём пищи', 10), item('bathing', 'Купание', 5), item('grooming', 'Личная гигиена', 5), item('dressing', 'Одевание', 10),
    item('bowels', 'Контроль кишечника', 10), item('bladder', 'Контроль мочевого пузыря', 10), item('toilet', 'Пользование туалетом', 10),
    item('transfers', 'Перемещение кровать–кресло', 15), item('mobility', 'Передвижение', 15), item('stairs', 'Подъём по лестнице', 10)] },
    'free_with_attribution', 'Mahoney & Barthel, 1965. Используются только названия доменов и диапазоны; формулировки бланка не воспроизводятся. Проверить условия до продакшена.');
  await T('mrs', 'Модифицированная шкала Рэнкина (0–6)', { total: 'field', totalField: 'grade', higherIsBetter: false, fields: [item('grade', 'Степень', 6)] },
    'to_verify', 'Хранится только итоговая степень. Проверить требования к валидированному переводу.');
  await T('berg', 'Шкала баланса Берг — итог (0–56)', { total: 'field', totalField: 'total', higherIsBetter: true, unit: 'балл', fields: [item('total', 'Итоговый балл', 56)] },
    'to_verify', 'Вводится только итоговый балл; 14 заданий бланка не воспроизводятся до проверки лицензии.');
  await T('fac', 'Functional Ambulation Categories (0–5)', { total: 'field', totalField: 'fac', higherIsBetter: true, fields: [item('fac', 'Категория', 5)] },
    'free_with_attribution', 'Holden et al., 1984.');
  await T('tug', 'Timed Up and Go (сек)', { total: 'field', totalField: 'seconds', higherIsBetter: false, unit: 'сек', fields: [{ key: 'seconds', label: 'Время, сек', type: 'number', min: 0, max: 600 }] },
    'public_domain', 'Podsiadlo & Richardson, 1991. Тест-процедура, бланк не требуется.');
  await T('10mwt', 'Тест ходьбы 10 м (сек)', { total: 'field', totalField: 'seconds', higherIsBetter: false, unit: 'сек', fields: [{ key: 'seconds', label: 'Время, сек', type: 'number', min: 0, max: 600 }] },
    'public_domain', 'Тест-процедура; скорость = 10 / время (м/с).');
}

export async function seedOrg(db: Db, name = 'TURA Rehabilitation') {
  const org = await one(db, `insert into organizations(name) values ($1) returning *`, [name]);
  const branch = await one(db, `insert into branches(organization_id, name, city) values ($1,'TURA Network Astana','Астана') returning *`, [org.id]);
  await q(db, `insert into profit_centers(organization_id, branch_id, code, name, kind) values ($1,$2,'AST','TURA Network Astana','branch'), ($1,null,'CORP','Корпоративный центр (общие расходы)','corporate')`, [org.id, branch.id]);
  let pos = 0;
  for (const [code, n] of STAGES) await q(db, `insert into pipeline_stages(organization_id, code, name, position, is_terminal) values ($1,$2,$3,$4,$5)`,
    [org.id, code, n, pos++, ['lost', 'archive'].includes(code)]);
  const sources: [string, string, string][] = [
    ['instagram', 'Instagram', 'digital'], ['whatsapp', 'WhatsApp', 'digital'], ['website', 'Сайт', 'digital'], ['phone', 'Телефон', 'direct'],
    ['patient_referral', 'Рекомендация пациента', 'referral_patient'], ['medical_referral', 'Направление врача/клиники', 'referral_medical'],
    ['marketing_partner', 'Маркетинговый партнёр', 'marketing_partner'], ['manual', 'Ручное добавление', 'other'],
  ];
  for (const [c, n, k] of sources) await q(db, `insert into lead_sources(organization_id, code, name, kind) values ($1,$2,$3,$4)`, [org.id, c, n, k]);
  let cpos = 0;
  for (const [code, name] of DEFAULT_CATEGORIES) await q(db, `insert into report_categories(organization_id, code, name, position) values ($1,$2,$3,$4)`, [org.id, code, name, cpos++]);
  // Prices from the directive; editable in Admin → Services. Demo payout model 10 000 ₸/session for instructor course.
  const svc: [string, string, string, number, number, number][] = [
    ['consult', 'Первичная консультация врача', 'consultation', 1, kzt(15000), 0],
    ['course_instructor_10', 'Курс инструктора, 10 занятий', 'course', 10, kzt(150000), kzt(10000)],
    ['course_lead_10', 'Курс ведущего специалиста, 10 занятий', 'course', 10, kzt(240000), kzt(16000)],
  ];
  for (const [c, n, k, s, p, po] of svc) await q(db, `insert into services(organization_id, code, name, kind, sessions_count, price_minor, default_payout_per_session_minor) values ($1,$2,$3,$4,$5,$6,$7)`, [org.id, c, n, k, s, p, po]);
  await q(db, `insert into settings(organization_id, key, value) values ($1,'matching.weights',$2), ($1,'ui.locales',$3), ($1,'security.mfa_required_for_privileged','true')`,
    [org.id, JSON.stringify(DEFAULT_WEIGHTS), JSON.stringify(['ru', 'kk'])]);
  return { org, branch };
}

export async function createUser(db: Db, orgId: string, email: string, name: string, roles: string[], branchId?: string) {
  const u = await one(db, `insert into users(organization_id, email, full_name, password_hash) values ($1,$2,$3,$4) returning *`, [orgId, email, name, await hashPassword(DEMO_PASSWORD)]);
  for (const r of roles) await q(db, `insert into user_roles(user_id, role_code, branch_id) values ($1,$2,$3)`, [u.id, r, branchId ?? null]);
  return u;
}

export async function createSpecialist(db: Db, userId: string, branchId: string, o: { profession: string; level: string; maxRisk: number; districts: string[]; comps: string[]; quality: number; verifier: string; maxActive?: number }) {
  const s = await one(db, `insert into specialists(user_id, branch_id, profession, tura_level, max_risk_level, districts, quality_score, max_active_courses) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [userId, branchId, o.profession, o.level, o.maxRisk, o.districts, o.quality, o.maxActive ?? 4]);
  for (let wd = 1; wd <= 6; wd++) await q(db, `insert into specialist_working_hours(specialist_id, weekday, start_time, end_time) values ($1,$2,'08:00','20:00')`, [s.id, wd]);
  for (const c of o.comps) await q(db, `insert into specialist_competencies(specialist_id, competency_code, verified_by, verified_at) values ($1,$2,$3, now())`, [s.id, c, o.verifier]);
  return s;
}

/** Demo staff — synthetic names. Emails use the reserved .test TLD. */
export async function seedDemo(db: Db) {
  await seedReference(db);
  const { org, branch } = await seedOrg(db);
  // DEMO ONLY: MFA enforcement for privileged roles is switched off so the demo accounts can log in with a password.
  // Production organisations keep the default (true). See SECURITY.md.
  await q(db, `update settings set value='false' where organization_id=$1 and key='security.mfa_required_for_privileged'`, [org.id]);
  const owner = await createUser(db, org.id, 'owner@tura.test', 'Владелец (демо)', ['owner', 'physician']);
  const doctor = await createUser(db, org.id, 'doctor@tura.test', 'Врач-реабилитолог (демо)', ['physician', 'medical_director']);
  const supervisor = await createUser(db, org.id, 'supervisor@tura.test', 'Клинический руководитель (демо)', ['clinical_supervisor']);
  const sales = await createUser(db, org.id, 'manager@tura.test', 'Менеджер (демо)', ['sales_manager'], branch.id);
  const fin = await createUser(db, org.id, 'finance@tura.test', 'Финансы (демо)', ['finance_manager']);
  await createUser(db, org.id, 'marketing@tura.test', 'Маркетолог (демо)', ['marketing_manager']);
  await createUser(db, org.id, 'tech@tura.test', 'Тех. администратор (демо)', ['technical_administrator']);
  await createUser(db, org.id, 'partners@tura.test', 'Менеджер партнёрств (демо)', ['partnership_manager']);
  const i1 = await createUser(db, org.id, 'instructor1@tura.test', 'Инструктор Алия (демо)', ['instructor']);
  const i2 = await createUser(db, org.id, 'instructor2@tura.test', 'Инструктор Ержан (демо)', ['instructor']);
  const i3 = await createUser(db, org.id, 'instructor3@tura.test', 'Инструктор Дана (демо)', ['instructor']);
  const s1 = await createSpecialist(db, i1.id, branch.id, { profession: 'instructor', level: 'practitioner', maxRisk: 2, districts: ['Есиль', 'Алматы'], comps: ['stroke_rehab', 'gait_training', 'pnf'], quality: 0.8, verifier: doctor.id });
  const s2 = await createSpecialist(db, i2.id, branch.id, { profession: 'instructor', level: 'associate', maxRisk: 1, districts: ['Сарыарка'], comps: ['stroke_rehab'], quality: 0.6, verifier: doctor.id });
  const s3 = await createSpecialist(db, i3.id, branch.id, { profession: 'instructor', level: 'advanced', maxRisk: 3, districts: ['Байконур', 'Есиль'], comps: ['stroke_rehab', 'gait_training', 'bobath', 'high_risk_transfers'], quality: 0.7, verifier: doctor.id });
  const pUser = await createUser(db, org.id, 'neurologist@partner.test', 'Невролог-партнёр (демо)', ['clinical_partner']);
  const partner = await one(db, `insert into partners(organization_id, category, model, name, referral_code, user_id, status, manager_id) values ($1,'neurologist','medical','Невролог-партнёр (демо)','MD-DEMO01',$2,'active',$3) returning *`, [org.id, pUser.id, sales.id]);
  // Центры районов Астаны — приблизительно, для пациентов без своей точки. Уточняются в «Расписание → Карта».
  for (const [district, lat, lon] of [['Есиль', 51.105, 71.425], ['Алматы', 51.150, 71.500], ['Сарыарка', 51.195, 71.400], ['Байконур', 51.180, 71.460], ['Нура', 51.065, 71.390]] as const)
    await q(db, `insert into district_geo(organization_id, district, lat, lon) values ($1,$2,$3,$4) on conflict do nothing`, [org.id, district, lat, lon]);
  return { org, branch, users: { owner, doctor, supervisor, sales, fin, i1, i2, i3, pUser }, specialists: { s1, s2, s3 }, partner };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  (async () => {
    await migrate();
    const db = getPool();
    const exists = await one(db, `select 1 from organizations limit 1`);
    if (exists) { console.log('already seeded'); return; }
    await seedDemo(db);
    console.log(`seeded demo org. Login e.g. owner@tura.test / ${DEMO_PASSWORD}`);
  })().then(closePool).catch((e) => { console.error(e); process.exit(1); });
}
