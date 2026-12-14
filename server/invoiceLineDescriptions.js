/**
 * Draft invoice line wording (PDF DESCRIPTION column).
 * Qty, prices and VAT stay as stored. Matching lines on this job's quote
 * and job variations are updated so the wording stays consistent.
 * Catalogue items are left alone so other jobs are not rewritten.
 */
const { Job, Quote, JobVariation } = require('./models');

const DESC_MAX = 2000;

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

/**
 * @returns {{ error: string, status: number }|{ items: object[] }}
 */
function parseDraftLineDescriptions(invoice, body) {
  if (!invoice || invoice.status !== 'draft') {
    return { error: 'Line descriptions can only be edited on a draft invoice', status: 400 };
  }
  const current = Array.isArray(invoice.items) ? invoice.items : [];
  if (!current.length) return { error: 'This invoice has no lines to edit', status: 400 };
  const raw = body && body.items;
  if (!Array.isArray(raw)) return { error: 'Items are required', status: 400 };
  if (raw.length !== current.length) {
    return { error: 'Keep the same number of invoice lines. Change the wording only.', status: 400 };
  }
  const items = [];
  for (let i = 0; i < current.length; i += 1) {
    const description = cleanDescription(raw[i] && raw[i].description);
    if (!description) return { error: 'Each item needs a description', status: 400 };
    if (description.length > DESC_MAX) return { error: 'Description is too long', status: 400 };
    items.push({ ...current[i], description });
  }
  return { items };
}

/**
 * Copy wording onto the source quote and matching job variations.
 * Skips when the invoice lines were not copied 1:1 (job-title fallback, etc).
 */
async function syncLinkedWording(invoice, nextItems) {
  const synced = { quote: false, variations: 0 };
  if (!invoice.job_id) return synced;
  const job = await Job.findByPk(invoice.job_id);
  if (!job) return synced;

  let quoteLen = 0;
  if (job.quote_id) {
    const quote = await Quote.findByPk(job.quote_id);
    const qItems = Array.isArray(quote?.items) ? quote.items : [];
    if (quote && quoteItemsWereCopied(qItems, nextItems)) {
      await quote.update({
        items: qItems.map((line, i) => ({ ...line, description: nextItems[i].description })),
        pdf_file: null,
      });
      synced.quote = true;
      quoteLen = qItems.length;
    }
  }

  const extra = nextItems.slice(quoteLen);
  if (!extra.length) return synced;
  const variations = await JobVariation.findAll({
    where: { job_id: job.id },
    order: [['sort_order', 'ASC'], ['id', 'ASC']],
  });
  if (!variationItemsMatch(variations, extra)) return synced;
  for (let i = 0; i < variations.length; i += 1) {
    await variations[i].update({ description: extra[i].description });
    synced.variations += 1;
  }
  return synced;
}

module.exports = {
  DESC_MAX,
  parseDraftLineDescriptions,
  syncLinkedWording,
  quoteItemsWereCopied,
};
