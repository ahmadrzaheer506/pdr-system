// ============================================================
// Automatic quote follow-up engine (requirement 12.1).
// ============================================================
const { Op } = require('sequelize');
const { Followup, Quote, Customer, Message, Job } = require('../models');
const { getSetting, money, plain } = require('../db');
const { logActivity, setStage, resolveLeadForCustomer } = require('./pipeline');
const { sendToCustomer } = require('./messenger');
const { stepBody, DEFAULT_EMAIL_SUBJECT } = require('../quoteFollowups');
const { ensureQuoteFollowupTask, resolveQuoteFollowupTask } = require('./taskEngine');
const { isConsentBlock, OPTED_OUT_CODE } = require('./whatsappConsent');

function render(template, vars) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? vars[k] : ''));
}

/**
 * Pipeline columns where chasing the quote no longer makes sense: the job
 * was won, lost/closed, or has already moved onto the board.
 */
const HALT_FOLLOWUP_STAGES = new Set([
  'WON',
  'LOST',
  'UNSCHEDULED',
  'SCHEDULED',
  'IN_PROGRESS',
  'COMPLETED',
  'INVOICED',
  'PAID',
]);

async function cancelPendingForQuote(quoteId, reason) {
  const [n] = await Followup.update(
    { status: 'cancelled', stop_reason: reason },
    { where: { quote_id: quoteId, status: 'pending' } }
  );
  return n;
}

async function haltPendingFollowups(quoteId, reason) {
  const n = await cancelPendingForQuote(quoteId, reason);
  await resolveQuoteFollowupTask(quoteId);
  return n;
}

/**
 * Why an automatic chase must not go out. Quote status wins over pipeline
 * stage so a still-open quote on a different enquiry is not blocked by the
 * customer's denormalised stage.
 */
function haltFollowupsReason({ quoteStatus, leadStage, customerStage, hasJob } = {}) {
  if (!quoteStatus) return 'quote is missing';
  if (quoteStatus !== 'sent') return `quote is ${quoteStatus}`;
  if (hasJob) return 'quote has a job';
  if (leadStage && HALT_FOLLOWUP_STAGES.has(leadStage)) return `lead is ${leadStage}`;
  if (!leadStage && customerStage && HALT_FOLLOWUP_STAGES.has(customerStage)) {
    return `lead is ${customerStage}`;
  }
  return null;
}

/**
 * Cancel remaining pending steps for every quote on this enquiry (and
 * legacy rows with no lead_id) as soon as the pipeline leaves Quoted.
 */
async function stopFollowupsForLeadQuotes({ customerId, leadId, reason }) {
  if (!customerId) return 0;
  const where = { customer_id: customerId };
  if (leadId != null && leadId !== '') {
    where[Op.or] = [{ lead_id: Number(leadId) }, { lead_id: null }];
  }
  const quotes = await Quote.findAll({ where, attributes: ['id', 'ref'] });
  let total = 0;
  for (const q of quotes) {
    total += await haltPendingFollowups(q.id, reason);
  }
  return total;
}

async function stopPendingForQuote(quoteId, reason) {
  const [n] = await Followup.update(
    { status: 'stopped', stop_reason: reason },
    { where: { quote_id: quoteId, status: 'pending' } }
  );
  return n;
}

/**
 * Halt remaining pending steps for quotes that had already been sent when the
 * inbound arrived. Later quotes for the same customer keep their sequences.
 */
async function stopFollowupsAfterInbound(customerId, inboundAt = new Date(), reason = 'customer replied') {
  const quotes = await Quote.findAll({
    where: {
      customer_id: customerId,
      sent_at: { [Op.ne]: null, [Op.lt]: inboundAt },
    },
    attributes: ['id', 'ref'],
  });
  let total = 0;
  for (const q of quotes) {
    const n = await stopPendingForQuote(q.id, reason);
    total += n;
    await resolveQuoteFollowupTask(q.id);
    if (n > 0) {
      await logActivity(customerId, null, 'followups_stopped', `Automatic follow-ups for ${q.ref} stopped - ${reason}`);
    }
  }
  return total;
}

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

