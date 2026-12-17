jest.mock('../models', () => ({
  Invoice: { findOne: jest.fn() },
  JobVariation: { findAll: jest.fn() },
}));
jest.mock('../db', () => ({
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : row),
  getSetting: jest.fn(async (key) => (key === 'uk' ? { vat_registered: true } : null)),
}));
jest.mock('../services/ukTax', () => ({
  documentTotals: jest.fn(() => ({
    calc: { grand_total: 1180 },
    cols: {
      subtotal: 1180,
      vat_amount: 0,
      grand_total: 1180,
      vat_treatment: 'standard',
      labour_total: 1180,
      materials_total: 0,
      vat_breakdown: [],
      cis_applies: false,
      cis_rate: 20,
      cis_deduction: 0,
      retention_percent: 0,
      retention_amount: 0,
      due_now: 1180,
      provisional_sums_in_total: false,
    },
  })),
}));

const { Invoice, JobVariation } = require('../models');
const invoiceFromJob = require('../invoiceFromJob');

describe('invoiceFromJob (requirement 11.1)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('copies quote lines then appends each variation as qty 1 standard labour', () => {
    const lines = invoiceFromJob.linesForJobInvoice(
      { title: 'Re-roof', value: 5000 },
      { items: [{ description: 'Labour', qty: 2, unit_price: 400, vat_code: 'standard', kind: 'labour' }] },
      [{ description: 'Lead soakers', amount: 180 }],
    );
    expect(lines).toEqual([
      { description: 'Labour', qty: 2, unit_price: 400, vat_code: 'standard', kind: 'labour' },
      { description: 'Lead soakers', qty: 1, unit_price: 180, vat_code: 'standard', kind: 'labour' },
    ]);
  });

  test('falls back to job title and value when the quote has no items', () => {
    expect(invoiceFromJob.linesForJobInvoice({ title: 'Porch', value: 400 }, null, [])).toEqual([
      { description: 'Porch', qty: 1, unit_price: 400 },
    ]);
  });

  test('uses job value when quote lines exist but total £0', () => {
    expect(invoiceFromJob.linesForJobInvoice(
      { title: 'Re-roof', value: 5200 },
      { items: [{ description: 'Labour', qty: 1, unit_price: 0 }] },
      [],
    )).toEqual([
      { description: 'Re-roof', qty: 1, unit_price: 5200 },
    ]);
  });

  test('invoiceIdForJob returns the existing row or null', async () => {
    Invoice.findOne.mockResolvedValue({ id: 12, ref: 'INV-1' });
    expect(await invoiceFromJob.invoiceIdForJob(8)).toEqual({ id: 12, ref: 'INV-1' });
    Invoice.findOne.mockResolvedValue(null);
    expect(await invoiceFromJob.invoiceIdForJob(8)).toBe(null);
  });

  test('linesFromJobRecord loads variations from the job', async () => {
    JobVariation.findAll.mockResolvedValue([
      { description: 'Lead soakers', amount: 180, sort_order: 0 },
    ]);
    const lines = await invoiceFromJob.linesFromJobRecord(
      { id: 8, title: 'Re-roof', value: 5000 },
      { items: [{ description: 'Labour', qty: 1, unit_price: 1000 }] },
    );
    expect(lines[1]).toEqual({
      description: 'Lead soakers',
      qty: 1,
      unit_price: 180,
      vat_code: 'standard',
      kind: 'labour',
    });
  });

  test('syncOpenInvoiceFromQuote updates draft invoices and skips issued or paid ones', async () => {
    const paid = { id: 12, ref: 'INV-1', status: 'paid', update: jest.fn() };
    Invoice.findOne.mockResolvedValue(paid);
    const skipped = await invoiceFromJob.syncOpenInvoiceFromQuote(
      { id: 8, title: 'Re-roof', value: 5000 },
      { items: [{ description: 'Labour', qty: 1, unit_price: 1000 }] },
      { customer_type: 'domestic' },
    );
    expect(skipped).toEqual({ updated: false, skipped: 'paid', id: 12, ref: 'INV-1' });
    expect(paid.update).not.toHaveBeenCalled();

    const sent = { id: 14, ref: 'INV-3', status: 'sent', update: jest.fn() };
    Invoice.findOne.mockResolvedValue(sent);
    const skippedSent = await invoiceFromJob.syncOpenInvoiceFromQuote(
      { id: 8, title: 'Re-roof', value: 5000 },
      { items: [{ description: 'Labour', qty: 1, unit_price: 1000 }] },
      { customer_type: 'domestic' },
    );
    expect(skippedSent.skipped).toBe('sent');
    expect(sent.update).not.toHaveBeenCalled();

    const draft = { id: 13, ref: 'INV-2', status: 'draft', update: jest.fn() };
    Invoice.findOne.mockResolvedValue(draft);
    JobVariation.findAll.mockResolvedValue([]);
    const synced = await invoiceFromJob.syncOpenInvoiceFromQuote(
      { id: 8, title: 'Re-roof', value: 5000 },
      { items: [{ description: 'Labour', qty: 1, unit_price: 1000 }] },
      { customer_type: 'domestic' },
    );
    expect(synced.updated).toBe(true);
    expect(draft.update).toHaveBeenCalledWith(expect.objectContaining({
      total: 1180,
      pdf_file: null,
    }));
  });
});
