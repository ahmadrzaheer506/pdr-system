const {
  parseDraftLineDescriptions,
  quoteItemsWereCopied,
  syncLinkedWording,
} = require('../invoiceLineDescriptions');

jest.mock('../models', () => ({
  Job: { findByPk: jest.fn(), update: jest.fn() },
  Quote: { findByPk: jest.fn() },
  JobVariation: { findAll: jest.fn() },
}));

const { Job, Quote, JobVariation } = require('../models');

const LINE = { description: 'Slipped slates', qty: 1, unit_price: 445, vat_code: 'standard', kind: 'labour' };

describe('invoice line descriptions', () => {
  beforeEach(() => jest.clearAllMocks());

  test('rewrites wording on a draft without touching qty or price when they are omitted', () => {
    const parsed = parseDraftLineDescriptions(
      { status: 'draft', items: [LINE] },
      { items: [{ description: 'Installed x3 slates\nTower scaffolding erected' }] },
    );
    expect(parsed.items[0].description).toBe('Installed x3 slates\nTower scaffolding erected');
    expect(parsed.items[0].qty).toBe(1);
    expect(parsed.items[0].unit_price).toBe(445);
  });

  test('updates qty and unit price on a draft', () => {
    const parsed = parseDraftLineDescriptions(
      { status: 'draft', items: [LINE] },
      { items: [{ description: LINE.description, qty: 2, unit_price: 120 }] },
    );
    expect(parsed.items[0].qty).toBe(2);
    expect(parsed.items[0].unit_price).toBe(120);
  });

  test('rejects sent invoices, empty wording, and a changed line count', () => {
    expect(parseDraftLineDescriptions({ status: 'sent', items: [LINE] }, { items: [{ description: 'x' }] }).error)
      .toMatch(/draft invoice/);
    expect(parseDraftLineDescriptions({ status: 'draft', items: [LINE] }, { items: [{ description: '   ' }] }).error)
      .toMatch(/needs a description/);
    expect(parseDraftLineDescriptions({ status: 'draft', items: [LINE] }, { items: [LINE, LINE] }).error)
      .toMatch(/same number/);
  });

  test('detects quote lines that were copied onto the invoice', () => {
    expect(quoteItemsWereCopied([LINE], [{ ...LINE, description: 'New wording' }])).toBe(true);
    expect(quoteItemsWereCopied([LINE, LINE], [{ ...LINE }])).toBe(false);
    expect(quoteItemsWereCopied([LINE], [{ ...LINE, unit_price: 10 }])).toBe(false);
  });

  test('updates the linked quote and matching variations', async () => {
    const quoteUpdate = jest.fn();
    const variationUpdate = jest.fn();
    Job.findByPk.mockResolvedValue({ id: 7, quote_id: 9 });
    Quote.findByPk.mockResolvedValue({
      items: [LINE],
      update: quoteUpdate,
    });
    JobVariation.findAll.mockResolvedValue([
      { amount: 165, update: variationUpdate },
    ]);
    const next = [
      { ...LINE, description: 'Installed x3 slates' },
      { description: 'Extra outlet', qty: 1, unit_price: 165, vat_code: 'standard', kind: 'labour' },
    ];
    const synced = await syncLinkedWording({ job_id: 7 }, next);
    expect(synced).toEqual({ quote: true, variations: 1 });
    expect(quoteUpdate).toHaveBeenCalledWith(expect.objectContaining({
      items: [expect.objectContaining({ description: 'Installed x3 slates', unit_price: 445 })],
      pdf_file: null,
    }));
    expect(variationUpdate).toHaveBeenCalledWith({ description: 'Extra outlet', amount: 165 });
    expect(Job.update).toHaveBeenCalled();
  });

  test('does not rewrite a quote when the invoice used a job-title fallback', async () => {
    const quoteUpdate = jest.fn();
    Job.findByPk.mockResolvedValue({ id: 7, quote_id: 9 });
    Quote.findByPk.mockResolvedValue({
      items: [LINE, { ...LINE, description: 'Felt', unit_price: 1000 }],
      update: quoteUpdate,
    });
    JobVariation.findAll.mockResolvedValue([]);
    const synced = await syncLinkedWording(
      { job_id: 7 },
      [{ description: 'Re-roof', qty: 1, unit_price: 5000 }],
    );
    expect(synced.quote).toBe(false);
    expect(quoteUpdate).not.toHaveBeenCalled();
  });
});
