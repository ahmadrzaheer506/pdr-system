jest.mock('../models', () => ({
  Followup: { update: jest.fn(), create: jest.fn(), findAll: jest.fn(), count: jest.fn(), findByPk: jest.fn(), findOne: jest.fn() },
  Quote: { findAll: jest.fn(), findByPk: jest.fn() },
  Customer: { findByPk: jest.fn() },
  Message: { findOne: jest.fn() },
  Job: { findOne: jest.fn() },
}));
jest.mock('../db', () => ({
  getSetting: jest.fn(),
  money: (n) => `£${n}`,
  plain: (row) => row,
}));
jest.mock('../services/pipeline', () => ({
  logActivity: jest.fn(),
  setStage: jest.fn(),
  resolveLeadForCustomer: jest.fn(async () => null),
}));
jest.mock('../services/messenger', () => ({
  sendToCustomer: jest.fn(),
}));
jest.mock('../services/taskEngine', () => ({
  ensureQuoteFollowupTask: jest.fn(async () => 44),
  resolveQuoteFollowupTask: jest.fn(),
}));

const { Followup, Quote, Message, Customer, Job } = require('../models');
const { getSetting } = require('../db');
const { logActivity, setStage } = require('../services/pipeline');
const { sendToCustomer } = require('../services/messenger');
const consent = require('../services/whatsappConsent');
const { processDue } = require('../services/followups');

function consentError(code) {
  return Object.assign(new Error('blocked by consent'), { code, consentBlocked: true });
}

function dueStep(overrides = {}) {
  return {
    id: 71,
    quote_id: 4,
    customer_id: 9,
    step: 1,
    channel: 'whatsapp',
    body_template: 'Hi {name}, checking on {ref}',
    Quote: {
      id: 4, ref: 'Q-4', title: 'Felt overlay', total: 1200, status: 'sent', lead_id: 40,
      sent_at: new Date('2026-09-01T00:00:00Z'),
    },
    Customer: { name: 'Dave Whitfield' },
    save: jest.fn(),
    ...overrides,
  };
}

