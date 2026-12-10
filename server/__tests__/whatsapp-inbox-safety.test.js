jest.mock('../models', () => ({
  WhatsAppThread: {
    findOne: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn(),
    findAll: jest.fn(),
    count: jest.fn(),
    destroy: jest.fn(),
  },
  WhatsAppMessage: {
    create: jest.fn(),
    findAll: jest.fn(),
    findOne: jest.fn(),
    findByPk: jest.fn(),
    update: jest.fn(),
    destroy: jest.fn(),
  },
  WhatsAppConsent: { findOne: jest.fn() },
  Notification: { destroy: jest.fn() },
  Message: { create: jest.fn(), findAll: jest.fn(), findOne: jest.fn(), findByPk: jest.fn(), update: jest.fn() },
  Customer: { findByPk: jest.fn(), findAll: jest.fn() },
  Lead: {},
  User: {},
}));
jest.mock('../services/messenger', () => ({
  ingestInbound: jest.fn(),
  matchCustomer: jest.fn(),
}));
jest.mock('../integrations/email', () => ({
  extractEmail: (value) => {
    const raw = String(value || '').trim().toLowerCase();
    return raw.includes('@') ? raw : '';
  },
  send: jest.fn(),
}));
jest.mock('../integrations/whatsapp', () => ({
  waNumber: (p) => String(p || '').replace(/\D/g, ''),
  sendText: jest.fn(),
  inboundMediaRef: jest.fn(),
  isConfigured: jest.fn(() => false),
  downloadMedia: jest.fn(),
  logWhatsApp: jest.fn(),
}));
jest.mock('../notifications', () => ({
  safeNotify: jest.fn(async (fn) => fn()),
  notifyOffice: jest.fn(),
}));
jest.mock('../customerFiles', () => ({
  addFile: jest.fn(),
  ALLOWED_MIME: { 'image/jpeg': 'jpg' },
}));
jest.mock('../db', () => ({
  DATA_DIR: '/tmp',
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : { ...row }),
}));

const { Op } = require('sequelize');
const { WhatsAppThread, WhatsAppMessage, WhatsAppConsent, Customer } = require('../models');
const { ingestInbound, matchCustomer } = require('../services/messenger');
const { notifyOffice, safeNotify } = require('../notifications');
const {
  ingestWhatsAppMessage,
  ingestChannelMessage,
  getThread,
  serviceWindow,
} = require('../services/whatsappInbox');

