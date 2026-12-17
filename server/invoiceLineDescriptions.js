/**
 * Draft invoice line items (description, qty, unit, price, VAT, type).
 * Totals are recalculated on save. Matching lines on this job's quote
 * and job variations are updated when the invoice was copied from them.
 * Catalogue items are left alone so other jobs are not rewritten.
 */
const { Job, Quote, JobVariation } = require('./models');
const ukTax = require('./services/ukTax');
const { jobValueFromQuote } = require('./quoteExtras');

const DESC_MAX = 2000;
const MAX_LINES = 200;
const KINDS = new Set(['labour', 'materials', 'both']);

function sameMoney(a, b) {
  return Math.round((Number(a) || 0) * 100) === Math.round((Number(b) || 0) * 100);
}

function cleanDescription(raw) {
  return String(raw ?? '').replace(/\r\n/g, '\n').trim();
}

function quoteItemsWereCopied(quoteItems, invoiceItems) {
  if (!quoteItems.length || invoiceItems.length < quoteItems.length) return false;
  return quoteItems.every((line, i) => {
    const inv = invoiceItems[i];
    return sameMoney(line.qty, inv.qty) && sameMoney(line.unit_price, inv.unit_price);
  });
}

function variationItemsMatch(variations, extraLines) {
  if (!variations.length || extraLines.length < variations.length) return false;
  return variations.every((row, i) => sameMoney(row.amount, extraLines[i].unit_price));
}

function parseNonNeg(raw, { field, decimals, required, fallback }) {
  if (raw === undefined || raw === null || raw === '') {
    if (required) return { error: `${field} is required`, status: 400 };
    return { value: fallback };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    return { error: `${field} must be 0 or more`, status: 400 };
  }
  const factor = 10 ** decimals;
  return { value: Math.round(n * factor) / factor };
}

/**
 * @returns {{ error: string, status: number }|{ items: object[] }}
 */
function parseDraftLineDescriptions(invoice, body) {
  if (!invoice || invoice.status !== 'draft') {
    return { error: 'Line items can only be edited on a draft invoice', status: 400 };
  }
  const current = Array.isArray(invoice.items) ? invoice.items : [];
  const raw = body && body.items;
  if (!Array.isArray(raw) || !raw.length) {
    return { error: 'Add at least one invoice line', status: 400 };
  }
  if (!current.length) return { error: 'This invoice has no lines to edit', status: 400 };
  if (raw.length !== current.length) {
    return { error: 'Keep the same number of invoice lines. Change the existing items only.', status: 400 };
  }
  if (raw.length > MAX_LINES) {
    return { error: 'Too many invoice lines', status: 400 };
  }
  const items = [];
  for (let i = 0; i < raw.length; i += 1) {
    const src = raw[i] || {};
    const prev = current[i] || {};
    const description = cleanDescription(src.description !== undefined ? src.description : prev.description);
    if (!description) return { error: 'Each item needs a description', status: 400 };
    if (description.length > DESC_MAX) return { error: 'Description is too long', status: 400 };

    const isNew = !current[i];
    const qtyParsed = parseNonNeg(src.qty, {
      field: 'Quantity',
      decimals: 4,
      required: src.qty !== undefined || isNew,
      fallback: Number(prev.qty) || 0,
    });
    if (qtyParsed.error) return qtyParsed;
    const priceParsed = parseNonNeg(src.unit_price, {
      field: 'Unit price',
      decimals: 2,
      required: src.unit_price !== undefined || isNew,
      fallback: Number(prev.unit_price) || 0,
    });
    if (priceParsed.error) return priceParsed;

    let vat_code = src.vat_code !== undefined ? String(src.vat_code || '').trim() : (prev.vat_code || 'standard');
    if (!vat_code) vat_code = 'standard';
    let kind = src.kind !== undefined ? String(src.kind || '').trim() : (prev.kind || 'both');
    if (!KINDS.has(kind)) {
      return { error: 'Type must be labour, materials, or mixed', status: 400 };
    }
    const unit = src.unit !== undefined ? String(src.unit || '').trim() : String(prev.unit || '');

    items.push({
      ...prev,
      description,
      qty: qtyParsed.value,
      unit,
      unit_price: priceParsed.value,
      vat_code,
      kind,
    });
  }
  return { items };
}

