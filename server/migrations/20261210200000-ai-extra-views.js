'use strict';

/**
 * Extra read-only views for the AI assistant. Schema ai_views only: nothing here writes to,
 * alters or locks a CRM table. Every view is a SELECT, so dropping it leaves all data untouched.
 *
 *  ai_v_lead_timeline  one row per lead with the dates it reached each milestone and the days between
 *  ai_v_stage_history  (replaced) adds who moved it and the days since the previous move
 *  ai_v_activity       who did what, when (the CRM activity log)
 *  ai_v_followups      quote follow-up schedule and outcome (message text left out)
 *  (ai_v_catalogue already exists from the enquiry automation migration and is reused as is)
 *  ai_v_job_materials  material lines on jobs
 *  ai_v_customer_notes notes written on customers
 * No cost or rate figures appear in any of them.
 */

const DAYS = (later, earlier) => `
  CASE WHEN ${later} IS NULL OR ${earlier} IS NULL OR ${later} < ${earlier} THEN NULL
       ELSE ROUND((EXTRACT(EPOCH FROM (${later} - ${earlier})) / 86400.0)::numeric, 1) END`;

const VIEWS = [
  `CREATE OR REPLACE VIEW ai_views.ai_v_lead_timeline AS
   SELECT
     l.id,
     l.ref,
     l.customer_id,
     c.name AS customer_name,
     l.stage,
     l.source,
     l.created_at,
     fq.first_quote_sent_at,
     w.won_at,
     lo.lost_at,
     pd.paid_at,
     ${DAYS('fq.first_quote_sent_at', 'l.created_at')}::numeric(8,1) AS days_to_quote,
     ${DAYS('w.won_at', 'l.created_at')}::numeric(8,1) AS days_to_win,
     ${DAYS('w.won_at', 'fq.first_quote_sent_at')}::numeric(8,1) AS days_quote_to_win,
     ${DAYS('lo.lost_at', 'l.created_at')}::numeric(8,1) AS days_to_lost,
     ${DAYS('pd.paid_at', 'w.won_at')}::numeric(8,1) AS days_win_to_paid
   FROM leads l
   LEFT JOIN customers c ON c.id = l.customer_id
   LEFT JOIN LATERAL (SELECT MIN(q.sent_at) AS first_quote_sent_at FROM quotes q WHERE q.lead_id = l.id AND q.sent_at IS NOT NULL) fq ON TRUE
   LEFT JOIN LATERAL (SELECT MIN(sh.created_at) AS won_at FROM stage_history sh WHERE sh.lead_id = l.id AND sh.to_stage = 'WON') w ON TRUE
   LEFT JOIN LATERAL (SELECT MIN(sh.created_at) AS lost_at FROM stage_history sh WHERE sh.lead_id = l.id AND sh.to_stage = 'LOST') lo ON TRUE
   LEFT JOIN LATERAL (SELECT MIN(sh.created_at) AS paid_at FROM stage_history sh WHERE sh.lead_id = l.id AND sh.to_stage = 'PAID') pd ON TRUE`,

  // New columns go at the end so CREATE OR REPLACE keeps the old shape.
  `CREATE OR REPLACE VIEW ai_views.ai_v_stage_history AS
   SELECT
     sh.id,
     sh.lead_id,
     l.ref AS lead_ref,
     sh.customer_id,
     c.name AS customer_name,
     sh.from_stage,
     sh.to_stage,
     sh.created_at,
     sh.user_id,
     u.name AS moved_by,
     ${DAYS('sh.created_at', 'LAG(sh.created_at) OVER (PARTITION BY sh.lead_id ORDER BY sh.created_at, sh.id)')}::numeric(8,1) AS days_since_previous_move
   FROM stage_history sh
   LEFT JOIN leads l ON l.id = sh.lead_id
   LEFT JOIN customers c ON c.id = sh.customer_id
   LEFT JOIN users u ON u.id = sh.user_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_activity AS
   SELECT
     a.id,
     a.customer_id,
     c.name AS customer_name,
     a.user_id,
     u.name AS user_name,
     a.kind,
     a.detail,
     a.entity_type,
     a.entity_id,
     a.created_at
   FROM activity a
   LEFT JOIN customers c ON c.id = a.customer_id
   LEFT JOIN users u ON u.id = a.user_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_followups AS
   SELECT
     f.id,
     f.quote_id,
     q.ref AS quote_ref,
     f.customer_id,
     c.name AS customer_name,
     f.step,
     f.channel,
     f.status,
     f.scheduled_at,
     f.sent_at,
     f.stop_reason,
     f.created_at
   FROM followups f
   LEFT JOIN quotes q ON q.id = f.quote_id
   LEFT JOIN customers c ON c.id = f.customer_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_job_materials AS
   SELECT
     m.id,
     m.job_id,
     j.title AS job_title,
     m.description,
     m.qty,
     m.unit,
     m.status,
     m.created_at
   FROM job_material_lines m
   LEFT JOIN jobs j ON j.id = m.job_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_customer_notes AS
   SELECT
     n.id,
     n.customer_id,
     c.name AS customer_name,
     n.lead_id,
     n.user_id,
     u.name AS written_by,
     n.source,
     n.body,
     n.created_at
   FROM customer_notes n
   LEFT JOIN customers c ON c.id = n.customer_id
   LEFT JOIN users u ON u.id = n.user_id`,
];

const NEW_VIEWS = ['ai_v_lead_timeline', 'ai_v_activity', 'ai_v_followups', 'ai_v_job_materials', 'ai_v_customer_notes'];

module.exports = {
  async up(queryInterface) {
    const sequelize = queryInterface.sequelize;
    for (const sql of VIEWS) await sequelize.query(sql);
    await sequelize.query('GRANT SELECT ON ALL TABLES IN SCHEMA ai_views TO ai_ro');
    await sequelize.query("COMMENT ON VIEW ai_views.ai_v_lead_timeline IS 'Dates come from stage_history and sent quotes. A date is empty when the lead never reached that milestone or the history was not recorded; negative gaps are shown as empty.'");
  },

  async down(queryInterface) {
    const sequelize = queryInterface.sequelize;
    for (const name of NEW_VIEWS) await sequelize.query(`DROP VIEW IF EXISTS ai_views.${name}`);
    await sequelize.query(`
      CREATE OR REPLACE VIEW ai_views.ai_v_stage_history AS
      SELECT sh.id, sh.lead_id, l.ref AS lead_ref, sh.customer_id, c.name AS customer_name,
             sh.from_stage, sh.to_stage, sh.created_at
      FROM stage_history sh
      LEFT JOIN leads l ON l.id = sh.lead_id
      LEFT JOIN customers c ON c.id = sh.customer_id`);
  },
};
