'use strict';

/**
 * Phase 6: Need Manual Action on leads, AI attribution, enquiry view columns,
 * thread and catalogue views for the assistant, and a unique inbound wa_id.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const ENQUIRY_VIEW = `
CREATE OR REPLACE VIEW ai_views.ai_v_enquiries AS
SELECT
  l.id,
  l.ref,
  l.customer_id,
  c.name AS customer_name,
  l.stage,
  CASE l.stage
    WHEN 'ENQUIRY' THEN 'Enquiry'
    WHEN 'SITE_VISIT_BOOKED' THEN 'Site Visit Booked'
    WHEN 'QUOTE_PENDING' THEN 'Quote Pending'
    WHEN 'QUOTED' THEN 'Quoted'
    WHEN 'FOLLOW_UP' THEN 'Follow-Up'
    WHEN 'WON' THEN 'Won'
    WHEN 'LOST' THEN 'Lost'
    WHEN 'UNSCHEDULED' THEN 'Unscheduled'
    WHEN 'SCHEDULED' THEN 'Scheduled'
    WHEN 'IN_PROGRESS' THEN 'In Progress'
    WHEN 'COMPLETED' THEN 'Completed'
    WHEN 'INVOICED' THEN 'Invoiced'
    WHEN 'PAID' THEN 'Paid'
    ELSE l.stage
  END AS stage_label,
  l.status,
  l.source,
  l.subject,
  l.message,
  l.next_action,
  l.lost_reason,
  l.meta->>'service' AS service,
  l.meta->>'urgency' AS urgency,
  l.meta->>'property_type' AS property_type,
  l.meta->>'roof_type' AS roof_type,
  l.meta->>'heard_from' AS heard_from,
  (l.meta->>'urgency' = 'Emergency') AS is_emergency,
  (l.status = 'NEW' OR COALESCE(l.needs_manual_action, false)) AS needs_review,
  (l.stage IN ('ENQUIRY', 'SITE_VISIT_BOOKED', 'QUOTE_PENDING', 'QUOTED', 'FOLLOW_UP')) AS in_pipeline,
  ((now() AT TIME ZONE 'Europe/London')::date - (l.created_at AT TIME ZONE 'Europe/London')::date)::int AS age_days,
  (
    (now() AT TIME ZONE 'Europe/London')::date
    - (COALESCE(
         (SELECT MAX(sh.created_at) FROM stage_history sh WHERE sh.lead_id = l.id),
         l.updated_at,
         l.created_at
       ) AT TIME ZONE 'Europe/London')::date
  )::int AS days_in_stage,
  (l.stage NOT IN ('LOST', 'PAID') AND l.updated_at < now() - interval '7 days') AS is_stalled,
  COALESCE((
    SELECT j.value FROM jobs j
    WHERE j.lead_id = l.id AND j.value IS NOT NULL
    ORDER BY j.id DESC LIMIT 1
  ), (
    SELECT q.total FROM quotes q
    WHERE q.lead_id = l.id AND q.status = 'accepted'
    ORDER BY q.id DESC LIMIT 1
  ), (
    SELECT q.total FROM quotes q
    WHERE q.lead_id = l.id AND q.status IN ('sent', 'draft')
    ORDER BY q.id DESC LIMIT 1
  ), 0)::numeric(12,2) AS pipeline_value,
  l.created_at,
  l.updated_at,
  l.needs_manual_action,
  l.manual_action_reasons,
  l.ai_summary,
  l.ai_created
FROM leads l
JOIN customers c ON c.id = l.customer_id`;

module.exports = {
  async up(queryInterface) {
    const sequelize = queryInterface.sequelize;
    await sequelize.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS needs_manual_action boolean NOT NULL DEFAULT false');
    await sequelize.query("ALTER TABLE leads ADD COLUMN IF NOT EXISTS manual_action_reasons jsonb NOT NULL DEFAULT '[]'::jsonb");
    await sequelize.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_summary text');
    await sequelize.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_created boolean NOT NULL DEFAULT false');
    await sequelize.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_source_key text');
    await sequelize.query('CREATE INDEX IF NOT EXISTS leads_needs_manual_action_idx ON leads (needs_manual_action) WHERE needs_manual_action');
    await sequelize.query('CREATE UNIQUE INDEX IF NOT EXISTS leads_ai_source_key_idx ON leads (ai_source_key) WHERE ai_source_key IS NOT NULL');
    await sequelize.query('ALTER TABLE quotes ADD COLUMN IF NOT EXISTS ai_created boolean NOT NULL DEFAULT false');
    await sequelize.query('ALTER TABLE quotes ADD COLUMN IF NOT EXISTS ai_source_key text');
    await sequelize.query('CREATE UNIQUE INDEX IF NOT EXISTS quotes_ai_source_key_idx ON quotes (ai_source_key) WHERE ai_source_key IS NOT NULL');
    await sequelize.query('ALTER TABLE customers ADD COLUMN IF NOT EXISTS ai_created boolean NOT NULL DEFAULT false');
    await sequelize.query(ENQUIRY_VIEW);
    await sequelize.query(`
      CREATE OR REPLACE VIEW ai_views.ai_v_thread_messages AS
      SELECT m.id, m.thread_id, t.channel, t.phone, t.display_name, m.direction, m.body,
        m.meta->>'type' AS message_type, m.meta->>'wa_id' AS wa_id, m.meta->>'transcript' AS transcript,
        COALESCE(m.meta->>'transcript_error', '') <> '' AS transcript_failed, m.created_at
      FROM whatsapp_messages m
      JOIN whatsapp_threads t ON t.id = m.thread_id
    `);
    await sequelize.query(`
      CREATE OR REPLACE VIEW ai_views.ai_v_catalogue AS
      SELECT id, description, unit, unit_price::numeric(12,2) AS unit_price, vat_code, kind
      FROM catalogue_items
    `);
    await sequelize.query('GRANT SELECT ON ai_views.ai_v_enquiries, ai_views.ai_v_thread_messages, ai_views.ai_v_catalogue TO ai_ro');
    const [dups] = await sequelize.query(`
      SELECT 1 FROM whatsapp_messages
      WHERE direction = 'in' AND COALESCE(meta->>'wa_id', '') <> ''
      GROUP BY meta->>'wa_id' HAVING COUNT(*) > 1 LIMIT 1
    `);
    if (!dups.length) {
      await sequelize.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_inbound_wa_id
        ON whatsapp_messages ((meta->>'wa_id'))
        WHERE direction = 'in' AND COALESCE(meta->>'wa_id', '') <> ''
      `);
    } else {
      console.warn('[ai] skipped unique wa_id index because duplicate inbound ids already exist');
    }
    const hash = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);
    await sequelize.query(
      `INSERT INTO users (name, email, password_hash, role, financials_restricted, active, created_at)
       SELECT 'AI Assistant', 'ai-assistant@internal.local', :hash, 'OFFICE', true, true, now()
       WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = 'ai-assistant@internal.local')`,
      { replacements: { hash } },
    );
    await sequelize.query(`INSERT INTO settings (key, value) VALUES ('ai_enquiry_automation', '"shadow"'::jsonb) ON CONFLICT (key) DO NOTHING`);
    await sequelize.query(`INSERT INTO settings (key, value) VALUES ('ai_sender_blocklist', '[]'::jsonb) ON CONFLICT (key) DO NOTHING`);
  },

  async down(queryInterface) {
    const sequelize = queryInterface.sequelize;
    await sequelize.query('DROP VIEW IF EXISTS ai_views.ai_v_enquiries');
    await sequelize.query('DROP INDEX IF EXISTS whatsapp_messages_inbound_wa_id');
    await sequelize.query('DROP VIEW IF EXISTS ai_views.ai_v_thread_messages');
    await sequelize.query('DROP VIEW IF EXISTS ai_views.ai_v_catalogue');
    await sequelize.query('DROP INDEX IF EXISTS leads_needs_manual_action_idx');
    await sequelize.query('DROP INDEX IF EXISTS leads_ai_source_key_idx');
    await sequelize.query('DROP INDEX IF EXISTS quotes_ai_source_key_idx');
    await sequelize.query('ALTER TABLE leads DROP COLUMN IF EXISTS ai_source_key');
    await sequelize.query('ALTER TABLE leads DROP COLUMN IF EXISTS ai_created');
    await sequelize.query('ALTER TABLE leads DROP COLUMN IF EXISTS ai_summary');
    await sequelize.query('ALTER TABLE leads DROP COLUMN IF EXISTS manual_action_reasons');
    await sequelize.query('ALTER TABLE leads DROP COLUMN IF EXISTS needs_manual_action');
    await sequelize.query('ALTER TABLE quotes DROP COLUMN IF EXISTS ai_source_key');
    await sequelize.query('ALTER TABLE quotes DROP COLUMN IF EXISTS ai_created');
    await sequelize.query('ALTER TABLE customers DROP COLUMN IF EXISTS ai_created');
  },
};