function quoteTaxPayload(quote) {
  return {
    vat_treatment: quote.vat_treatment,
    cis_applies: quote.cis_applies,
    cis_rate: quote.cis_rate,
    retention_percent: quote.retention_percent,
    payment_schedule: quote.payment_schedule || [],
    provisional_sums: quote.provisional_sums || [],
    provisional_sums_in_total: !!quote.provisional_sums_in_total,
    optional_extras: quote.optional_extras || [],
  };
}

function quoteTotalCols(merged, quote, customer, uk) {
  const { cols } = ukTax.documentTotals(merged, quoteTaxPayload(quote), customer, uk);
  return {
    items: merged,
    subtotal: cols.subtotal,
    vat_amount: cols.vat_amount,
    total: cols.total,
    labour_total: cols.labour_total,
    materials_total: cols.materials_total,
    vat_breakdown: cols.vat_breakdown,
    cis_deduction: cols.cis_deduction,
    retention_amount: cols.retention_amount,
    due_now: cols.due_now,
    payment_schedule: cols.payment_schedule,
    pdf_file: null,
  };
}

/**
 * Copy line fields onto the source quote and matching job variations.
 * Uses the pre-save invoice lines to detect a 1:1 copy, so prices can change.
 */
async function syncLinkedWording(invoice, nextItems, extras = {}) {
  const synced = { quote: false, variations: 0 };
  if (!invoice.job_id) return synced;
  const job = await Job.findByPk(invoice.job_id);
  if (!job) return synced;

  const previousItems = Array.isArray(extras.previousItems) ? extras.previousItems : nextItems;
  const customer = extras.customer || null;
  const uk = extras.uk || {};

  let quoteLen = 0;
  if (job.quote_id) {
    const quote = await Quote.findByPk(job.quote_id);
    const qItems = Array.isArray(quote?.items) ? quote.items : [];
    if (quote && quoteItemsWereCopied(qItems, previousItems) && nextItems.length >= qItems.length) {
      const extraAfter = nextItems.slice(qItems.length);
      const extraBefore = previousItems.slice(qItems.length);
      const extraCountOk = extraAfter.length === extraBefore.length;
      if (nextItems.length === qItems.length || extraCountOk) {
        const merged = qItems.map((line, i) => ({
          ...line,
          description: nextItems[i].description,
          qty: nextItems[i].qty,
          unit: nextItems[i].unit,
          unit_price: nextItems[i].unit_price,
          vat_code: nextItems[i].vat_code,
          kind: nextItems[i].kind,
        }));
        const quoteCols = quoteTotalCols(merged, quote, customer, uk);
        await quote.update(quoteCols);
        Object.assign(quote, { items: merged, total: quoteCols.total });
        const jobValue = jobValueFromQuote(quote, quote.accepted_optional_extras);
        await Job.update({ value: jobValue }, { where: { id: job.id } });
        synced.quote = true;
        quoteLen = qItems.length;
      }
    }
  }

  const extra = nextItems.slice(quoteLen);
  const extraPrev = previousItems.slice(quoteLen);
  if (!extra.length) return synced;
  const variations = await JobVariation.findAll({
    where: { job_id: job.id },
    order: [['sort_order', 'ASC'], ['id', 'ASC']],
  });
  if (!variationItemsMatch(variations, extraPrev.length ? extraPrev : extra)) return synced;
  if (extra.length !== variations.length) return synced;
  for (let i = 0; i < variations.length; i += 1) {
    await variations[i].update({
      description: extra[i].description,
      amount: Math.round(((Number(extra[i].qty) || 0) * (Number(extra[i].unit_price) || 0)) * 100) / 100,
    });
    synced.variations += 1;
  }
  return synced;
}

module.exports = {
  DESC_MAX,
  parseDraftLineDescriptions,
  parseDraftLineItems: parseDraftLineDescriptions,
  syncLinkedWording,
  syncLinkedLines: syncLinkedWording,
  quoteItemsWereCopied,
};