function parseScheduledAt(raw) {
  if (raw == null || raw === '') return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * First successful send creates the sequence. Later resends keep those rows
 * (do not cancel and recreate).
 */
async function scheduleForQuote(quote) {
  const cfg = await getSetting('followups');
  if (!cfg || !cfg.enabled) return 0;
  const existing = await Followup.count({ where: { quote_id: quote.id } });
  if (existing > 0) return 0;
  const origin = quote.sent_at ? new Date(quote.sent_at).getTime() : Date.now();
  let created = 0;
  let firstStepAt = null;
  for (const s of cfg.steps || []) {
    const body = stepBody(s);
    if (!body) continue;
    created++;
    const scheduledAt = new Date(origin + Number(s.delay_days) * 24 * 3600 * 1000);
    if (!firstStepAt) firstStepAt = scheduledAt;
    await Followup.create({
      quote_id: quote.id,
      customer_id: quote.customer_id,
      step: created,
      channel: s.channel,
      scheduled_at: scheduledAt,
      body_template: body,
    });
  }
  if (!created) return 0;
  if (firstStepAt) {
    await ensureQuoteFollowupTask(quote, firstStepAt);
  }
  await logActivity(quote.customer_id, null, 'followups_scheduled', `Automatic follow-ups scheduled for quote ${quote.ref} (${created} steps)`);
  return created;
}

/**
 * Office can move a pending step. The quote follow-up task due date tracks
 * the earliest remaining pending step.
 */
async function updateFollowupSchedule({ quoteId, followupId, scheduledAt, userId, quote }) {
  const row = await Followup.findByPk(followupId);
  if (!row || Number(row.quote_id) !== Number(quoteId)) fail(404, 'Follow-up not found');
  if (row.status !== 'pending') fail(400, 'Only a pending follow-up can have its date changed');
  const at = parseScheduledAt(scheduledAt);
  if (!at) fail(400, 'Enter a valid date and time');
  row.scheduled_at = at;
  await row.save();
  const earliest = await Followup.findOne({
    where: { quote_id: quoteId, status: 'pending' },
    order: [['scheduled_at', 'ASC']],
  });
  const holder = quote || await Quote.findByPk(quoteId, { attributes: ['id', 'ref', 'customer_id'] });
  if (earliest && holder) await ensureQuoteFollowupTask(holder, earliest.scheduled_at);
  if (holder) {
    await logActivity(
      holder.customer_id,
      userId || null,
      'followup_rescheduled',
      `Follow-up step ${row.step} for ${holder.ref} moved to ${at.toISOString()}`,
      'quote',
      quoteId,
    );
  }
  return row;
}

async function cancelFollowup({ quoteId, followupId, userId, quote }) {
  const row = await Followup.findByPk(followupId);
  if (!row || Number(row.quote_id) !== Number(quoteId)) fail(404, 'Follow-up not found');
  if (row.status !== 'pending') fail(400, 'Only a pending follow-up can be cancelled');
  row.status = 'cancelled';
  row.stop_reason = 'cancelled by office';
  await row.save();
  const earliest = await Followup.findOne({
    where: { quote_id: quoteId, status: 'pending' },
    order: [['scheduled_at', 'ASC']],
  });
  const holder = quote || await Quote.findByPk(quoteId, { attributes: ['id', 'ref', 'customer_id'] });
  if (earliest && holder) await ensureQuoteFollowupTask(holder, earliest.scheduled_at);
  else await resolveQuoteFollowupTask(quoteId);
  if (holder) {
    await logActivity(
      holder.customer_id,
      userId || null,
      'followup_cancelled',
      `Follow-up step ${row.step} for ${holder.ref} cancelled`,
      'quote',
      quoteId,
    );
  }
  return row;
}

async function customerRepliedSince(customerId, sinceIso) {
  const since = sinceIso ? new Date(sinceIso) : new Date(0);
  const row = await Message.findOne({
    where: {
      customer_id: customerId,
      direction: 'in',
      created_at: { [Op.gt]: since },
    },
  });
  return !!row;
}

async function processDue() {
  const due = await Followup.findAll({
    where: {
      status: 'pending',
      scheduled_at: { [Op.lte]: new Date() },
    },
    include: [
      { model: Quote, attributes: ['id', 'ref', 'title', 'total', 'status', 'sent_at', 'lead_id'] },
      { model: Customer, attributes: ['name', 'stage'] },
    ],
  });

  let sent = 0;
  for (const f of due) {
    let lead = null;
    try {
      lead = await resolveLeadForCustomer(f.customer_id, f.Quote?.lead_id);
    } catch (_) {
      lead = null;
    }
    const job = f.Quote?.id
      ? await Job.findOne({ where: { quote_id: f.Quote.id }, attributes: ['id'] })
      : null;
    let why = haltFollowupsReason({
      quoteStatus: f.Quote?.status,
      leadStage: lead?.stage || null,
      customerStage: f.Customer?.stage,
      hasJob: !!job,
    });
    if (!why && f.quote_id) {
      const fresh = await Quote.findByPk(f.quote_id, { attributes: ['id', 'status', 'lead_id'] });
      why = haltFollowupsReason({
        quoteStatus: fresh?.status,
        leadStage: lead?.stage || null,
        customerStage: f.Customer?.stage,
        hasJob: !!job,
      });
    }
    if (why) {
      await haltPendingFollowups(f.quote_id, why);
      continue;
    }
    const since = f.Quote?.sent_at || f.created_at;
    if (await customerRepliedSince(f.customer_id, since)) {
      await stopPendingForQuote(f.quote_id, 'customer replied');
      await resolveQuoteFollowupTask(f.quote_id);
      await logActivity(f.customer_id, null, 'followup_stopped', `Follow-up steps for ${f.Quote.ref} skipped - customer already replied`);
      continue;
    }

    const followups = await getSetting('followups');
    const vars = {
      name: (f.Customer?.name || '').split(' ')[0],
      ref: f.Quote.ref,
      title: f.Quote.title,
      total: money(f.Quote.total),
    };
    const template = String(f.body_template || '').trim()
      || stepBody((followups?.steps || [])[f.step - 1]);
    if (!template) {
      f.status = 'cancelled';
      f.stop_reason = 'no Company follow-up body';
      await f.save();
      continue;
    }
    const body = render(template, vars);

    const sendEmailStep = () => {
      const subjectTpl = followups?.email_subject || DEFAULT_EMAIL_SUBJECT;
      return sendToCustomer(f.customer_id, 'email', body, {
        subject: render(subjectTpl, vars),
        leadId: f.Quote?.lead_id || null,
      });
    };

    try {
      if (f.channel === 'whatsapp') {
        try {
          await sendToCustomer(f.customer_id, 'whatsapp', body, {
            template: process.env.WHATSAPP_TEMPLATE_FOLLOWUP || 'quote_followup',
            templateParams: [vars.name, f.Quote.title],
            leadId: f.Quote?.lead_id || null,
            requireWhatsAppOptIn: true,
          });
        } catch (err) {
          if (!isConsentBlock(err)) throw err;
          /**
           * No WhatsApp permission (or the customer opted out): an unprompted
           * WhatsApp is what gets a number reported, so this step goes by
           * email instead. With no email on record the step is skipped and
           * the quote follow-up task stays with the office.
           */
          const why = err.code === OPTED_OUT_CODE ? 'customer opted out of WhatsApp' : 'no WhatsApp opt-in';
          try {
            await sendEmailStep();
          } catch (emailErr) {
            f.status = 'cancelled';
            f.stop_reason = `skipped: ${why}; email not sent (${String(emailErr.message).slice(0, 140)})`;
            await f.save();
            await logActivity(f.customer_id, null, 'followup_skipped', `WhatsApp follow-up step ${f.step} for ${f.Quote.ref} not sent - ${why}, and the email could not be sent either`);
            continue;
          }
          f.channel = 'email';
          await logActivity(f.customer_id, null, 'followup_rerouted', `Follow-up step ${f.step} for ${f.Quote.ref} sent by email instead of WhatsApp - ${why}`);
        }
      } else {
        await sendEmailStep();
      }
      f.status = 'sent';
      f.sent_at = new Date();
      f.message = body;
      await f.save();
      await logActivity(f.customer_id, null, 'followup_sent', `Automatic follow-up step ${f.step} sent for quote ${f.Quote.ref} via ${f.channel}`);
      const cust = await Customer.findByPk(f.customer_id, { attributes: ['stage'] });
      const lead = await resolveLeadForCustomer(f.customer_id, f.Quote?.lead_id);
      if ((lead?.stage || cust?.stage) === 'QUOTED') {
        await setStage(f.customer_id, 'FOLLOW_UP', null, `Automatic follow-up sent for ${f.Quote.ref}`, { leadId: lead?.id || f.Quote?.lead_id });
      }
      sent++;
    } catch (err) {
      f.status = 'cancelled';
      f.stop_reason = `send failed: ${String(err.message).slice(0, 200)}`;
      await f.save();
      await logActivity(f.customer_id, null, 'followup_failed', `Follow-up for ${f.Quote.ref} failed: ${String(err.message).slice(0, 200)}`);
    }
  }
  return sent;
}

module.exports = {
  scheduleForQuote,
  updateFollowupSchedule,
  cancelFollowup,
  processDue,
  render,
  cancelPendingForQuote,
  haltFollowupsReason,
  haltPendingFollowups,
  stopFollowupsForLeadQuotes,
  stopFollowupsAfterInbound,
  resolveQuoteFollowupTask,
  HALT_FOLLOWUP_STAGES,
};
