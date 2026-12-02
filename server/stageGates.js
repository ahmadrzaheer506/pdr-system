/**
 * Manual pipeline-stage moves (lead dropdown / board drag) must not skip
 * the work that stage represents: visits, quotes, jobs, invoices, payment.
 * System callers still use setStage() directly and are not gated.
 */
const { Op } = require('sequelize');
const { Appointment, Quote, Job, Invoice } = require('./models');
const { plain } = require('./db');
const jobDays = require('./jobDays');
const { canAdvanceJobStatus } = require('./jobStatus');

const DONE_JOB = new Set(['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'INVOICED', 'PAID']);
const DEAD_QUOTE = new Set(['superseded', 'declined', 'archived']);

function liveQuotes(quotes) {
  return (quotes || []).filter((q) => q && !DEAD_QUOTE.has(q.status));
}

function pickQuote(quotes) {
  const live = liveQuotes(quotes);
  return live.find((q) => q.status === 'accepted') || live[0] || null;
}

function pickJob(jobs) {
  const list = jobs || [];
  return list.find((j) => DONE_JOB.has(j.status)) || list[0] || null;
}

function pickInvoice(invoices) {
  const list = invoices || [];
  return list.find((i) => i.status === 'paid') || list[0] || null;
}

function activeVisits(appointments) {
  return (appointments || []).filter((a) => a && a.status !== 'cancelled');
}

function isSiteVisitType(appointment) {
  const type = appointment?.visit_type;
  return !type || type === 'site_visit';
}

function bookedSiteVisits(appointments) {
  return activeVisits(appointments).filter((a) => a.status === 'booked' && isSiteVisitType(a));
}

function jobIsOnTheBoard(job) {
  if (!job) return false;
  if (DONE_JOB.has(job.status)) return true;
  const dated = !!(job.start_date);
  const crewed = !!(job.crew && String(job.crew).trim());
  return dated && crewed;
}

function block(code, title, message, actionLabel, extra = {}) {
  return { ok: false, kind: 'block', code, title, message, actionLabel, ...extra };
}

function confirm(code, title, message, actionLabel, extra = {}) {
  return { ok: false, kind: 'confirm', code, title, message, actionLabel, ...extra };
}

function quoteGate(quotes) {
  const quote = pickQuote(quotes);
  if (quote) return null;
  return block(
    'new_quote',
    'Quote needed',
    'This lead does not have a quote yet. Create a quote before moving to this stage.',
    'New quote',
  );
}

function jobGate(quotes, jobs) {
  const missingQuote = quoteGate(quotes);
  if (missingQuote) return missingQuote;
  const job = pickJob(jobs);
  if (job) return null;
  const quote = pickQuote(quotes);
  return block(
    'create_job',
    'Job needed',
    'A quote is on this lead, but no job has been created. Create the job (same as accepting the quote) before moving it on.',
    'Create job',
    { quoteId: quote.id },
  );
}

function scheduleGate(quotes, jobs) {
  const missingJob = jobGate(quotes, jobs);
  if (missingJob) return missingJob;
  const job = pickJob(jobs);
  if (jobIsOnTheBoard(job)) return null;
  return block(
    'schedule_job',
    'Schedule the job',
    'Please add a schedule date and assign crew on the job before moving this lead to Scheduled.',
    'Open job',
    { jobId: job.id },
  );
}

/**
 * Decide whether a manual move from → to is allowed, needs a confirm, or
 * should open an in-app action (book visit, quote, job, invoice, payment).
 */
function evaluateSnapshot({ toStage, appointments, quotes, jobs, invoices }) {
  const to = String(toStage || '');
  if (!to || to === 'LOST' || to === 'ENQUIRY') return { ok: true };

  const visits = activeVisits(appointments);
  const openVisits = bookedSiteVisits(appointments);

  if (to === 'SITE_VISIT_BOOKED') {
    if (visits.length) return { ok: true };
    return block(
      'book_visit',
      'Book a site visit',
      'There is no site visit on this lead. Book a visit before moving to Site visit booked.',
      'Book visit',
    );
  }

  if (to === 'QUOTE_PENDING') {
    if (openVisits.length) {
      return block(
        'complete_visit',
        'Complete the site visit',
        'This lead has a site visit that is not completed yet. Complete the visit before moving to Quote pending.',
        'Complete site visit',
        { appointmentId: openVisits[0].id },
      );
    }
    return { ok: true };
  }

  if (to === 'QUOTED' || to === 'FOLLOW_UP' || to === 'WON') {
    return quoteGate(quotes) || { ok: true };
  }

  if (to === 'UNSCHEDULED') {
    const missingJob = jobGate(quotes, jobs);
    if (missingJob) return missingJob;
    const job = pickJob(jobs);
    if (job && (job.status === 'SCHEDULED' || job.status === 'IN_PROGRESS' || jobIsOnTheBoard(job))) {
      return block(
        'unschedule_job',
        'Take the job off the calendar',
        'This job still has dates or crew. Unschedule it on the job card so it can sit in Unscheduled.',
        'Open job',
        { jobId: job.id },
      );
    }
    return { ok: true };
  }

  if (to === 'SCHEDULED') {
    return scheduleGate(quotes, jobs) || { ok: true };
  }

  if (to === 'IN_PROGRESS' || to === 'COMPLETED') {
    const notReady = scheduleGate(quotes, jobs);
    if (notReady) return notReady;
    const job = pickJob(jobs);
    if (to === 'IN_PROGRESS' && ['IN_PROGRESS', 'COMPLETED', 'INVOICED', 'PAID'].includes(job.status)) {
      return { ok: true };
    }
    if (to === 'COMPLETED' && ['COMPLETED', 'INVOICED', 'PAID'].includes(job.status)) {
      return { ok: true };
    }
    const label = to === 'IN_PROGRESS' ? 'In progress' : 'Completed';
    return confirm(
      'confirm_job_status',
      `Move job to ${label}?`,
      `Are you sure you want to mark this job as ${label.toLowerCase()}? The lead will move with it.`,
      'Yes, update status',
      { jobId: job.id, nextJobStatus: to },
    );
  }

  if (to === 'INVOICED') {
    const missingJob = jobGate(quotes, jobs);
    if (missingJob) return missingJob;
    const job = pickJob(jobs);
    const invoice = pickInvoice(invoices);
    if (invoice) return { ok: true };
    return block(
      'create_invoice',
      'Create an invoice',
      'This job does not have an invoice yet. Create an invoice before moving to Invoiced.',
      'Create invoice',
      { jobId: job.id },
    );
  }

  if (to === 'PAID') {
    const missingJob = jobGate(quotes, jobs);
    if (missingJob) return missingJob;
    const job = pickJob(jobs);
    const invoice = pickInvoice(invoices);
    if (!invoice) {
      return block(
        'create_invoice',
        'Create an invoice',
        'There is no invoice on this lead yet. Create an invoice first, then you can mark it paid.',
        'Create invoice',
        { jobId: job.id },
      );
    }
    if (invoice.status === 'paid') return { ok: true };
    return confirm(
      'pay_invoice',
      'Mark invoice paid?',
      `Do you want to record payment in full against ${invoice.ref || 'this invoice'}? The lead will move to Paid.`,
      'Yes, mark paid',
      { invoiceId: invoice.id, invoice },
    );
  }

  return { ok: true };
}

function leadScope(leadId) {
  if (leadId == null || leadId === '') return {};
  return { lead_id: Number(leadId) };
}

async function loadSnapshot(customerId, leadId) {
  const scope = leadScope(leadId);
  const where = { customer_id: customerId, ...scope };
  const [appointmentRows, quoteRows, jobRows] = await Promise.all([
    Appointment.findAll({ where, order: [['start', 'DESC']] }),
    Quote.findAll({ where, order: [['id', 'DESC']] }),
    Job.findAll({ where, order: [['id', 'DESC']] }),
  ]);
  const withCrew = jobRows.length
    ? await jobDays.attachDayAssignmentsMany(jobRows.map((j) => plain(j)))
    : [];
  const jobs = withCrew.map((o) => ({
    ...o,
    crew: jobDays.uniqueCrewNames(o.day_assignments).join(', '),
  }));
  const jobIds = jobs.map((j) => Number(j.id)).filter(Boolean);
  const invoiceWhere = { customer_id: customerId };
  if (scope.lead_id && jobIds.length) invoiceWhere.job_id = { [Op.in]: jobIds };
  else if (scope.lead_id && !jobIds.length) invoiceWhere.job_id = { [Op.in]: [-1] };
  const invoiceRows = await Invoice.findAll({ where: invoiceWhere, order: [['id', 'DESC']] });
  return {
    appointments: appointmentRows.map((a) => plain(a)),
    quotes: quoteRows.map((q) => plain(q)),
    jobs,
    invoices: invoiceRows.map((row) => plain(row)),
  };
}

async function evaluateLeadStageMove(customerId, leadId, fromStage, toStage) {
  if (!toStage || toStage === fromStage) return { ok: true };
  try {
    const snap = await loadSnapshot(customerId, leadId);
    return evaluateSnapshot({ toStage, fromStage, ...snap });
  } catch (err) {
    console.error('Lead stage gate snapshot failed', err);
    return { ok: true };
  }
}

/**
 * Job stepper Invoiced / Paid: same invoice rules as the lead dropdown.
 */
function evaluateJobInvoice(toStatus, invoice, jobId) {
  const to = String(toStatus || '');
  if (to !== 'INVOICED' && to !== 'PAID') return { ok: true };
  if (to === 'INVOICED') {
    if (invoice) return { ok: true };
    return block(
      'create_invoice',
      'Create an invoice',
      'This job does not have an invoice yet. Create an invoice before moving to Invoiced.',
      'Create invoice',
      { jobId },
    );
  }
  if (!invoice) {
    return block(
      'create_invoice',
      'Create an invoice',
      'There is no invoice on this job yet. Create an invoice first, then you can mark it paid.',
      'Create invoice',
      { jobId },
    );
  }
  if (invoice.status === 'paid') return { ok: true };
  return confirm(
    'pay_invoice',
    'Mark invoice paid?',
    `Do you want to record payment in full against ${invoice.ref || 'this invoice'}? The job will move to Paid.`,
    'Yes, mark paid',
    { invoiceId: invoice.id, invoice, jobId },
  );
}

async function evaluateJobStatusMove(job, toStatus) {
  if (!job?.id || (toStatus !== 'INVOICED' && toStatus !== 'PAID')) return { ok: true };
  try {
    const row = await Invoice.findOne({ where: { job_id: job.id }, order: [['id', 'DESC']] });
    return evaluateJobInvoice(toStatus, row ? plain(row) : null, job.id);
  } catch (err) {
    console.error('Job status invoice gate failed', err);
    return { ok: true };
  }
}

async function applyConfirmedJobStatus(jobId, nextStatus) {
  if (!jobId || !nextStatus) return;
  const job = await Job.findByPk(jobId);
  if (!job) return;
  if (job.status === nextStatus) return;
  if (!canAdvanceJobStatus(job.status, nextStatus)) return;
  await job.update({
    status: nextStatus,
    completed_at: nextStatus === 'COMPLETED' ? (job.completed_at || new Date()) : job.completed_at,
  });
}

module.exports = {
  evaluateSnapshot,
  evaluateLeadStageMove,
  evaluateJobInvoice,
  evaluateJobStatusMove,
  applyConfirmedJobStatus,
  pickQuote,
  pickJob,
  pickInvoice,
};
