/**
 * Keep job status, invoices, and the Unscheduled queue in step when office
 * mark a job or pipeline column as completed / invoiced / paid.
 */
const { Op } = require('sequelize');
const { Job, Invoice, Customer } = require('./models');
const { canAdvanceJobStatus } = require('./jobStatus');
const invoiceFromJob = require('./invoiceFromJob');
const invoicePayments = require('./invoicePayments');
const { todayStr, plain } = require('./db');
const { setStage, resolveLeadForCustomer } = require('./services/pipeline');
const { resolveRule } = require('./services/taskEngine');

const DONE_STATUSES = Object.freeze(['COMPLETED', 'INVOICED', 'PAID']);
const STAGE_TO_JOB = Object.freeze({
  COMPLETED: 'COMPLETED',
  INVOICED: 'INVOICED',
  PAID: 'PAID',
});

function invoiceForJob(jobId) {
  return Invoice.findOne({ where: { job_id: jobId } });
}

/**
 * Scheduler queue: every undated (PENDING) job, minus any that already have
 * an invoice. Matches the Jobs table Unscheduled list. Pipeline stage can
 * still be Won or Unscheduled; placing dates promotes either to Scheduled.
 */
async function unscheduledWhere() {
  const billed = await Invoice.findAll({
    attributes: ['job_id'],
    where: { job_id: { [Op.ne]: null } },
    raw: true,
  });
  const taken = [...new Set(billed.map((row) => Number(row.job_id)).filter(Boolean))];
  const where = { status: 'PENDING' };
  if (taken.length) where.id = { [Op.notIn]: taken };
  return where;
}

async function settleInvoicePaid(invoice, job, userId) {
  if (!invoice) return;
  const billed = invoicePayments.chargeAmount({
    ...plain(invoice),
    job_value: job?.value,
  });
  if (invoice.status === 'paid' && Number(invoice.amount_paid || 0) >= billed && billed > 0) {
    return;
  }
  const paySource = {
    ...plain(invoice),
    status: invoice.status === 'paid' ? 'sent' : invoice.status,
    due_now: Number(invoice.due_now) > 0 ? invoice.due_now : billed,
    total: Number(invoice.total) > 0 ? invoice.total : billed,
    job_value: job?.value,
    amount_paid: invoice.amount_paid,
    id: invoice.id,
  };
  if (invoicePayments.outstanding(paySource) > 0 && invoicePayments.canRecordPayment(paySource.status)) {
    const applied = await invoicePayments.recordPayment(paySource, {
      note: 'Marked paid',
    }, { userId, today: todayStr() });
    if (!applied.error) {
      await invoice.update(applied.cols);
    }
  } else {
    await invoice.update({
      status: 'paid',
      amount_paid: billed,
      paid_at: invoice.paid_at || new Date(),
    });
  }
  await resolveRule(`chase_payment:invoice:${invoice.id}`);
}

async function settleJobAsPaid(job, userId) {
  let invoice = await invoiceForJob(job.id);
  if (!invoice && (Number(job.value) > 0 || job.quote_id)) {
    const customer = await Customer.findByPk(job.customer_id);
    const made = await invoiceFromJob.createDraftForJob(job, { customer });
    if (made.id) invoice = await Invoice.findByPk(made.id);
  }
  await settleInvoicePaid(invoice, job, userId);
  if (job.status !== 'PAID') {
    await job.update({ status: 'PAID', completed_at: job.completed_at || new Date() });
  }
  const lead = await resolveLeadForCustomer(job.customer_id, job.lead_id).catch(() => null);
  const stage = lead?.stage;
  if (stage && stage !== 'PAID' && stage !== 'LOST') {
    await setStage(job.customer_id, 'PAID', userId, `Job "${job.title}" paid`, { leadId: lead?.id || job.lead_id });
  }
}

/**
 * After the job stepper moves forward: paid jobs raise/settle an invoice so
 * totals and Unscheduled stay in sync.
 */
async function onJobStatusAdvanced(job, status, userId) {
  if (status === 'PAID') {
    await settleJobAsPaid(job, userId);
  }
}

async function syncJobsToStage(customerId, stage, userId, leadId) {
  const target = STAGE_TO_JOB[stage];
  if (!target) return;
  const where = {
    customer_id: customerId,
    status: { [Op.notIn]: ['PAID'] },
  };
  if (leadId != null && leadId !== '') where.lead_id = Number(leadId);
  const jobs = await Job.findAll({ where });
  for (const job of jobs) {
    if (!canAdvanceJobStatus(job.status, target)) continue;
    if (target === 'PAID') {
      await settleJobAsPaid(job, userId);
      continue;
    }
    await job.update({
      status: target,
      completed_at: target === 'COMPLETED' ? (job.completed_at || new Date()) : job.completed_at,
    });
  }
}

module.exports = {
  DONE_STATUSES,
  unscheduledWhere,
  onJobStatusAdvanced,
  syncJobsToStage,
  settleJobAsPaid,
  settleInvoicePaid,
};