function existingThread(overrides = {}) {
  return {
    id: 8,
    channel: 'whatsapp',
    phone: '07700900100',
    display_phone: '+447700900100',
    display_name: 'Dave',
    status: 'pending',
    customer_id: null,
    lead_id: null,
    matched_customer_id: null,
    unread_count: 2,
    update: jest.fn().mockResolvedValue(undefined),
    reload: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('inbound WhatsApp de-duplication', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    safeNotify.mockImplementation(async (work) => work());
    matchCustomer.mockResolvedValue(null);
    Customer.findByPk.mockResolvedValue(null);
    WhatsAppMessage.create.mockImplementation(async (row) => ({ id: 51, ...row }));
    WhatsAppMessage.findOne.mockResolvedValue(null);
    ingestInbound.mockResolvedValue({ customerId: 9, leadId: 40, messageId: 77 });
  });

  test('a message id already stored on the chat is not stored, counted or notified again', async () => {
    const thread = existingThread();
    WhatsAppThread.findOne.mockResolvedValue(thread);
    WhatsAppMessage.findOne.mockResolvedValue({
      id: 44, thread_id: 8, direction: 'in', meta: { wa_id: 'wamid.same', type: 'text' },
    });

    const result = await ingestWhatsAppMessage({
      name: 'Dave',
      phone: '+447700900100',
      body: 'Any update?',
      meta: { wa_id: 'wamid.same', type: 'text' },
    });

    expect(result).toEqual({
      duplicate: true,
      threadId: 8,
      messageId: 44,
      customerMessageId: null,
      customerId: null,
      leadId: null,
      status: 'pending',
    });
    expect(WhatsAppMessage.findOne).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        thread_id: 8,
        direction: 'in',
        meta: { [Op.contains]: { wa_id: 'wamid.same' } },
      },
    }));
    expect(WhatsAppMessage.create).not.toHaveBeenCalled();
    expect(thread.update).not.toHaveBeenCalled();
    expect(ingestInbound).not.toHaveBeenCalled();
    expect(notifyOffice).not.toHaveBeenCalled();
  });

  test('a new message id on the same chat is stored as usual', async () => {
    const thread = existingThread();
    WhatsAppThread.findOne.mockResolvedValue(thread);

    const result = await ingestWhatsAppMessage({
      name: 'Dave',
      phone: '+447700900100',
      body: 'Any update?',
      meta: { wa_id: 'wamid.new', type: 'text' },
    });

    expect(result.duplicate).toBeUndefined();
    expect(result.messageId).toBe(51);
    expect(WhatsAppMessage.create).toHaveBeenCalledTimes(1);
    expect(thread.update).toHaveBeenCalledWith(expect.objectContaining({ unread_count: 3 }));
    expect(notifyOffice).toHaveBeenCalledTimes(1);
  });

  test('a row that does not carry the same id is never treated as a repeat', async () => {
    WhatsAppThread.findOne.mockResolvedValue(existingThread());
    WhatsAppMessage.findOne.mockResolvedValue({ id: 44, thread_id: 8, direction: 'in', meta: { wa_id: 'wamid.other' } });
    const result = await ingestWhatsAppMessage({
      name: 'Dave', phone: '+447700900100', body: 'Hello', meta: { wa_id: 'wamid.new' },
    });
    expect(result.duplicate).toBeUndefined();
    expect(WhatsAppMessage.create).toHaveBeenCalledTimes(1);
  });

  test('messages without an id are never checked or dropped', async () => {
    WhatsAppThread.findOne.mockResolvedValue(existingThread());
    await ingestWhatsAppMessage({ name: 'Dave', phone: '+447700900100', body: 'Hello' });
    await ingestWhatsAppMessage({ name: 'Dave', phone: '+447700900100', body: 'Hello' });
    expect(WhatsAppMessage.findOne).not.toHaveBeenCalled();
    expect(WhatsAppMessage.create).toHaveBeenCalledTimes(2);
  });

  test('the first message of a brand-new chat skips the check', async () => {
    WhatsAppThread.findOne.mockResolvedValue(null);
    WhatsAppThread.create.mockResolvedValue(existingThread({ unread_count: 1 }));
    const result = await ingestWhatsAppMessage({
      name: 'Dave', phone: '+447700900100', body: 'Hello', meta: { wa_id: 'wamid.first' },
    });
    expect(WhatsAppMessage.findOne).not.toHaveBeenCalled();
    expect(result.duplicate).toBeUndefined();
    expect(WhatsAppMessage.create).toHaveBeenCalledTimes(1);
  });

  test('a failed duplicate lookup stores the message rather than losing it', async () => {
    WhatsAppThread.findOne.mockResolvedValue(existingThread());
    WhatsAppMessage.findOne.mockRejectedValue(new Error('connection lost'));
    const result = await ingestWhatsAppMessage({
      name: 'Dave', phone: '+447700900100', body: 'Hello', meta: { wa_id: 'wamid.x' },
    });
    expect(result.duplicate).toBeUndefined();
    expect(WhatsAppMessage.create).toHaveBeenCalledTimes(1);
  });

  test('other channels are not de-duplicated by WhatsApp id', async () => {
    WhatsAppThread.findOne.mockResolvedValue(existingThread({ channel: 'sms' }));
    await ingestChannelMessage({
      channel: 'sms', name: 'Dave', phone: '+447700900100', body: 'Hello', meta: { wa_id: 'wamid.same' },
    });
    expect(WhatsAppMessage.findOne).not.toHaveBeenCalled();
    expect(WhatsAppMessage.create).toHaveBeenCalledTimes(1);
  });
});

