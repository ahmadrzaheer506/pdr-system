/**
 * Invoice payment ledger and balances (requirement 11.4).
 * Office logs date + amount + optional note. amount_paid is the sum of ledger
 * rows, capped at the charge amount (due_now, else total / job value).
 * Drafts can be marked paid without emailing (manual invoice workflow).
 */
const { Op, fn, col, literal } = require('sequelize');
const { Invoice, InvoicePayment, Job } = require('./models');

const CAN_PAY_STATUSES = Object.freeze(['draft', 'sent', 'part_paid', 'overdue']);
const OPEN_BALANCE_STATUSES = Object.freeze(['draft', 'sent', 'part_paid', 'overdue']);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const NOTE_MAX = 500;
const JOB_VALUE_INCLUDE = { model: Job, attributes: [], required: false };

function roundMoney(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/**
 * Amount the customer is billed for totals and payments.
 * Prefer due_now (retention/CIS already off). If that is 0, fall back to
 * stored total then the job value so manually entered jobs still show £.
 */
function chargeAmount(inv) {
  const due = Number(inv?.due_now);
  if (Number.isFinite(due) && due > 0) return roundMoney(due);
  const total = Number(inv?.total);
  if (Number.isFinite(total) && total > 0) return roundMoney(total);
  const jobValue = Number(inv?.job_value ?? inv?.Job?.value);
  if (Number.isFinite(jobValue) && jobValue > 0) return roundMoney(jobValue);
  return 0;
}

const CHARGE_SQL = `GREATEST(
  CASE WHEN COALESCE("Invoice"."due_now", 0) > 0 THEN "Invoice"."due_now" ELSE 0 END,
  COALESCE("Invoice"."total", 0),
  COALESCE("Job"."value", 0)
)`;
const OUTSTANDING_SQL = `COALESCE(SUM(GREATEST(${CHARGE_SQL} - COALESCE("Invoice"."amount_paid", 0), 0)), 0)`;
const INVOICED_SQL = `COALESCE(SUM(${CHARGE_SQL}), 0)`;
const PAID_SQL = `COALESCE(SUM(CASE WHEN "Invoice"."status" = 'paid'
  THEN GREATEST(COALESCE("Invoice"."amount_paid", 0), ${CHARGE_SQL})
  ELSE COALESCE("Invoice"."amount_paid", 0) END), 0)`;

/** Remaining against the charge amount (never negative). */
function outstanding(inv) {
  return roundMoney(Math.max(0, chargeAmount(inv) - Number(inv?.amount_paid || 0)));
}

function canRecordPayment(status) {
  return CAN_PAY_STATUSES.includes(status);
}

function decorateBalance(inv) {
  const billed = chargeAmount(inv);
  const amount_paid = inv?.status === 'paid' && !(Number(inv?.amount_paid) > 0) && billed > 0
    ? billed
    : Number(inv?.amount_paid || 0);
  const total = Number(inv?.total) > 0 ? Number(inv.total) : billed;
  const due_now = Number(inv?.due_now) > 0 ? Number(inv.due_now) : billed;
  return {
    ...inv,
    total,
    due_now,
    amount_paid,
    outstanding: outstanding({ ...inv, due_now, total, amount_paid, job_value: inv?.job_value ?? inv?.Job?.value }),
  };
}

/**
 * Validate a manual payment. Omitted amount pays the remaining due_now balance.
 * Amounts above remaining are capped (not rejected).
 * @returns {{ error: string, status: number }|{ amount: number, paid_at: string, note: string|null }}
 */
function parsePaymentBody(body, invoice, today) {
  if (!canRecordPayment(invoice.status)) {
    return { error: 'Payments can only be recorded on draft, sent, part-paid, or overdue invoices', status: 400 };
  }
  const remaining = outstanding(invoice);
  if (remaining <= 0) {
    return { error: 'This invoice is already paid in full against the amount due now', status: 400 };
  }
  const b = body || {};
  let amount;
  if (b.amount === undefined || b.amount === null || b.amount === '') {
    amount = remaining;
  } else {
    amount = roundMoney(b.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return { error: 'Amount must be greater than zero', status: 400 };
    }
  }
  if (amount > remaining) amount = remaining;

  let paid_at = today;
  if (b.paid_at !== undefined && b.paid_at !== null && String(b.paid_at).trim() !== '') {
    paid_at = String(b.paid_at).trim();
    if (!DATE_ONLY.test(paid_at)) {
      return { error: 'paid_at must be a YYYY-MM-DD date', status: 400 };
    }
  }

  let note = null;
  if (b.note !== undefined && b.note !== null) {
    note = String(b.note).trim() || null;
    if (note && note.length > NOTE_MAX) {
      return { error: `Note must be ${NOTE_MAX} characters or fewer`, status: 400 };
    }
  }

  return { amount, paid_at, note };
}

/**
 * Insert a ledger row and recompute amount_paid from the ledger, capped at due_now.
 * @returns {Promise<{ error: string, status: number }|{ payment: object, cols: object }>}
 */
async function recordPayment(invoice, body, opts = {}) {
  const { userId, today } = opts;
  const parsed = parsePaymentBody(body, invoice, today);
  if (parsed.error) return parsed;

  const source = opts.source || 'crm';
  const qboId = opts.qboId || null;
  if (qboId) {
    const dup = await InvoicePayment.findOne({ where: { qbo_id: qboId } });
    if (dup) return { error: 'This QuickBooks payment is already on the ledger', status: 409 };
  }

  const payment = await InvoicePayment.create({
    invoice_id: invoice.id,
    amount: parsed.amount,
    paid_at: parsed.paid_at,
    note: parsed.note,
    recorded_by: userId || null,
    source,
    qbo_id: qboId,
  });

  const rows = await InvoicePayment.findAll({ where: { invoice_id: invoice.id } });
  const summed = roundMoney(rows.reduce((sum, row) => sum + Number(row.amount || 0), 0));
  const cap = chargeAmount(invoice);
  const amount_paid = roundMoney(Math.min(cap, summed));
  const status = cap > 0 && amount_paid >= cap ? 'paid' : 'part_paid';

  return {
    payment,
    cols: {
      amount_paid,
      status,
      paid_at: status === 'paid' ? new Date() : invoice.paid_at,
    },
  };
}

async function paymentsForInvoice(invoiceId) {
  return InvoicePayment.findAll({
    where: { invoice_id: invoiceId },
    order: [['paid_at', 'DESC'], ['id', 'DESC']],
  });
}

function moneyFromRow(row, key = 'v') {
  return Number(row?.[key] || 0);
}

function withJobJoin(extra = {}) {
  return {
    include: [JOB_VALUE_INCLUDE],
    raw: true,
    subQuery: false,
    ...extra,
  };
}

/**
 * Company-wide balances for the dashboard and Invoices totals strip.
 * Totals use due_now, then invoice total, then job value so manual invoices count.
 */
async function balanceSummary() {
  const [outstandingRow, overdueRow, invoicedRow, paidRow, paid_count] = await Promise.all([
    Invoice.findOne({
      attributes: [[literal(OUTSTANDING_SQL), 'v']],
      where: { status: { [Op.in]: OPEN_BALANCE_STATUSES } },
      ...withJobJoin(),
    }),
    Invoice.findOne({
      attributes: [
        [fn('COUNT', col('Invoice.id')), 'c'],
        [literal(OUTSTANDING_SQL), 'v'],
      ],
      where: { status: 'overdue' },
      ...withJobJoin(),
    }),
    Invoice.findOne({
      attributes: [[literal(INVOICED_SQL), 'v']],
      ...withJobJoin(),
    }),
    Invoice.findOne({
      attributes: [[literal(PAID_SQL), 'v']],
      ...withJobJoin(),
    }),
    Invoice.count({ where: { status: 'paid' } }),
  ]);
  return {
    invoiced: moneyFromRow(invoicedRow),
    outstanding: moneyFromRow(outstandingRow),
    overdue: moneyFromRow(overdueRow),
    overdue_count: Number(overdueRow?.c || 0),
    paid_total: moneyFromRow(paidRow),
    paid_count,
  };
}

/**
 * Invoiced / paid / outstanding for a dashboard date window.
 * Invoiced and outstanding use invoices created in the window.
 * Paid is cash received (ledger paid_at) in the window, plus paid invoices
 * in the window that were marked paid without a ledger row.
 */
async function rangeTotals(fromDt, toDt, { from, to } = {}) {
  const fromIso = from || String(fromDt).slice(0, 10);
  const toIso = to || String(toDt).slice(0, 10);
  const created = { created_at: { [Op.between]: [fromDt, toDt] } };
  const [invoicedRow, outstandingRow, payRow, paidInvoices] = await Promise.all([
    Invoice.findOne({
      attributes: [[literal(INVOICED_SQL), 'v']],
      where: created,
      ...withJobJoin(),
    }),
    Invoice.findOne({
      attributes: [[literal(OUTSTANDING_SQL), 'v']],
      where: { ...created, status: { [Op.in]: OPEN_BALANCE_STATUSES } },
      ...withJobJoin(),
    }),
    InvoicePayment.findOne({
      attributes: [[fn('COALESCE', fn('SUM', col('amount')), 0), 'v']],
      where: { paid_at: { [Op.between]: [fromIso, toIso] } },
      raw: true,
    }),
    Invoice.findAll({
      attributes: ['id', 'amount_paid', 'due_now', 'total', 'status'],
      include: [
        { model: Job, attributes: ['value'], required: false },
        { model: InvoicePayment, as: 'payments', attributes: ['id'], required: false },
      ],
      where: {
        status: 'paid',
        [Op.or]: [
          { paid_at: { [Op.between]: [fromDt, toDt] } },
          { paid_at: null, created_at: { [Op.between]: [fromDt, toDt] } },
        ],
      },
    }),
  ]);
  let extraPaid = 0;
  for (const row of paidInvoices || []) {
    const o = typeof row.toJSON === 'function' ? row.toJSON() : row;
    if ((o.payments || []).length) continue;
    extraPaid += chargeAmount({ ...o, job_value: o.Job?.value });
  }
  return {
    invoiced: moneyFromRow(invoicedRow),
    paid: roundMoney(moneyFromRow(payRow) + extraPaid),
    outstanding: moneyFromRow(outstandingRow),
  };
}

module.exports = {
  CAN_PAY_STATUSES,
  OPEN_BALANCE_STATUSES,
  NOTE_MAX,
  roundMoney,
  chargeAmount,
  outstanding,
  canRecordPayment,
  decorateBalance,
  parsePaymentBody,
  recordPayment,
  paymentsForInvoice,
  balanceSummary,
  rangeTotals,
};
