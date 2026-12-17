/**
 * Invoice generation from a job (requirement 11.1).
 * Quoted lines plus job variations. One invoice per job. No job-status gate.
 * VAT / CIS totals stay on the 11.2 inherit-from-quote path.
 */
const { Invoice } = require('./models');
const jobVariations = require('./jobVariations');

function copyQuoteItems(items) {
  return (items || []).map((line) => ({ ...line }));
}

function linesNet(items) {
  return (items || []).reduce((sum, line) => (
    sum + (Number(line.qty) || 0) * (Number(line.unit_price) || 0)
  ), 0);
}

function variationAsInvoiceLine(row) {
  return {
    description: row.description,
    qty: 1,
    unit_price: Number(row.amount) || 0,
    vat_code: 'standard',
    kind: 'labour',
  };
}

/**
 * Quote items (or job title + value), then each variation as qty 1 / standard / labour.
 * @param {{ title?: string, value?: number }} job
 * @param {{ items?: object[] }|null} quote
 * @param {{ description: string, amount: number }[]} variations
 */
function linesForJobInvoice(job, quote, variations) {
  const quoted = quote?.items?.length ? copyQuoteItems(quote.items) : [];
  const useJobValue = !quoted.length || (linesNet(quoted) <= 0 && Number(job.value) > 0);
  const base = useJobValue
    ? [{ description: job.title, qty: 1, unit_price: job.value || 0 }]
    : quoted;
  return base.concat((variations || []).map(variationAsInvoiceLine));
}

async function invoiceIdForJob(jobId) {
  const row = await Invoice.findOne({
    where: { job_id: jobId },
    attributes: ['id', 'ref'],
  });
  return row ? { id: row.id, ref: row.ref } : null;
}

async function linesFromJobRecord(job, quote) {
  const variations = await jobVariations.listVariations(job.id);
  return linesForJobInvoice(job, quote, variations);
}

/**
 * Raise a draft invoice for a job when office skip to invoiced/paid without
 * using the Invoices ready queue. No-op if one already exists.
 */
async function createDraftForJob(job, { customer, quote } = {}) {
  const existing = await invoiceIdForJob(job.id);
  if (existing) return { existing: true, id: existing.id, ref: existing.ref };
  const ukTax = require('./services/ukTax');
  const { nextRef, getSetting } = require('./db');
  let q = quote;
  if (!q && job.quote_id) {
    const { Quote } = require('./models');
    q = await Quote.findByPk(job.quote_id);
  }
  const lineItems = await linesFromJobRecord(job, q || null);
  if (!lineItems.length) return { error: 'customer_id/job_id and items required', status: 400 };
  const uk = (await getSetting('uk')) || {};
  const { calc, cols } = ukTax.documentTotals(lineItems, {
    vat_treatment: q?.vat_treatment,
    cis_applies: q?.cis_applies,
    cis_rate: q?.cis_rate,
    retention_percent: q?.retention_percent,
    provisional_sums: q?.provisional_sums || [],
    provisional_sums_in_total: !!q?.provisional_sums_in_total,
  }, customer, uk);
  const vatRate = await getSetting('vat_rate');
  const ref = await nextRef('invoice');
  const issueDate = new Date().toISOString().slice(0, 10);
  const dueDays = Number(await getSetting('invoice_due_days')) || 14;
  const dueDate = new Date(Date.now() + dueDays * 86400000).toISOString().slice(0, 10);
  const created = await Invoice.create({
    customer_id: job.customer_id,
    job_id: job.id,
    ref,
    items: lineItems,
    subtotal: cols.subtotal,
    vat_rate: vatRate,
    vat_amount: cols.vat_amount,
    total: cols.grand_total,
    issue_date: issueDate,
    due_date: dueDate,
    vat_treatment: cols.vat_treatment,
    labour_total: cols.labour_total,
    materials_total: cols.materials_total,
    vat_breakdown: cols.vat_breakdown,
    cis_applies: cols.cis_applies,
    cis_rate: cols.cis_rate,
    cis_deduction: cols.cis_deduction,
    retention_percent: cols.retention_percent,
    retention_amount: cols.retention_amount,
    due_now: cols.due_now,
    provisional_sums: q?.provisional_sums || [],
    provisional_sums_in_total: !!cols.provisional_sums_in_total,
  });
  return { existing: false, created, id: created.id, ref, calc };
}

/**
 * Rebuild a draft invoice from the current quote (plus job variations).
 * Sent, paid, part-paid and overdue invoices are left alone so customer totals stay as issued.
 */
async function syncOpenInvoiceFromQuote(job, quote, customer) {
  if (!job?.id) return { updated: false };
  const invoice = await Invoice.findOne({ where: { job_id: job.id } });
  if (!invoice) return { updated: false };
  if (invoice.status !== 'draft') {
    return { updated: false, skipped: invoice.status || 'locked', id: invoice.id, ref: invoice.ref };
  }
  const ukTax = require('./services/ukTax');
  const { getSetting } = require('./db');
  const uk = (await getSetting('uk')) || {};
  const lineItems = await linesFromJobRecord(job, quote || null);
  if (!lineItems.length) return { updated: false, skipped: 'no_lines', id: invoice.id, ref: invoice.ref };
  const { calc, cols } = ukTax.documentTotals(lineItems, {
    vat_treatment: quote?.vat_treatment,
    cis_applies: quote?.cis_applies,
    cis_rate: quote?.cis_rate,
    retention_percent: quote?.retention_percent,
    provisional_sums: quote?.provisional_sums || [],
    provisional_sums_in_total: !!quote?.provisional_sums_in_total,
  }, customer, uk);
  await invoice.update({
    items: lineItems,
    subtotal: cols.subtotal,
    vat_amount: cols.vat_amount,
    total: cols.grand_total,
    vat_treatment: cols.vat_treatment,
    labour_total: cols.labour_total,
    materials_total: cols.materials_total,
    vat_breakdown: cols.vat_breakdown,
    cis_applies: cols.cis_applies,
    cis_rate: cols.cis_rate,
    cis_deduction: cols.cis_deduction,
    retention_percent: cols.retention_percent,
    retention_amount: cols.retention_amount,
    due_now: cols.due_now,
    provisional_sums: quote?.provisional_sums || [],
    provisional_sums_in_total: !!cols.provisional_sums_in_total,
    pdf_file: null,
  });
  return { updated: true, id: invoice.id, ref: invoice.ref, calc };
}

module.exports = {
  linesForJobInvoice,
  variationAsInvoiceLine,
  invoiceIdForJob,
  linesFromJobRecord,
  createDraftForJob,
  syncOpenInvoiceFromQuote,
};