describe('serviceWindow (24-hour customer service window)', () => {
  const now = new Date('2026-12-09T12:00:00.000Z').getTime();

  test('open when the last inbound message is under 24 hours old', () => {
    const result = serviceWindow([
      { direction: 'in', body: 'Hi', created_at: '2026-12-07T09:00:00.000Z' },
      { direction: 'out', body: 'Hello', created_at: '2026-12-09T11:00:00.000Z' },
      { direction: 'in', body: 'Thanks', created_at: '2026-12-08T13:00:00.000Z' },
    ], now);
    expect(result).toEqual({
      open: true,
      last_inbound_at: '2026-12-08T13:00:00.000Z',
      expires_at: '2026-12-09T13:00:00.000Z',
    });
  });

  test('closed once 24 hours have passed, even if the office replied since', () => {
    const result = serviceWindow([
      { direction: 'in', body: 'Hi', created_at: '2026-12-08T11:59:00.000Z' },
      { direction: 'out', body: 'Hello', created_at: '2026-12-09T11:00:00.000Z' },
    ], now);
    expect(result.open).toBe(false);
    expect(result.last_inbound_at).toBe('2026-12-08T11:59:00.000Z');
  });

  test('closed exactly at 24 hours', () => {
    expect(serviceWindow([{ direction: 'in', body: 'Hi', created_at: '2026-12-08T12:00:00.000Z' }], now).open).toBe(false);
  });

  test('closed with no inbound message, bad dates or an empty list', () => {
    const closed = { open: false, last_inbound_at: null, expires_at: null };
    expect(serviceWindow([], now)).toEqual(closed);
    expect(serviceWindow(null, now)).toEqual(closed);
    expect(serviceWindow([{ direction: 'out', body: 'Hello', created_at: '2026-12-09T11:00:00.000Z' }], now)).toEqual(closed);
    expect(serviceWindow([{ direction: 'in', body: 'Hi', created_at: 'not a date' }], now)).toEqual(closed);
  });
});

describe('getThread WhatsApp safety info', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    Customer.findByPk.mockResolvedValue(null);
    WhatsAppConsent.findOne.mockResolvedValue(null);
  });

  test('returns the service window and opt-out state for a WhatsApp chat', async () => {
    WhatsAppThread.findByPk.mockResolvedValue(existingThread({ unread_count: 0 }));
    WhatsAppMessage.findAll.mockResolvedValue([
      { id: 1, direction: 'in', body: 'Hi', meta: {}, status: 'received', created_at: new Date().toISOString() },
    ]);
    WhatsAppConsent.findOne.mockResolvedValue({ phone: '07700900100', status: 'opted_out' });

    const result = await getThread(8);
    expect(result.thread.service_window.open).toBe(true);
    expect(result.thread.whatsapp_opted_out).toBe(true);
    expect(WhatsAppConsent.findOne).toHaveBeenCalledWith({ where: { phone: '07700900100' } });
    expect(result.messages).toHaveLength(1);
  });

  test('reports a closed window for an old chat with no opt-out', async () => {
    WhatsAppThread.findByPk.mockResolvedValue(existingThread({ unread_count: 0 }));
    WhatsAppMessage.findAll.mockResolvedValue([
      { id: 1, direction: 'in', body: 'Hi', meta: {}, status: 'received', created_at: '2026-01-01T09:00:00.000Z' },
    ]);
    const result = await getThread(8);
    expect(result.thread.service_window).toMatchObject({ open: false, last_inbound_at: '2026-01-01T09:00:00.000Z' });
    expect(result.thread.whatsapp_opted_out).toBe(false);
  });

  test('a failed consent lookup still opens the chat', async () => {
    WhatsAppThread.findByPk.mockResolvedValue(existingThread({ unread_count: 0 }));
    WhatsAppMessage.findAll.mockResolvedValue([]);
    WhatsAppConsent.findOne.mockRejectedValue(new Error('connection lost'));
    const result = await getThread(8);
    expect(result.error).toBeUndefined();
    expect(result.thread.whatsapp_opted_out).toBe(false);
  });

  test('email and other channels carry no WhatsApp window or opt-out', async () => {
    WhatsAppThread.findByPk.mockResolvedValue(existingThread({
      channel: 'email', phone: 'priya@example.co.uk', display_phone: 'priya@example.co.uk', unread_count: 0,
    }));
    WhatsAppMessage.findAll.mockResolvedValue([]);
    const result = await getThread(8);
    expect(result.thread.service_window).toBeUndefined();
    expect(result.thread.whatsapp_opted_out).toBeUndefined();
    expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
  });
});
