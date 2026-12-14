jest.mock('../models', () => ({
  Customer: { findByPk: jest.fn(), findAll: jest.fn(), update: jest.fn() },
  Lead: { findOne: jest.fn(), findAll: jest.fn(), update: jest.fn() },
  Activity: { create: jest.fn() },
  StageHistory: { create: jest.fn() },
}));
jest.mock('../services/followups', () => ({
  stopFollowupsForLeadQuotes: jest.fn(async () => 0),
}));

const { Customer, Lead, Activity, StageHistory } = require('../models');
const { stopFollowupsForLeadQuotes } = require('../services/followups');
const { STAGES, STAGE_LABELS, setStage, syncStageForCreatedJob, sumPipelineBoardTotals, canPromoteToScheduled } = require('../services/pipeline');

describe('pipeline stages (requirement 4.1)', () => {
  test('keeps all current columns including Paid as the last stage', () => {
    expect(STAGES).toEqual([
      'ENQUIRY',
      'SITE_VISIT_BOOKED',
      'QUOTE_PENDING',
      'QUOTED',
      'FOLLOW_UP',
      'WON',
      'LOST',
      'UNSCHEDULED',
      'SCHEDULED',
      'IN_PROGRESS',
      'COMPLETED',
      'INVOICED',
      'PAID',
    ]);
    expect(STAGES).toHaveLength(13);
    expect(STAGE_LABELS.UNSCHEDULED).toBe('Unscheduled');
    expect(STAGE_LABELS.PAID).toBe('Paid');
    expect(STAGE_LABELS.INVOICED).toBe('Invoiced');
    expect(canPromoteToScheduled('WON')).toBe(true);
    expect(canPromoteToScheduled('UNSCHEDULED')).toBe(true);
    expect(canPromoteToScheduled('SCHEDULED')).toBe(false);
  });
});

describe('sumPipelineBoardTotals (requirement 4.5)', () => {
  test('sums sent/draft value on Enquiry → Follow-up only', () => {
    const totals = sumPipelineBoardTotals({
      ENQUIRY: [{ pipeline_value: 1000 }],
      QUOTED: [{ pipeline_value: '500.5' }],
      FOLLOW_UP: [{ pipeline_value: 200 }],
      PAID: [{ pipeline_value: 8000 }],
      LOST: [{ pipeline_value: 400 }],
      WON: [{ pipeline_value: 300 }],
    });
    expect(totals.board).toBe(1700.5);
    expect(totals.byStage.ENQUIRY).toBe(1000);
    expect(totals.byStage.QUOTED).toBe(500.5);
    expect(totals.byStage.FOLLOW_UP).toBe(200);
    expect(totals.byStage.PAID).toBeNull();
    expect(totals.byStage.LOST).toBeNull();
    expect(totals.byStage.WON).toBeNull();
  });
});

describe('setStage (requirement 4.2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Lead.findAll.mockResolvedValue([]);
    Lead.update.mockResolvedValue([1]);
    StageHistory.create.mockResolvedValue({});
    Activity.create.mockResolvedValue({});
  });

  test('moves the enquiry, not every job on the customer, and writes stage_history', async () => {
    const customerSave = jest.fn();
    const leadSave = jest.fn();
    Customer.findByPk.mockResolvedValue({ id: 9, stage: 'WON', save: customerSave });
    Lead.findOne.mockResolvedValue({ id: 41, customer_id: 9, stage: 'ENQUIRY', save: leadSave });
    await setStage(9, 'PAID', 1, null, { leadId: 41 });
    expect(leadSave).toHaveBeenCalled();
    expect(customerSave).toHaveBeenCalled();
    expect(StageHistory.create).toHaveBeenCalledWith({
      customer_id: 9,
      lead_id: 41,
      from_stage: 'ENQUIRY',
      to_stage: 'PAID',
      user_id: 1,
    });
    expect(Activity.create).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'stage_change',
      detail: 'Stage: Enquiry → Paid',
    }));
  });

  test('same-column reorder does not write a history row', async () => {
    Customer.findByPk.mockResolvedValue({ id: 9, stage: 'ENQUIRY', save: jest.fn() });
    Lead.findOne.mockResolvedValue({ id: 9, customer_id: 9, stage: 'ENQUIRY', save: jest.fn() });
    Lead.findAll.mockResolvedValue([{ id: 2 }, { id: 3 }]);
    await setStage(9, 'ENQUIRY', 1, null, { beforeId: 3, leadId: 9 });
    expect(StageHistory.create).not.toHaveBeenCalled();
    expect(Activity.create).not.toHaveBeenCalled();
    expect(Lead.update).toHaveBeenCalledWith({ board_order: 0 }, { where: { id: 2 } });
    expect(Lead.update).toHaveBeenCalledWith({ board_order: 1 }, { where: { id: 9 } });
    expect(Lead.update).toHaveBeenCalledWith({ board_order: 2 }, { where: { id: 3 } });
  });

  test('two enquiries on the same customer keep independent stages', async () => {
    const customerSave = jest.fn();
    Customer.findByPk.mockResolvedValue({ id: 9, stage: 'ENQUIRY', save: customerSave });
    const first = { id: 40, customer_id: 9, stage: 'ENQUIRY', save: jest.fn() };
    const second = { id: 41, customer_id: 9, stage: 'ENQUIRY', save: jest.fn() };
    Lead.findOne.mockImplementation(async ({ where }) => {
      if (where.id === 40) return first;
      if (where.id === 41) return second;
      return null;
    });
    await setStage(9, 'LOST', 1, null, { leadId: 40 });
    expect(first.stage).toBe('LOST');
    expect(first.status).toBe('CLOSED');
    expect(first.save).toHaveBeenCalled();
    expect(second.stage).toBe('ENQUIRY');
    expect(second.save).not.toHaveBeenCalled();

    await setStage(9, 'UNSCHEDULED', 1, null, { leadId: 41 });
    expect(second.stage).toBe('UNSCHEDULED');
    expect(second.status).toBe('CONVERTED');
    expect(second.save).toHaveBeenCalled();
    expect(first.stage).toBe('LOST');
    expect(stopFollowupsForLeadQuotes).toHaveBeenCalledWith({
      customerId: 9,
      leadId: 40,
      reason: 'lead is LOST',
    });
    expect(stopFollowupsForLeadQuotes).toHaveBeenCalledWith({
      customerId: 9,
      leadId: 41,
      reason: 'lead is UNSCHEDULED',
    });
  });

  test('stops automatic quote follow-ups as soon as the enquiry is Won', async () => {
    Customer.findByPk.mockResolvedValue({ id: 9, stage: 'QUOTED', save: jest.fn() });
    Lead.findOne.mockResolvedValue({ id: 41, customer_id: 9, stage: 'QUOTED', save: jest.fn() });
    await setStage(9, 'WON', 1, 'Customer confirmed', { leadId: 41 });
    expect(stopFollowupsForLeadQuotes).toHaveBeenCalledWith({
      customerId: 9,
      leadId: 41,
      reason: 'lead is WON',
    });
  });
});

