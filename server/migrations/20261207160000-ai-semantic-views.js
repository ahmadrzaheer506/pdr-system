'use strict';

/**
 * Phase 2 semantic views (plan §3.5). CRM-owned, schema ai_views.
 * Definitions match pipelineFilters.LEAD_PIPELINE_VALUE_SQL, invoicePayments.CHARGE_SQL,
 * and reports.js (lead volume, win/loss, quotes issued).
 * Secrets and qbo_* columns are omitted. Cost figures live only on
 * ai_v_job_costing, ai_v_timesheet_costs and ai_v_staff_costs.
 * Role filtering is the tool layer's job. These views are role-neutral.
 */

const VIEWS = [
  `CREATE OR REPLACE VIEW ai_views.ai_v_customers AS
   SELECT
     c.id,
     c.name,
     c.customer_type,
     c.company_name,
     c.source,
     c.owner_id,
     u.name AS owner_name,
     c.stage AS denormalised_stage,
     c.lost_reason,
     c.created_at,
     c.updated_at,
     (SELECT p.value FROM customer_phones p WHERE p.customer_id = c.id AND p.is_primary ORDER BY p.id LIMIT 1) AS primary_phone,
     (SELECT e.value FROM customer_emails e WHERE e.customer_id = c.id AND e.is_primary ORDER BY e.id LIMIT 1) AS primary_email,
     (SELECT s.address FROM customer_sites s WHERE s.customer_id = c.id AND s.is_primary ORDER BY s.id LIMIT 1) AS primary_address,
     (SELECT s.postcode FROM customer_sites s WHERE s.customer_id = c.id AND s.is_primary ORDER BY s.id LIMIT 1) AS primary_postcode,
     (SELECT COUNT(*) FROM leads l WHERE l.customer_id = c.id)::int AS lead_count,
     (SELECT COUNT(*) FROM leads l WHERE l.customer_id = c.id AND l.stage NOT IN ('LOST', 'PAID'))::int AS open_lead_count,
     (SELECT l.stage FROM leads l WHERE l.customer_id = c.id ORDER BY l.updated_at DESC NULLS LAST, l.id DESC LIMIT 1) AS latest_stage,
     COALESCE((SELECT SUM(j.value) FROM jobs j WHERE j.customer_id = c.id), 0)::numeric(12,2) AS lifetime_won_value_ex_vat
   FROM customers c
   LEFT JOIN users u ON u.id = c.owner_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_enquiries AS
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
     (l.status = 'NEW') AS needs_review,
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
     l.updated_at
   FROM leads l
   JOIN customers c ON c.id = l.customer_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_visits AS
   SELECT
     a.id,
     a.customer_id,
     c.name AS customer_name,
     a.lead_id,
     l.ref AS lead_ref,
     a.visit_type,
     a.status,
     a.title,
     a.start,
     a."end",
     a.address,
     (a.start < now()) AS is_past,
     ((a.start AT TIME ZONE 'Europe/London')::date = (now() AT TIME ZONE 'Europe/London')::date) AS is_today,
     (SELECT string_agg(u.name, ', ' ORDER BY u.name)
      FROM appointment_assignees aa
      JOIN users u ON u.id = aa.user_id
      WHERE aa.appointment_id = a.id) AS assignees,
     a.created_at
   FROM appointments a
   JOIN customers c ON c.id = a.customer_id
   LEFT JOIN leads l ON l.id = a.lead_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_quotes AS
   SELECT
     q.id,
     q.ref,
     q.lead_id,
     l.ref AS lead_ref,
     q.customer_id,
     c.name AS customer_name,
     q.title,
     q.status,
     q.subtotal::numeric(12,2) AS subtotal_ex_vat,
     q.vat_amount::numeric(12,2) AS vat_amount,
     q.total::numeric(12,2) AS total_inc_vat,
     (q.status = 'accepted') AS is_sold,
     (q.status = 'sent') AS is_open,
     q.sent_at,
     CASE WHEN q.sent_at IS NULL THEN NULL
       ELSE ((now() AT TIME ZONE 'Europe/London')::date - (q.sent_at AT TIME ZONE 'Europe/London')::date)::int
     END AS days_since_sent,
     q.valid_until,
     (q.status = 'sent' AND q.valid_until IS NOT NULL
       AND q.valid_until >= (now() AT TIME ZONE 'Europe/London')::date
       AND q.valid_until <= (now() AT TIME ZONE 'Europe/London')::date + 7) AS is_expiring_soon,
     CASE WHEN jsonb_typeof(q.items) = 'array' THEN jsonb_array_length(q.items) ELSE 0 END AS line_count,
     q.vat_treatment,
     q.duration_estimate,
     q.created_at,
     q.updated_at,
     q.decided_at
   FROM quotes q
   JOIN customers c ON c.id = q.customer_id
   LEFT JOIN leads l ON l.id = q.lead_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_quote_lines AS
   SELECT
     q.id AS quote_id,
     q.ref AS quote_ref,
     q.customer_id,
     q.lead_id,
     elem->>'catalogue_id' AS catalogue_id,
     elem->>'description' AS description,
     CASE WHEN elem->>'qty' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (elem->>'qty')::numeric ELSE NULL END AS qty,
     NULLIF(elem->>'unit', '') AS unit,
     CASE WHEN elem->>'unit_price' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (elem->>'unit_price')::numeric(12,2) ELSE NULL END AS unit_price,
     CASE
       WHEN elem->>'qty' ~ '^-?[0-9]+(\\.[0-9]+)?$' AND elem->>'unit_price' ~ '^-?[0-9]+(\\.[0-9]+)?$'
       THEN round(((elem->>'qty')::numeric * (elem->>'unit_price')::numeric), 2)
       ELSE NULL
     END AS line_total,
     elem->>'kind' AS kind,
     elem->>'vat_code' AS vat_code
   FROM quotes q
   CROSS JOIN LATERAL jsonb_array_elements(
     CASE WHEN jsonb_typeof(q.items) = 'array' THEN q.items ELSE '[]'::jsonb END
   ) AS elem`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_jobs AS
   SELECT
     j.id,
     j.customer_id,
     c.name AS customer_name,
     j.lead_id,
     l.ref AS lead_ref,
     j.quote_id,
     q.ref AS quote_ref,
     j.title,
     j.status,
     CASE j.status
       WHEN 'PENDING' THEN 'Unscheduled'
       WHEN 'SCHEDULED' THEN 'Scheduled'
       WHEN 'IN_PROGRESS' THEN 'In Progress'
       WHEN 'COMPLETED' THEN 'Completed'
       WHEN 'INVOICED' THEN 'Invoiced'
       WHEN 'PAID' THEN 'Paid'
       ELSE j.status
     END AS status_label,
     j.job_type_id,
     jt.name AS job_type,
     j.needs_driver,
     j.priority,
     j.value::numeric(12,2) AS value_ex_vat,
     j.start_date,
     j.end_date,
     (j.status = 'PENDING' AND j.start_date IS NOT NULL AND j.start_date < (now() AT TIME ZONE 'Europe/London')::date) AS is_overdue_to_start,
     (SELECT i.ref FROM invoices i WHERE i.job_id = j.id ORDER BY i.id DESC LIMIT 1) AS invoice_ref,
     (SELECT string_agg(DISTINCT u.name, ', ' ORDER BY u.name)
      FROM job_day_assignments d
      JOIN users u ON u.id = d.user_id
      WHERE d.job_id = j.id) AS crew_names,
     j.address,
     j.created_at,
     j.updated_at
   FROM jobs j
   JOIN customers c ON c.id = j.customer_id
   LEFT JOIN leads l ON l.id = j.lead_id
   LEFT JOIN quotes q ON q.id = j.quote_id
   LEFT JOIN job_types jt ON jt.id = j.job_type_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_job_days AS
   SELECT
     d.id,
     d.job_id,
     j.title AS job_title,
     j.status AS job_status,
     d.work_date,
     d.user_id,
     u.name AS staff_name,
     j.customer_id,
     c.name AS customer_name,
     j.address
   FROM job_day_assignments d
   JOIN jobs j ON j.id = d.job_id
   JOIN users u ON u.id = d.user_id
   JOIN customers c ON c.id = j.customer_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_job_costing AS
   SELECT
     j.id AS job_id,
     COALESCE(SUM(t.worked_minutes), 0)::numeric / 60 AS hours,
     COALESCE(SUM(t.labour_cost), 0)::numeric(12,2) AS labour_cost
   FROM jobs j
   LEFT JOIN timesheets t ON t.job_id = j.id AND t.status IN ('approved', 'completed')
   GROUP BY j.id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_invoices AS
   SELECT
     i.id,
     i.ref,
     i.customer_id,
     c.name AS customer_name,
     i.job_id,
     i.status,
     i.issue_date,
     i.due_date,
     i.total::numeric(12,2) AS total_inc_vat,
     i.due_now::numeric(12,2) AS due_now,
     i.amount_paid::numeric(12,2) AS amount_paid,
     GREATEST(
       CASE WHEN COALESCE(i.due_now, 0) > 0 THEN i.due_now ELSE 0 END,
       COALESCE(i.total, 0),
       COALESCE(j.value, 0)
     )::numeric(12,2) AS charge_amount,
     GREATEST(
       GREATEST(
         CASE WHEN COALESCE(i.due_now, 0) > 0 THEN i.due_now ELSE 0 END,
         COALESCE(i.total, 0),
         COALESCE(j.value, 0)
       ) - COALESCE(i.amount_paid, 0),
       0
     )::numeric(12,2) AS outstanding,
     (i.status = 'overdue' OR (i.status IN ('sent', 'part_paid') AND i.due_date < (now() AT TIME ZONE 'Europe/London')::date)) AS is_overdue,
     CASE
       WHEN i.due_date IS NOT NULL AND (
         i.status = 'overdue' OR (i.status IN ('sent', 'part_paid') AND i.due_date < (now() AT TIME ZONE 'Europe/London')::date)
       )
       THEN ((now() AT TIME ZONE 'Europe/London')::date - i.due_date)::int
       ELSE 0
     END AS days_overdue,
     (SELECT COUNT(*) FROM invoice_payments p WHERE p.invoice_id = i.id)::int AS payment_count,
     (i.status IN ('draft', 'sent', 'part_paid', 'overdue')) AS in_outstanding_total,
     i.created_at
   FROM invoices i
   JOIN customers c ON c.id = i.customer_id
   LEFT JOIN jobs j ON j.id = i.job_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_payments AS
   SELECT
     p.id,
     p.invoice_id,
     i.ref AS invoice_ref,
     i.customer_id,
     c.name AS customer_name,
     p.amount::numeric(12,2) AS amount,
     p.paid_at,
     p.source,
     p.created_at
   FROM invoice_payments p
   JOIN invoices i ON i.id = p.invoice_id
   JOIN customers c ON c.id = i.customer_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_tasks AS
   SELECT
     t.id,
     t.type,
     t.title,
     t.status,
     t.priority,
     t.due_date,
     (t.status = 'open' AND t.due_date IS NOT NULL AND t.due_date < (now() AT TIME ZONE 'Europe/London')::date) AS is_overdue,
     t.entity_type,
     t.entity_id,
     CASE t.entity_type
       WHEN 'lead' THEN (SELECT l.ref FROM leads l WHERE l.id = t.entity_id)
       WHEN 'quote' THEN (SELECT q.ref FROM quotes q WHERE q.id = t.entity_id)
       WHEN 'invoice' THEN (SELECT i.ref FROM invoices i WHERE i.id = t.entity_id)
       WHEN 'job' THEN (SELECT j.title FROM jobs j WHERE j.id = t.entity_id)
       WHEN 'customer' THEN (SELECT c.name FROM customers c WHERE c.id = t.entity_id)
       ELSE NULL
     END AS entity_ref,
     CASE t.entity_type
       WHEN 'lead' THEN (SELECT c.name FROM leads l JOIN customers c ON c.id = l.customer_id WHERE l.id = t.entity_id)
       WHEN 'quote' THEN (SELECT c.name FROM quotes q JOIN customers c ON c.id = q.customer_id WHERE q.id = t.entity_id)
       WHEN 'invoice' THEN (SELECT c.name FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.id = t.entity_id)
       WHEN 'job' THEN (SELECT c.name FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.id = t.entity_id)
       WHEN 'customer' THEN (SELECT c.name FROM customers c WHERE c.id = t.entity_id)
       ELSE NULL
     END AS entity_label,
     (SELECT string_agg(u.name, ', ' ORDER BY u.name)
      FROM (
        SELECT ta.user_id FROM task_assignees ta WHERE ta.task_id = t.id
        UNION
        SELECT t.assignee_id WHERE t.assignee_id IS NOT NULL
      ) ids
      JOIN users u ON u.id = ids.user_id) AS assignee_names,
     t.created_at
   FROM tasks t`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_messages AS
   SELECT
     'crm:' || m.id::text AS message_key,
     'crm' AS store,
     m.channel,
     m.direction,
     m.customer_id,
     c.name AS customer_name,
     m.body,
     m.status,
     m.created_at
   FROM messages m
   LEFT JOIN customers c ON c.id = m.customer_id
   UNION ALL
   SELECT
     'whatsapp:' || w.id::text,
     'whatsapp',
     t.channel,
     w.direction,
     t.customer_id,
     COALESCE(c.name, t.display_name),
     w.body,
     w.status,
     w.created_at
   FROM whatsapp_messages w
   JOIN whatsapp_threads t ON t.id = w.thread_id
   LEFT JOIN customers c ON c.id = t.customer_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_staff AS
   SELECT
     u.id,
     u.name,
     u.email,
     u.phone,
     u.role,
     u.is_driver,
     u.active,
     u.financials_restricted,
     u.holiday_allowance,
     (SELECT string_agg(s.name || ' (' || (elem.value->>'level') || ')', ', ' ORDER BY s.name)
      FROM jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(COALESCE(u.skills::jsonb, '[]'::jsonb)) = 'array' THEN COALESCE(u.skills::jsonb, '[]'::jsonb)
          ELSE '[]'::jsonb
        END
      ) AS elem(value)
      JOIN skills s ON s.id = CASE WHEN elem.value->>'skill_id' ~ '^[0-9]+$' THEN (elem.value->>'skill_id')::int ELSE NULL END
     ) AS skills_named,
     (COALESCE(u.holiday_allowance, 0) - COALESCE((
        SELECT SUM(h.days) FROM holiday_requests h
        WHERE h.user_id = u.id
          AND h.status IN ('pending', 'approved')
          AND EXTRACT(YEAR FROM h.start_date) = EXTRACT(YEAR FROM (now() AT TIME ZONE 'Europe/London'))
      ), 0))::numeric(8,2) AS holiday_remaining
   FROM users u`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_staff_costs AS
   SELECT u.id AS user_id, u.name, u.hourly_cost::numeric(12,2) AS hourly_cost, u.cis_status
   FROM users u`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_holidays AS
   SELECT
     h.id,
     h.user_id,
     u.name AS staff_name,
     h.start_date,
     h.end_date,
     h.days::numeric(6,2) AS days,
     h.status,
     h.reason,
     h.created_at
   FROM holiday_requests h
   JOIN users u ON u.id = h.user_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_timesheets AS
   SELECT
     t.id,
     t.user_id,
     u.name AS staff_name,
     t.job_id,
     j.title AS job_title,
     t.work_date,
     t.status,
     (COALESCE(t.worked_minutes, 0)::numeric / 60) AS hours,
     t.location_flag AS flag,
     t.created_at
   FROM timesheets t
   JOIN users u ON u.id = t.user_id
   LEFT JOIN jobs j ON j.id = t.job_id`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_timesheet_costs AS
   SELECT t.id AS timesheet_id, t.user_id, t.job_id, t.cost_rate::numeric(12,2) AS cost_rate, t.labour_cost::numeric(12,2) AS labour_cost
   FROM timesheets t`,

  `CREATE OR REPLACE VIEW ai_views.ai_v_pipeline_daily AS
   SELECT
     (l.created_at AT TIME ZONE 'Europe/London')::date AS day,
     l.stage,
     COUNT(*)::int AS lead_count,
     COALESCE(SUM(v.pipeline_value), 0)::numeric(12,2) AS pipeline_value
   FROM leads l
   JOIN ai_views.ai_v_enquiries v ON v.id = l.id
   GROUP BY 1, 2`,
];

const VIEW_NAMES = [
  'ai_v_pipeline_daily',
  'ai_v_timesheet_costs',
  'ai_v_timesheets',
  'ai_v_holidays',
  'ai_v_staff_costs',
  'ai_v_staff',
  'ai_v_messages',
  'ai_v_tasks',
  'ai_v_payments',
  'ai_v_invoices',
  'ai_v_job_costing',
  'ai_v_job_days',
  'ai_v_jobs',
  'ai_v_quote_lines',
  'ai_v_quotes',
  'ai_v_visits',
  'ai_v_enquiries',
  'ai_v_customers',
];

module.exports = {
  async up(queryInterface) {
    const sequelize = queryInterface.sequelize;
    for (const sql of VIEWS) {
      await sequelize.query(sql);
    }
    await sequelize.query('GRANT SELECT ON ALL TABLES IN SCHEMA ai_views TO ai_ro');
    await sequelize.query('COMMENT ON VIEW ai_views.ai_v_enquiries IS \'pipeline_value matches LEAD_PIPELINE_VALUE_SQL (job value, else accepted quote total, else latest sent or draft quote total). Mixed VAT basis.\'');
    await sequelize.query('COMMENT ON VIEW ai_views.ai_v_invoices IS \'charge_amount and outstanding match invoicePayments.CHARGE_SQL. Dashboard outstanding sums rows with in_outstanding_total.\'');
    await sequelize.query('COMMENT ON VIEW ai_views.ai_v_job_costing IS \'Director-only. Labour cost from approved or completed timesheets. Not on ai_v_jobs.\'');
  },

  async down(queryInterface) {
    const sequelize = queryInterface.sequelize;
    for (const name of VIEW_NAMES) {
      await sequelize.query(`DROP VIEW IF EXISTS ai_views.${name}`);
    }
  },
};
