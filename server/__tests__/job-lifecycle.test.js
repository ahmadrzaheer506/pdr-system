jest.mock('../models', () => ({
  Job: { findAll: jest.fn() },
  Invoice: { findAll: jest.fn(), findOne: jest.fn(), findByPk: jest.fn() },
  Customer: { findByPk: jest.fn() },
  Quote: { findByPk: jest.fn() },
}));
jest.mock('../invoiceFromJob', () => ({
  createDraftForJob: jest.fn(),
}));
jest.mock('../invoicePayments', () => ({
  chargeAmount: jest.fn((inv) => Number(inv.due_now || inv.total || inv.job_value || 0)),
  outstanding: jest.fn((inv) => Math.max(0, Number(inv.due_now || 0) - Number(inv.amount_paid || 0))),
  canRecordPayment: jest.fn((status) => status !== 'paid'),
  recordPayment: jest.fn(),
}));
jest.mock('../db', () => ({
  todayStr: () => '2026-11-30',
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : { ...row }),
}));
jest.mock('../services/pipeline', () => ({
  setStage: jest.fn(async () => 'PAID'),
  resolveLeadForCustomer: jest.fn(async () => ({ id: 2, stage: 'COMPLETED' })),
}));
jest.mock('../services/taskEngine', () => ({
  resolveRule: jest.fn(async () => {}),
}));

const { Invoice, Job } = require('../models');
const jobLifecycle = require('../jobLifecycle');
const invoiceFromJob = require('../invoiceFromJob');
const invoicePayments = require('../invoicePayments');

describe('jobLifecycle unscheduled and paid', () => {
  beforeEach(() => jest.clearAllMocks());

  test('unscheduledWhere keeps PENDING jobs that have no invoice', async () => {
    Invoice.findAll.mockResolvedValue([{ job_id: 8 }, { job_id: 8 }, { job_id: 9 }]);
    expect(await jobLifecycle.unscheduledWhere()).toEqual({
      status: 'PENDING',
      id: { [require('sequelize').Op.notIn]: [8, 9] },
    });
  });

  test('syncJobsToStage advances pending jobs to PAID and settles the invoice', async () => {
    const job = {
      id: 4,
      title: 'Re-roof',
      status: 'PENDING',
      customer_id: 9,
      lead_id: 2,
      value: 2400,
      completed_at: null,
      update: jest.fn(async function patch(fields) { Object.assign(this, fields); }),
    };
    Job.findAll.mockResolvedValue([job]);
    const invoice = {
      id: 12,
      status: 'draft',
      due_now: 2400,
      total: 2400,
      amount_paid: 0,
      paid_at: null,
      update: jest.fn(async function patch(fields) { Object.assign(this, fields); }),
      toJSON() { return { ...this }; },
    };
    Invoice.findOne.mockResolvedValue(invoice);
    invoicePayments.recordPayment.mockResolvedValue({
      cols: { amount_paid: 2400, status: 'paid', paid_at: new Date() },
    });

    await jobLifecycle.syncJobsToStage(9, 'PAID', 1, 2);
    expect(invoicePayments.recordPayment).toHaveBeenCalled();
    expect(job.status).toBe('PAID');
  });

  test('onJobStatusAdvanced creates an invoice when none exists', async () => {
    const job = {
      id: 4,
      title: 'Guttering',
      status: 'PAID',
      customer_id: 9,
      lead_id: 2,
      value: 800,
      completed_at: null,
      update: jest.fn(),
    };
    Invoice.findOne.mockResolvedValue(null);
    invoiceFromJob.createDraftForJob.mockResolvedValue({ id: 55, ref: 'INV-1' });
    Invoice.findByPk.mockResolvedValue({
      id: 55,
      status: 'draft',
      due_now: 800,
      total: 800,
      amount_paid: 0,
      update: jest.fn(),
      toJSON() { return { ...this }; },
    });
    invoicePayments.recordPayment.mockResolvedValue({
      cols: { amount_paid: 800, status: 'paid' },
    });

    await jobLifecycle.onJobStatusAdvanced(job, 'PAID', 1);
    expect(invoiceFromJob.createDraftForJob).toHaveBeenCalled();
  });
});