describe('syncStageForCreatedJob', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Customer.findByPk.mockResolvedValue({ id: 9, stage: 'WON', save: jest.fn() });
    Lead.findAll.mockResolvedValue([]);
  });

  test('moves a won lead to Unscheduled when a pending job is created', async () => {
    const lead = { id: 41, customer_id: 9, stage: 'WON', status: 'CONVERTED', save: jest.fn() };
    Lead.findOne.mockResolvedValue(lead);
    const stage = await syncStageForCreatedJob({
      customer_id: 9,
      lead_id: 41,
      title: 'Re-roof',
      status: 'PENDING',
    }, 1);
    expect(stage).toBe('UNSCHEDULED');
    expect(lead.stage).toBe('UNSCHEDULED');
    expect(StageHistory.create).toHaveBeenCalledWith(expect.objectContaining({
      to_stage: 'UNSCHEDULED',
      lead_id: 41,
    }));
  });

  test('does not pull a scheduled or later lead back to Unscheduled', async () => {
    Lead.findOne.mockResolvedValue({
      id: 41, customer_id: 9, stage: 'IN_PROGRESS', save: jest.fn(),
    });
    const stage = await syncStageForCreatedJob({
      customer_id: 9,
      lead_id: 41,
      title: 'Re-roof',
      status: 'PENDING',
    }, 1);
    expect(stage).toBe('IN_PROGRESS');
    expect(StageHistory.create).not.toHaveBeenCalled();
  });

  test('does not reshuffle a lead that is already Unscheduled', async () => {
    const lead = { id: 41, customer_id: 9, stage: 'UNSCHEDULED', save: jest.fn() };
    Lead.findOne.mockResolvedValue(lead);
    Lead.update.mockResolvedValue([1]);
    const stage = await syncStageForCreatedJob({
      customer_id: 9,
      lead_id: 41,
      title: 'Extra work',
      status: 'PENDING',
    }, 1);
    expect(stage).toBe('UNSCHEDULED');
    expect(lead.save).not.toHaveBeenCalled();
    expect(StageHistory.create).not.toHaveBeenCalled();
    expect(Lead.update).not.toHaveBeenCalled();
  });

  test('falls back to the latest lead when the job lead is missing', async () => {
    const latest = { id: 41, customer_id: 9, stage: 'WON', status: 'CONVERTED', save: jest.fn() };
    Lead.findOne.mockImplementation(async ({ where }) => {
      if (where && where.id === 99) return null;
      return latest;
    });
    const stage = await syncStageForCreatedJob({
      customer_id: 9,
      lead_id: 99,
      title: 'Re-roof',
      status: 'PENDING',
    }, 1);
    expect(stage).toBe('UNSCHEDULED');
    expect(latest.stage).toBe('UNSCHEDULED');
  });

  test('moves to Scheduled when the new job already has dates', async () => {
    const lead = { id: 41, customer_id: 9, stage: 'WON', status: 'CONVERTED', save: jest.fn() };
    Lead.findOne.mockResolvedValue(lead);
    const stage = await syncStageForCreatedJob({
      customer_id: 9,
      lead_id: 41,
      title: 'Re-roof',
      status: 'SCHEDULED',
      start_date: '2026-12-08',
    }, 1);
    expect(stage).toBe('SCHEDULED');
    expect(lead.stage).toBe('SCHEDULED');
  });
});
