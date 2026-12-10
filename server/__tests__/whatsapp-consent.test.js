jest.mock('../models', () => ({
  WhatsAppConsent: {
    findOne: jest.fn(),
    findAll: jest.fn(),
    create: jest.fn(),
    destroy: jest.fn(),
  },
  WhatsAppThread: { findOne: jest.fn(), findAll: jest.fn() },
  Message: { findOne: jest.fn() },
  logIntegrationEvent: jest.fn(),
}));

const { WhatsAppConsent, WhatsAppThread, Message } = require('../models');
const consent = require('../services/whatsappConsent');

function consentRow(fields) {
  const row = {
    id: 1,
    source: 'office',
    user_id: null,
    updated_at: '2026-12-09T10:00:00.000Z',
    ...fields,
  };
  row.update = jest.fn(async (patch) => { Object.assign(row, patch); return row; });
  return row;
}

describe('WhatsApp consent keywords', () => {
  test('whole-message STOP words are an opt-out, whatever the case or punctuation', () => {
    for (const text of ['STOP', 'stop', ' Stop. ', 'Stop!', 'UNSUBSCRIBE', 'opt out', 'OPT-OUT', 'stop all', 'STOPALL']) {
      expect(consent.keywordIntent(text)).toBe('opt_out');
    }
  });

  test('START words are an opt-in', () => {
    for (const text of ['START', 'start', 'Unstop', 'subscribe', 'opt in']) {
      expect(consent.keywordIntent(text)).toBe('opt_in');
    }
  });

  test('roofing messages that merely contain a keyword are not consent changes', () => {
    for (const text of [
      'Stop the leak please',
      'Can you stop by on Tuesday?',
      'When can you start?',
      'Please cancel my visit',
      'CANCEL',
      'END',
      'QUIT',
      'Leak in the bedroom',
      '',
      null,
      undefined,
    ]) {
      expect(consent.keywordIntent(text)).toBeNull();
    }
  });
});

describe('WhatsApp consent phone key', () => {
  test('UK numbers in any format share one key, matching the inbox thread key', () => {
    expect(consent.phoneKey('+447700900100')).toBe('07700900100');
    expect(consent.phoneKey('07700 900100')).toBe('07700900100');
    expect(consent.phoneKey('447700900100')).toBe('07700900100');
  });

  test('non-UK numbers keep their digits', () => {
    expect(consent.phoneKey('+923069158103')).toBe('923069158103');
    expect(consent.phoneKey('923069158103')).toBe('923069158103');
  });

  test('empty input has no key', () => {
    expect(consent.phoneKey('')).toBe('');
    expect(consent.phoneKey(null)).toBe('');
  });
});

describe('recordConsent', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  test('creates a row keyed by the normalised phone', async () => {
    WhatsAppConsent.findOne.mockResolvedValue(null);
    WhatsAppConsent.create.mockImplementation(async (row) => consentRow(row));
    const result = await consent.recordConsent({ phone: '+447700900100', status: 'opted_out', source: 'keyword' });
    expect(WhatsAppConsent.create).toHaveBeenCalledWith({
      phone: '07700900100',
      status: 'opted_out',
      source: 'keyword',
      user_id: null,
    });
    expect(result.changed).toBe(true);
    expect(result.consent.status).toBe('opted_out');
  });

  test('updates an existing row and records who changed it', async () => {
    const row = consentRow({ phone: '07700900100', status: 'opted_out', source: 'keyword' });
    WhatsAppConsent.findOne.mockResolvedValue(row);
    const result = await consent.recordConsent({ phone: '07700 900100', status: 'opted_in', source: 'office', userId: 3 });
    expect(row.update).toHaveBeenCalledWith({ status: 'opted_in', source: 'office', user_id: 3 });
    expect(result.changed).toBe(true);
    expect(WhatsAppConsent.create).not.toHaveBeenCalled();
  });

  test('is a no-op when the status is already the same', async () => {
    const row = consentRow({ phone: '07700900100', status: 'opted_out', source: 'keyword' });
    WhatsAppConsent.findOne.mockResolvedValue(row);
    const result = await consent.recordConsent({ phone: '07700900100', status: 'opted_out', source: 'office' });
    expect(result.changed).toBe(false);
    expect(row.update).not.toHaveBeenCalled();
  });

  test('a website form never overrides an opt-out', async () => {
    const row = consentRow({ phone: '07700900100', status: 'opted_out', source: 'keyword' });
    WhatsAppConsent.findOne.mockResolvedValue(row);
    const result = await consent.recordConsent({ phone: '07700900100', status: 'opted_in', source: 'website' });
    expect(result).toEqual({ skipped: 'opted_out' });
    expect(row.update).not.toHaveBeenCalled();
  });

  test('rejects bad input without touching the database', async () => {
    expect(await consent.recordConsent({ phone: '', status: 'opted_out' })).toMatchObject({ status: 400 });
    expect(await consent.recordConsent({ phone: '07700900100', status: 'maybe' })).toMatchObject({ status: 400 });
    expect(await consent.recordConsent({ phone: '07700900100', status: 'opted_in', source: 'guess' })).toMatchObject({ status: 400 });
    expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
    expect(WhatsAppConsent.create).not.toHaveBeenCalled();
  });

  test('two webhooks racing on the same number end with one updated row', async () => {
    const row = consentRow({ phone: '07700900100', status: 'opted_in', source: 'office' });
    WhatsAppConsent.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
    WhatsAppConsent.create.mockRejectedValue(Object.assign(new Error('duplicate'), { name: 'SequelizeUniqueConstraintError' }));
    const result = await consent.recordConsent({ phone: '07700900100', status: 'opted_out', source: 'keyword' });
    expect(row.update).toHaveBeenCalledWith({ status: 'opted_out', source: 'keyword', user_id: null });
    expect(result.consent.status).toBe('opted_out');
  });

  test('clearConsent removes the row for that number', async () => {
    WhatsAppConsent.destroy.mockResolvedValue(1);
    expect(await consent.clearConsent('+447700900100')).toBe(1);
    expect(WhatsAppConsent.destroy).toHaveBeenCalledWith({ where: { phone: '07700900100' } });
    expect(await consent.clearConsent('')).toBe(0);
  });
});