describe('automatic WhatsApp follow-ups need WhatsApp permission', () => {
  const ORIG_TEMPLATE = process.env.WHATSAPP_TEMPLATE_FOLLOWUP;

  afterAll(() => {
    if (ORIG_TEMPLATE === undefined) delete process.env.WHATSAPP_TEMPLATE_FOLLOWUP;
    else process.env.WHATSAPP_TEMPLATE_FOLLOWUP = ORIG_TEMPLATE;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    sendToCustomer.mockReset();
    delete process.env.WHATSAPP_TEMPLATE_FOLLOWUP;
    Followup.update.mockResolvedValue([0]);
    Message.findOne.mockResolvedValue(null);
    Job.findOne.mockResolvedValue(null);
    Quote.findByPk.mockImplementation(async (id) => ({ id, status: 'sent' }));
    Customer.findByPk.mockResolvedValue({ stage: 'QUOTED' });
    getSetting.mockResolvedValue({ enabled: true, email_subject: 'Re {ref}', steps: [] });
  });

  test('a WhatsApp step asks the messenger to require opt-in', async () => {
    const row = dueStep();
    Followup.findAll.mockResolvedValue([row]);
    sendToCustomer.mockResolvedValue({ messageId: 1 });

    expect(await processDue()).toBe(1);
    expect(sendToCustomer).toHaveBeenCalledTimes(1);
    expect(sendToCustomer).toHaveBeenCalledWith(9, 'whatsapp', 'Hi Dave, checking on Q-4', {
      template: 'quote_followup',
      templateParams: ['Dave', 'Felt overlay'],
      leadId: 40,
      requireWhatsAppOptIn: true,
    });
    expect(row.status).toBe('sent');
    expect(row.channel).toBe('whatsapp');
    expect(logActivity).toHaveBeenCalledWith(9, null, 'followup_sent', expect.stringMatching(/via whatsapp/));
  });

  test('with no WhatsApp opt-in the step is sent by email instead', async () => {
    const row = dueStep();
    Followup.findAll.mockResolvedValue([row]);
    sendToCustomer
      .mockRejectedValueOnce(consentError(consent.NO_OPT_IN_CODE))
      .mockResolvedValueOnce({ messageId: 2 });

    expect(await processDue()).toBe(1);
    expect(sendToCustomer).toHaveBeenNthCalledWith(2, 9, 'email', 'Hi Dave, checking on Q-4', {
      subject: 'Re Q-4',
      leadId: 40,
    });
    expect(row.status).toBe('sent');
    expect(row.channel).toBe('email');
    expect(row.message).toBe('Hi Dave, checking on Q-4');
    expect(logActivity).toHaveBeenCalledWith(9, null, 'followup_rerouted', expect.stringMatching(/by email instead of WhatsApp - no WhatsApp opt-in/));
    expect(logActivity).toHaveBeenCalledWith(9, null, 'followup_sent', expect.stringMatching(/via email/));
    expect(setStage).toHaveBeenCalledWith(9, 'FOLLOW_UP', null, expect.any(String), expect.any(Object));
  });

  test('after an opt-out the step is sent by email and says why', async () => {
    const row = dueStep();
    Followup.findAll.mockResolvedValue([row]);
    sendToCustomer
      .mockRejectedValueOnce(consentError(consent.OPTED_OUT_CODE))
      .mockResolvedValueOnce({ messageId: 2 });

    expect(await processDue()).toBe(1);
    expect(row.channel).toBe('email');
    expect(logActivity).toHaveBeenCalledWith(9, null, 'followup_rerouted', expect.stringMatching(/customer opted out of WhatsApp/));
  });

  test('with no opt-in and no email the step is skipped, not sent', async () => {
    const row = dueStep();
    Followup.findAll.mockResolvedValue([row]);
    sendToCustomer
      .mockRejectedValueOnce(consentError(consent.NO_OPT_IN_CODE))
      .mockRejectedValueOnce(new Error('Customer has no email address on record'));

    expect(await processDue()).toBe(0);
    expect(row.status).toBe('cancelled');
    expect(row.stop_reason).toMatch(/^skipped: no WhatsApp opt-in; email not sent \(Customer has no email address on record\)/);
    expect(row.channel).toBe('whatsapp');
    expect(row.save).toHaveBeenCalledTimes(1);
    expect(logActivity).toHaveBeenCalledWith(9, null, 'followup_skipped', expect.stringMatching(/not sent - no WhatsApp opt-in/));
    expect(setStage).not.toHaveBeenCalled();
  });

  test('a skipped step does not stop the next due step from being processed', async () => {
    const skipped = dueStep({ id: 71 });
    const emailStep = dueStep({ id: 72, quote_id: 5, customer_id: 10, step: 2, channel: 'email', Quote: {
      id: 5, ref: 'Q-5', title: 'Ridge repair', total: 300, status: 'sent', lead_id: null,
      sent_at: new Date('2026-09-01T00:00:00Z'),
    } });
    Followup.findAll.mockResolvedValue([skipped, emailStep]);
    sendToCustomer
      .mockRejectedValueOnce(consentError(consent.NO_OPT_IN_CODE))
      .mockRejectedValueOnce(new Error('Customer has no email address on record'))
      .mockResolvedValueOnce({ messageId: 3 });

    expect(await processDue()).toBe(1);
    expect(skipped.status).toBe('cancelled');
    expect(emailStep.status).toBe('sent');
  });

  test('an ordinary WhatsApp failure is still a failed step, with no email retry', async () => {
    const row = dueStep();
    Followup.findAll.mockResolvedValue([row]);
    sendToCustomer.mockRejectedValueOnce(Object.assign(new Error('template paused'), { graphCode: 132015 }));

    expect(await processDue()).toBe(0);
    expect(sendToCustomer).toHaveBeenCalledTimes(1);
    expect(row.status).toBe('cancelled');
    expect(row.stop_reason).toBe('send failed: template paused');
    expect(logActivity).toHaveBeenCalledWith(9, null, 'followup_failed', expect.stringMatching(/template paused/));
  });

  test('an email step is sent exactly as before, with no opt-in option', async () => {
    const row = dueStep({ channel: 'email' });
    Followup.findAll.mockResolvedValue([row]);
    sendToCustomer.mockResolvedValue({ messageId: 1 });

    expect(await processDue()).toBe(1);
    expect(sendToCustomer).toHaveBeenCalledTimes(1);
    expect(sendToCustomer).toHaveBeenCalledWith(9, 'email', 'Hi Dave, checking on Q-4', {
      subject: 'Re Q-4',
      leadId: 40,
    });
  });
});
