/**
 * Repair leads already sitting in Invoiced / Paid without the matching
 * invoice (and payment). Used by the one-off CLI — not by live stage moves.
 */
const { Op } = require('sequelize');
const { Lead, Customer, Job, Quote, Invoice } = require('./models');
const invoiceFromJob = require('./invoiceFromJob');
const invoicePayments = require('./invoicePayments');
const jobLifecycle = require('./jobLifecycle');
const { canAdvanceJobStatus } = require('./jobStatus');
const { jobValueFromQuote } = require('./quoteExtras');
const { plain } = require('./db');

const TARGET_STAGES = Object.freeze(['INVOICED', 'PAID']);
const DEAD_QUOTE = new Set(['superseded', 'declined', 'archived']);

function pickLiveQuote(quotes) {
  const live = (quotes || []).filter((q) => q && !DEAD_QUOTE.has(q.status));
  return live.find((q) => q.status === 'accepted') || live[0] || null;
}

function invoiceIsPaid(invoice, job) {
  if (!invoice) return false;
  const billed = invoicePayments.chargeAmount({
    ...plain(invoice),
    job_value: job?.value,
  });
  if (invoice.status === 'paid' && billed > 0 && Number(invoice.amount_paid || 0) >= billed) {
    return true;
  }
  return invoice.status === 'paid' && invoicePayments.outstanding({
    ...plain(invoice),
    job_value: job?.value,
  }) <= 0;
}

async function loadLeadWork(lead) {
  const [jobs, quotes, customer] = await Promise.all([
    Job.findAll({ where: { lead_id: lead.id }, order: [['id', 'ASC']] }),
    Quote.findAll({ where: { lead_id: lead.id }, order: [['id', 'DESC']] }),
    Customer.findByPk(lead.customer_id),
  ]);
  return { jobs, quotes, customer };
}

async function ensureJobForLead(lead, { jobs, quotes, customer }, { dryRun }) {
  if (jobs.length) return { jobs, createdJob: false };
  const quote = pickLiveQuote(quotes);
  if (!quote || !customer) {
    return { jobs: [], createdJob: false, skip: 'no_job_or_quote' };
  }
  if (dryRun) {
    return { jobs: [{ id: null, title: quote.title, value: jobValueFromQuote(quote), quote_id: quote.id, customer_id: customer.id, lead_id: lead.id, status: 'PENDING' }], createdJob: true };
  }
  const job = await Job.create({
    customer_id: customer.id,
    lead_id: lead.id,
    quote_id: quote.id,
    title: quote.title || `Job for ${lead.ref || `lead ${lead.id}`}`,
    description: quote.notes || null,
    address: customer.address || null,
    status: 'PENDING',
    value: jobValueFromQuote(quote),
    required_skills: [],
    site_id: quote.site_id || null,
    phone_id: quote.phone_id || null,
    email_id: quote.email_id || null,
  });
  return { jobs: [job], createdJob: true };
}

async function ensureInvoiceForJob(job, customer, { dryRun }) {
  const existing = await invoiceFromJob.invoiceIdForJob(job.id);
  if (existing) {
    const invoice = await Invoice.findByPk(existing.id);
    return { invoice, created: false };
  }
  if (dryRun) return { invoice: null, created: true, dry: true };
  const made = await invoiceFromJob.createDraftForJob(job, { customer });
  if (made.error || !made.id) {
    return { invoice: null, created: false, error: made.error || 'could_not_create_invoice' };
  }
  const invoice = made.created || await Invoice.findByPk(made.id);
  return { invoice, created: !made.existing, ref: made.ref };
}

async function ensureJobStage(job, target, { dryRun }) {
  if (!job?.id || job.status === target) return false;
  if (!canAdvanceJobStatus(job.status, target)) return false;
  if (dryRun) return true;
  await job.update({
    status: target,
    completed_at: job.completed_at || new Date(),
  });
  return true;
}

/**
 * One lead: create missing invoices; on Paid also record full payment.
 */
async function backfillLead(lead, { dryRun = false } = {}) {
  const work = await loadLeadWork(lead);
  const ensured = await ensureJobForLead(lead, work, { dryRun });
  if (ensured.skip) {
    return { leadId: lead.id, ref: lead.ref, stage: lead.stage, skipped: ensured.skip, actions: [] };
  }
  const actions = [];
  if (ensured.createdJob) actions.push({ kind: 'create_job', dry: dryRun });
  const customer = work.customer;
  const pay = lead.stage === 'PAID';
  const jobTarget = pay ? 'PAID' : 'INVOICED';

  for (const job of ensured.jobs) {
    if (!job.id && dryRun) {
      actions.push({ kind: 'create_invoice', dry: true });
      if (pay) actions.push({ kind: 'record_payment', dry: true });
      continue;
    }
    const inv = await ensureInvoiceForJob(job, customer, { dryRun });
    if (inv.error) {
      actions.push({ kind: 'error', jobId: job.id, error: inv.error });
      continue;
    }
    if (inv.created) actions.push({ kind: 'create_invoice', jobId: job.id, invoiceId: inv.invoice?.id, ref: inv.ref, dry: dryRun });
    if (pay) {
      if (dryRun) {
        if (!inv.invoice || !invoiceIsPaid(inv.invoice, job)) {
          actions.push({ kind: 'record_payment', jobId: job.id, invoiceId: inv.invoice?.id, dry: true });
        }
      } else if (inv.invoice && !invoiceIsPaid(inv.invoice, job)) {
        await jobLifecycle.settleInvoicePaid(inv.invoice, job, null);
        actions.push({ kind: 'record_payment', jobId: job.id, invoiceId: inv.invoice.id });
      }
    }
    if (!dryRun && job.id) {
      const moved = await ensureJobStage(job, jobTarget, { dryRun });
      if (moved) actions.push({ kind: 'job_status', jobId: job.id, status: jobTarget });
    } else if (dryRun && job.status !== jobTarget && canAdvanceJobStatus(job.status, jobTarget)) {
      actions.push({ kind: 'job_status', jobId: job.id, status: jobTarget, dry: true });
    }
  }

  return {
    leadId: lead.id,
    ref: lead.ref,
    stage: lead.stage,
    skipped: null,
    actions,
  };
}

async function backfillAll({ dryRun = false } = {}) {
  const leads = await Lead.findAll({
    where: { stage: { [Op.in]: TARGET_STAGES } },
    order: [['id', 'ASC']],
  });
  const results = [];
  for (const lead of leads) {
    results.push(await backfillLead(lead, { dryRun }));
  }
  return { count: leads.length, results };
}

module.exports = {
  TARGET_STAGES,
  pickLiveQuote,
  invoiceIsPaid,
  backfillLead,
  backfillAll,
};