describe('automatedSendDecision (follow-up opt-in)', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    WhatsAppConsent.findOne.mockResolvedValue(null);
    WhatsAppThread.findOne.mockResolvedValue(null);
    Message.findOne.mockResolvedValue(null);
  });

  test('refuses a number that opted out, even with a chat on record', async () => {
    WhatsAppConsent.findOne.mockResolvedValue(consentRow({ phone: '07700900100', status: 'opted_out' }));
    WhatsAppThread.findOne.mockResolvedValue({ id: 8 });
    expect(await consent.automatedSendDecision({ customerId: 9, phone: '07700900100' }))
      .toEqual({ allowed: false, reason: 'opted_out' });
  });

  test('allows an explicit opt-in', async () => {
    WhatsAppConsent.findOne.mockResolvedValue(consentRow({ phone: '07700900100', status: 'opted_in' }));
    expect(await consent.automatedSendDecision({ customerId: 9, phone: '07700900100' }))
      .toEqual({ allowed: true, reason: 'opted_in' });
  });

  test('allows a number that has a WhatsApp chat in Messages', async () => {
    WhatsAppThread.findOne.mockResolvedValue({ id: 8 });
    expect(await consent.automatedSendDecision({ customerId: 9, phone: '+447700900100' }))
      .toEqual({ allowed: true, reason: 'messaged_on_whatsapp' });
    expect(WhatsAppThread.findOne).toHaveBeenCalledWith(expect.objectContaining({
      where: { channel: 'whatsapp', phone: '07700900100' },
    }));
  });

  test('allows a customer with an older inbound WhatsApp message on their record', async () => {
    Message.findOne.mockResolvedValue({ id: 70 });
    expect(await consent.automatedSendDecision({ customerId: 9, phone: '07700900100' }))
      .toEqual({ allowed: true, reason: 'messaged_on_whatsapp' });
    expect(Message.findOne).toHaveBeenCalledWith(expect.objectContaining({
      where: { customer_id: 9, channel: 'whatsapp', direction: 'in' },
    }));
  });

  test('refuses when there is no opt-in and no WhatsApp contact', async () => {
    expect(await consent.automatedSendDecision({ customerId: 9, phone: '07700900100' }))
      .toEqual({ allowed: false, reason: 'no_opt_in' });
  });

  test('fails open when the lookup itself errors', async () => {
    WhatsAppConsent.findOne.mockRejectedValue(new Error('connection lost'));
    expect(await consent.automatedSendDecision({ customerId: 9, phone: '07700900100' }))
      .toEqual({ allowed: true, reason: 'check_failed' });
  });

  test('leaves a missing phone to the normal "no phone number" error', async () => {
    expect(await consent.automatedSendDecision({ customerId: 9, phone: null }))
      .toEqual({ allowed: true, reason: 'no_phone' });
    expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
  });
});

