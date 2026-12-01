jest.mock('../models', () => ({
  Lead: { findAll: jest.fn() },
  Customer: { findByPk: jest.fn() },
  Job: { findAll: jest.fn(), create: jest.fn() },
  Quote: { findAll: jest.fn() },
  Invoice: { findByPk: jest.fn() },
}));
jest.mock('../invoiceFromJob', () => ({
  invoiceIdForJob: jest.fn(),
  createDraftForJob: jest.fn(),
}));
jest.mock('../invoicePayments', () => ({
  chargeAmount: jest.fn((inv) => Number(inv.due_now || inv.total || 0)),
  outstanding: jest.fn((inv) => Math.max(0, Number(inv.due_now || inv.total || 0) - Number(inv.amount_paid || 0))),
}));
jest.mock('../jobLifecycle', () => ({
  settleInvoicePaid: jest.fn(),
}));
jest.mock('../quoteExtras', () => ({
  jobValueFromQuote: jest.fn((q) => Number(q.total) || 0),
}));
jest.mock('../db', () => ({
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : { ...row }),
}));

const { Lead, Customer, Job, Quote, Invoice } = require('../models');
const invoiceFromJob = require('../invoiceFromJob');
const jobLifecycle = require('../jobLifecycle');
const { backfillLead, pickLiveQuote } = require('../backfillInvoicedPaid');

describe('backfillInvoicedPaid', () => {
  beforeEach(() => jest.clearAllMocks());

  test('pickLiveQuote prefers accepted over declined', () => {
    expect(pickLiveQuote([
      { id: 1, status: 'declined' },
      { id: 2, status: 'sent' },
      { id: 3, status: 'accepted' },
    ]).id).toBe(3);
  });

  test('Invoiced lead with a job and no invoice creates a draft', async () => {
    const job = { id: 6, status: 'PENDING', customer_id: 4, lead_id: 13, value: 50, completed_at: null, update: jest.fn() };
    Job.findAll.mockResolvedValue([job]);
    Quote.findAll.mockResolvedValue([]);
    Customer.findByPk.mockResolvedValue({ id: 4 });
    invoiceFromJob.invoiceIdForJob.mockResolvedValue(null);
    invoiceFromJob.createDraftForJob.mockResolvedValue({ id: 20, ref: 'INV-20', existing: false, created: { id: 20, ref: 'INV-20' } });
    Invoice.findByPk.mockResolvedValue({ id: 20, status: 'draft', due_now: 50, amount_paid: 0 });

    const result = await backfillLead({ id: 13, ref: 'L-0010', stage: 'INVOICED', customer_id: 4 });
    expect(invoiceFromJob.createDraftForJob).toHaveBeenCalled();
    expect(jobLifecycle.settleInvoicePaid).not.toHaveBeenCalled();
    expect(job.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'INVOICED' }));
    expect(result.actions.map((a) => a.kind)).toEqual(expect.arrayContaining(['create_invoice', 'job_status']));
  });

  test('Paid lead with an unpaid invoice records payment only', async () => {
    const job = { id: 6, status: 'INVOICED', customer_id: 4, lead_id: 13, value: 50, completed_at: null, update: jest.fn() };
    const invoice = { id: 20, status: 'sent', due_now: 50, amount_paid: 0, toJSON() { return { ...this }; } };
    Job.findAll.mockResolvedValue([job]);
    Quote.findAll.mockResolvedValue([]);
    Customer.findByPk.mockResolvedValue({ id: 4 });
    invoiceFromJob.invoiceIdForJob.mockResolvedValue({ id: 20, ref: 'INV-20' });
    Invoice.findByPk.mockResolvedValue(invoice);

    const result = await backfillLead({ id: 13, ref: 'L-0010', stage: 'PAID', customer_id: 4 });
    expect(invoiceFromJob.createDraftForJob).not.toHaveBeenCalled();
    expect(jobLifecycle.settleInvoicePaid).toHaveBeenCalledWith(invoice, job, null);
    expect(result.actions.some((a) => a.kind === 'record_payment')).toBe(true);
  });

  test('Paid lead with no job creates one from the quote then invoices and pays', async () => {
    Job.findAll.mockResolvedValue([]);
    Quote.findAll.mockResolvedValue([{ id: 2, status: 'accepted', title: 'Felt', total: 50 }]);
    Customer.findByPk.mockResolvedValue({ id: 4, address: '1 Test' });
    const createdJob = { id: 9, status: 'PENDING', value: 50, completed_at: null, update: jest.fn() };
    Job.create.mockResolvedValue(createdJob);
    invoiceFromJob.invoiceIdForJob.mockResolvedValue(null);
    invoiceFromJob.createDraftForJob.mockResolvedValue({ id: 21, ref: 'INV-21', existing: false, created: { id: 21, status: 'draft' } });
    Invoice.findByPk.mockResolvedValue({ id: 21, status: 'draft', due_now: 50, amount_paid: 0, toJSON() { return { ...this }; } });

    const result = await backfillLead({ id: 13, ref: 'L-0010', stage: 'PAID', customer_id: 4 });
    expect(Job.create).toHaveBeenCalled();
    expect(invoiceFromJob.createDraftForJob).toHaveBeenCalled();
    expect(jobLifecycle.settleInvoicePaid).toHaveBeenCalled();
    expect(result.actions.map((a) => a.kind)).toEqual(expect.arrayContaining(['create_job', 'create_invoice', 'record_payment']));
  });

  test('already paid invoice is left alone', async () => {
    const job = { id: 6, status: 'PAID', customer_id: 4, lead_id: 13, value: 50, completed_at: new Date(), update: jest.fn() };
    Job.findAll.mockResolvedValue([job]);
    Quote.findAll.mockResolvedValue([]);
    Customer.findByPk.mockResolvedValue({ id: 4 });
    invoiceFromJob.invoiceIdForJob.mockResolvedValue({ id: 20, ref: 'INV-20' });
    Invoice.findByPk.mockResolvedValue({
      id: 20, status: 'paid', due_now: 50, amount_paid: 50, toJSON() { return { ...this }; },
    });

    const result = await backfillLead({ id: 13, ref: 'L-0010', stage: 'PAID', customer_id: 4 });
    expect(jobLifecycle.settleInvoicePaid).not.toHaveBeenCalled();
    expect(result.actions).toEqual([]);
  });

  test('dry-run does not write', async () => {
    Job.findAll.mockResolvedValue([]);
    Quote.findAll.mockResolvedValue([{ id: 2, status: 'sent', title: 'Felt', total: 50 }]);
    Customer.findByPk.mockResolvedValue({ id: 4 });
    const result = await backfillLead(
      { id: 13, ref: 'L-0009', stage: 'INVOICED', customer_id: 4 },
      { dryRun: true },
    );
    expect(Job.create).not.toHaveBeenCalled();
    expect(invoiceFromJob.createDraftForJob).not.toHaveBeenCalled();
    expect(result.actions.some((a) => a.kind === 'create_job' && a.dry)).toBe(true);
  });
});
