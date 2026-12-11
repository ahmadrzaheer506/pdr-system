#!/usr/bin/env node
/**
 * Phase 2 parity: ai_views numbers against the CRM dashboard functions
 * on the database in .env (plan §11 Phase 2 "done when").
 */
require('../loadEnv');
const { Client } = require('pg');
const { initDb, sequelize } = require('../db');
const reports = require('../reports');
const invoicePayments = require('../invoicePayments');

const ACTIVE = ['ENQUIRY', 'SITE_VISIT_BOOKED', 'QUOTE_PENDING', 'QUOTED', 'FOLLOW_UP'];
const FROM = new Date('2020-01-01T00:00:00.000Z');
const TO = new Date('2027-01-01T00:00:00.000Z');

function closeEnough(actual, expected, label, tolerance = 0.05) {
  const a = Number(actual);
  const e = Number(expected);
  const diff = Math.abs(a - e);
  if (!Number.isFinite(a) || diff > tolerance) {
    throw new Error(`${label}: view ${a} vs CRM ${e} (diff ${diff})`);
  }
  console.log(`ok ${label}: ${e}`);
}

async function main() {
  await initDb();
  const pipeline = await reports.pipelineValueSnapshot();
  const leads = await reports.leadVolume(FROM, TO, { includeTrend: false });
  const outcome = await reports.winLoss(FROM, TO, { includeCustomers: false });
  const quotes = await reports.quotesIssuedInRange(FROM, TO);
  const balances = await invoicePayments.balanceSummary();
  const jobs = await sequelize.query(
    `SELECT COUNT(*)::int AS count, AVG(value)::float8 AS avg
     FROM jobs WHERE created_at BETWEEN :from AND :to AND value > 0`,
    { replacements: { from: FROM, to: TO }, type: sequelize.QueryTypes.SELECT },
  );

  const [viewPipeline] = await sequelize.query(
    `SELECT COALESCE(SUM(pipeline_value), 0)::float8 AS v,
            COUNT(*) FILTER (WHERE pipeline_value > 0)::int AS c
     FROM ai_views.ai_v_enquiries
     WHERE stage IN (:stages)`,
    { replacements: { stages: ACTIVE }, type: sequelize.QueryTypes.SELECT },
  );
  closeEnough(viewPipeline.v, pipeline.pipelineValue, 'pipeline value', 0.5);
  if (Number(viewPipeline.c) !== pipeline.pipelineCount) {
    throw new Error(`pipeline count: view ${viewPipeline.c} vs CRM ${pipeline.pipelineCount}`);
  }
  console.log(`ok pipeline count: ${pipeline.pipelineCount}`);

  const [viewLeads] = await sequelize.query(
    `SELECT COUNT(*)::int AS n FROM ai_views.ai_v_enquiries
     WHERE created_at BETWEEN :from AND :to`,
    { replacements: { from: FROM, to: TO }, type: sequelize.QueryTypes.SELECT },
  );
  if (viewLeads.n !== leads.total) throw new Error(`lead volume: view ${viewLeads.n} vs CRM ${leads.total}`);
  console.log(`ok lead volume: ${leads.total}`);

  const [viewWin] = await sequelize.query(
    `SELECT
       COUNT(*) FILTER (WHERE stage = 'WON')::int AS won,
       COUNT(*) FILTER (WHERE stage = 'LOST')::int AS lost
     FROM ai_views.ai_v_enquiries
     WHERE stage IN ('WON', 'LOST') AND updated_at BETWEEN :from AND :to`,
    { replacements: { from: FROM, to: TO }, type: sequelize.QueryTypes.SELECT },
  );
  if (viewWin.won !== outcome.won || viewWin.lost !== outcome.lost) {
    throw new Error(`win/loss: view ${viewWin.won}/${viewWin.lost} vs CRM ${outcome.won}/${outcome.lost}`);
  }
  console.log(`ok win/loss: ${outcome.won} won, ${outcome.lost} lost`);

  const [viewQuotes] = await sequelize.query(
    `SELECT COUNT(*)::int AS n, COALESCE(SUM(total_inc_vat), 0)::float8 AS v
     FROM ai_views.ai_v_quotes
     WHERE status IN ('sent', 'accepted', 'declined', 'expired')
       AND COALESCE(sent_at, decided_at, updated_at) BETWEEN :from AND :to`,
    { replacements: { from: FROM, to: TO }, type: sequelize.QueryTypes.SELECT },
  );
  if (viewQuotes.n !== quotes.quotesSent) {
    throw new Error(`quotes issued count: view ${viewQuotes.n} vs CRM ${quotes.quotesSent}`);
  }
  closeEnough(viewQuotes.v, quotes.quotesValue, 'quotes issued value', 0.5);

  const [viewOutstanding] = await sequelize.query(
    `SELECT COALESCE(SUM(outstanding), 0)::float8 AS v
     FROM ai_views.ai_v_invoices WHERE in_outstanding_total`,
    { type: sequelize.QueryTypes.SELECT },
  );
  closeEnough(viewOutstanding.v, balances.outstanding, 'outstanding', 0.5);

  const [viewJobs] = await sequelize.query(
    `SELECT COUNT(*)::int AS n, AVG(value_ex_vat)::float8 AS avg
     FROM ai_views.ai_v_jobs
     WHERE created_at BETWEEN :from AND :to AND value_ex_vat > 0`,
    { replacements: { from: FROM, to: TO }, type: sequelize.QueryTypes.SELECT },
  );
  if (viewJobs.n !== Number(jobs[0].count)) {
    throw new Error(`job count: view ${viewJobs.n} vs CRM ${jobs[0].count}`);
  }
  if (jobs[0].count) closeEnough(viewJobs.avg, jobs[0].avg, 'average job value', 0.05);

  const jobCols = await sequelize.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'ai_views' AND table_name = 'ai_v_jobs'`,
    { type: sequelize.QueryTypes.SELECT },
  );
  if (jobCols.some((c) => c.column_name === 'labour_cost')) {
    throw new Error('ai_v_jobs must not include labour_cost; it lives on ai_v_job_costing');
  }
  const secretCols = await sequelize.query(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'ai_views'
       AND (column_name ILIKE '%password%' OR column_name ILIKE 'qbo%' OR column_name = 'payload')`,
    { type: sequelize.QueryTypes.SELECT },
  );
  if (secretCols.length) {
    throw new Error(`secret columns exposed: ${JSON.stringify(secretCols)}`);
  }

  const roPassword = process.env.AI_RO_PASSWORD;
  if (!roPassword) throw new Error('AI_RO_PASSWORD is not set');
  const url = new URL(process.env.DATABASE_URL);
  const ro = new Client({
    host: url.hostname,
    port: url.port || 5432,
    database: url.pathname.replace(/^\//, ''),
    user: 'ai_ro',
    password: roPassword,
  });
  await ro.connect();
  const probe = await ro.query('SELECT COUNT(*)::int AS n FROM ai_views.ai_v_enquiries');
  console.log(`ok ai_ro can read ai_v_enquiries (${probe.rows[0].n} rows)`);
  let blocked = false;
  try {
    await ro.query('SELECT COUNT(*) FROM public.customers');
  } catch (err) {
    blocked = /permission denied/i.test(String(err.message));
  }
  await ro.end();
  if (!blocked) throw new Error('ai_ro must not read public.customers');
  console.log('ok ai_ro cannot read public.customers');

  await sequelize.close();
  console.log('phase 2 parity passed');
}

main().catch(async (err) => {
  console.error(err.message || err);
  try { await sequelize.close(); } catch { /* already closed */ }
  process.exit(1);
});