describe('assertCanSendTemplate', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    WhatsAppConsent.findOne.mockResolvedValue(null);
    WhatsAppThread.findOne.mockResolvedValue(null);
    Message.findOne.mockResolvedValue(null);
  });

  test('manual template sends pass when nothing is recorded', async () => {
    await expect(consent.assertCanSendTemplate({ customerId: 9, phone: '07700900100' })).resolves.toBeUndefined();
    expect(WhatsAppThread.findOne).not.toHaveBeenCalled();
  });

  test('manual template sends are refused after an opt-out', async () => {
    WhatsAppConsent.findOne.mockResolvedValue(consentRow({ phone: '07700900100', status: 'opted_out' }));
    const err = await consent.assertCanSendTemplate({ customerId: 9, phone: '07700900100' }).catch((e) => e);
    expect(err.code).toBe(consent.OPTED_OUT_CODE);
    expect(err.message).toBe(consent.OPTED_OUT_ERROR);
    expect(consent.isConsentBlock(err)).toBe(true);
  });

  test('automatic sends need an opt-in', async () => {
    const err = await consent.assertCanSendTemplate({ customerId: 9, phone: '07700900100', requireOptIn: true }).catch((e) => e);
    expect(err.code).toBe(consent.NO_OPT_IN_CODE);
    expect(consent.isConsentBlock(err)).toBe(true);
  });

  test('a lookup failure does not block a manual send', async () => {
    WhatsAppConsent.findOne.mockRejectedValue(new Error('connection lost'));
    await expect(consent.assertCanSendTemplate({ customerId: 9, phone: '07700900100' })).resolves.toBeUndefined();
  });

  test('ordinary errors are not consent blocks', () => {
    expect(consent.isConsentBlock(new Error('boom'))).toBe(false);
    expect(consent.isConsentBlock(null)).toBe(false);
  });
});

describe('applyInboundKeyword', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    WhatsAppConsent.create.mockImplementation(async (row) => consentRow(row));
  });

  test('STOP records an opt-out from the customer', async () => {
    WhatsAppConsent.findOne.mockResolvedValue(null);
    const result = await consent.applyInboundKeyword({ phone: '+447700900100', body: 'Stop' });
    expect(result).toEqual({ intent: 'opt_out', changed: true });
    expect(WhatsAppConsent.create).toHaveBeenCalledWith(expect.objectContaining({
      phone: '07700900100', status: 'opted_out', source: 'keyword',
    }));
  });

  test('a second STOP changes nothing', async () => {
    WhatsAppConsent.findOne.mockResolvedValue(consentRow({ phone: '07700900100', status: 'opted_out', source: 'keyword' }));
    expect(await consent.applyInboundKeyword({ phone: '+447700900100', body: 'STOP' }))
      .toEqual({ intent: 'opt_out', changed: false });
  });

  test('START lifts an earlier opt-out', async () => {
    const row = consentRow({ phone: '07700900100', status: 'opted_out', source: 'keyword' });
    WhatsAppConsent.findOne.mockResolvedValue(row);
    expect(await consent.applyInboundKeyword({ phone: '+447700900100', body: 'start' }))
      .toEqual({ intent: 'opt_in', changed: true });
    expect(row.update).toHaveBeenCalledWith({ status: 'opted_in', source: 'keyword', user_id: null });
  });

  test('START with no opt-out on record does not invent an opt-in', async () => {
    WhatsAppConsent.findOne.mockResolvedValue(null);
    expect(await consent.applyInboundKeyword({ phone: '+447700900100', body: 'Start' }))
      .toEqual({ intent: 'opt_in', changed: false });
    expect(WhatsAppConsent.create).not.toHaveBeenCalled();
  });

  test('ordinary messages never touch the database', async () => {
    expect(await consent.applyInboundKeyword({ phone: '+447700900100', body: 'Leak in the bedroom' }))
      .toEqual({ intent: null, changed: false });
    expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
  });
});

describe('summaryForPhones', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    WhatsAppConsent.findAll.mockResolvedValue([]);
    WhatsAppThread.findAll.mockResolvedValue([]);
    Message.findOne.mockResolvedValue(null);
  });

  test('reports permission and WhatsApp contact per phone', async () => {
    WhatsAppConsent.findAll.mockResolvedValue([
      consentRow({ phone: '07700900100', status: 'opted_out', source: 'keyword' }),
    ]);
    WhatsAppThread.findAll.mockResolvedValue([{ phone: '07700900200' }]);
    const rows = await consent.summaryForPhones([
      { id: 1, value: '07700 900100' },
      { id: 2, value: '+447700900200' },
      { id: 3, value: '01234 567890' },
    ], 9);
    expect(rows).toEqual([
      expect.objectContaining({ phone_id: 1, status: 'opted_out', source: 'keyword', has_chat: false }),
      expect.objectContaining({ phone_id: 2, status: null, source: null, has_chat: true }),
      expect.objectContaining({ phone_id: 3, status: null, has_chat: false }),
    ]);
  });

  test('an older inbound WhatsApp message counts as contact for every phone', async () => {
    Message.findOne.mockResolvedValue({ id: 70 });
    const rows = await consent.summaryForPhones([{ id: 1, value: '07700 900100' }], 9);
    expect(rows[0].has_chat).toBe(true);
  });

  test('returns an empty list for no phones or a failed lookup', async () => {
    expect(await consent.summaryForPhones([])).toEqual([]);
    WhatsAppConsent.findAll.mockRejectedValue(new Error('connection lost'));
    expect(await consent.summaryForPhones([{ id: 1, value: '07700 900100' }], 9)).toEqual([]);
  });
});
