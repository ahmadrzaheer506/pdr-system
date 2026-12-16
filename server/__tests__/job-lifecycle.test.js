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
  CONVERTED_PIPELINE_STAGES: ['WON', 'UNSCHEDULED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'INVOICED', 'PAID'],
}));
jest.mock('../services/taskEngine', () => ({
  resolveRule: jest.fn(async () => {}),
}));

const { Invoice, Job } = require('../models');
const jobLifecycle = require('../jobLifecycle');
const invoiceFromJob = require('../invoiceFromJob');
const invoicePayments = require('../invoicePayments');
const { setStage, resolveLeadForCustomer } = require('../services/pipeline');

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

describe('jobLifecycle lead promotion from job status', () => {
  beforeEach(() => jest.clearAllMocks());

  const job = {
    id: 4,
    title: 'ff',
    customer_id: 9,
    lead_id: 2,
  };

  test('In Progress on the job moves a Scheduled lead to In Progress', async () => {
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'SCHEDULED' });
    await jobLifecycle.onJobStatusAdvanced(job, 'IN_PROGRESS', 1);
    expect(setStage).toHaveBeenCalledWith(
      9,
      'IN_PROGRESS',
      1,
      'Job "ff" → IN_PROGRESS',
      { leadId: 2 },
    );
  });

  test('Completed and Invoiced also move the lead forward', async () => {
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'IN_PROGRESS' });
    await jobLifecycle.promoteLeadForJobStatus(job, 'COMPLETED', 1);
    expect(setStage).toHaveBeenCalledWith(9, 'COMPLETED', 1, expect.any(String), { leadId: 2 });

    setStage.mockClear();
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'COMPLETED' });
    await jobLifecycle.promoteLeadForJobStatus(job, 'INVOICED', 1);
    expect(setStage).toHaveBeenCalledWith(9, 'INVOICED', 1, expect.any(String), { leadId: 2 });
  });

  test('does not pull a later lead backwards', async () => {
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'COMPLETED' });
    await jobLifecycle.promoteLeadForJobStatus(job, 'IN_PROGRESS', 1);
    expect(setStage).not.toHaveBeenCalled();
  });

  test('sending an invoice moves an In Progress lead to Invoiced', async () => {
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'IN_PROGRESS' });
    await jobLifecycle.promoteLeadForJobStatus(
      job,
      'INVOICED',
      1,
      'Invoice INV-2026-0019 sent via whatsapp',
    );
    expect(setStage).toHaveBeenCalledWith(
      9,
      'INVOICED',
      1,
      'Invoice INV-2026-0019 sent via whatsapp',
      { leadId: 2 },
    );
  });

  test('does not move Lost or a sales-stage lead', async () => {
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'LOST' });
    await jobLifecycle.promoteLeadForJobStatus(job, 'IN_PROGRESS', 1);
    expect(setStage).not.toHaveBeenCalled();

    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'QUOTED' });
    await jobLifecycle.promoteLeadForJobStatus(job, 'IN_PROGRESS', 1);
    expect(setStage).not.toHaveBeenCalled();
  });
});
