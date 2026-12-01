jest.mock('../models', () => ({
  WhatsAppThread: {
    findOne: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn(),
    findAll: jest.fn(),
    count: jest.fn(),
  },
  WhatsAppMessage: {
    create: jest.fn(),
    findAll: jest.fn(),
    findOne: jest.fn(),
    findByPk: jest.fn(),
    update: jest.fn(),
  },
  Message: { create: jest.fn() },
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
jest.mock('../customerFiles', () => ({ addFile: jest.fn() }));
jest.mock('../db', () => ({
  DATA_DIR: '/tmp',
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : { ...row }),
}));

const { WhatsAppThread, WhatsAppMessage, Message } = require('../models');
const { ingestInbound, matchCustomer } = require('../services/messenger');
const { notifyOffice } = require('../notifications');
const {
  ingestWhatsAppMessage,
  convertThread,
} = require('../services/whatsappInbox');

describe('WhatsApp inbox (no auto-lead)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    matchCustomer.mockResolvedValue(null);
    WhatsAppMessage.create.mockImplementation(async (row) => ({ id: 51, ...row }));
    ingestInbound.mockResolvedValue({ customerId: 9, leadId: 40, messageId: null });
  });

  test('a new WhatsApp chat is pending and notifies office, without creating a lead', async () => {
    WhatsAppThread.findOne.mockResolvedValue(null);
    const created = {
      id: 8,
      phone: '07910841118',
      display_phone: '+447910841118',
      display_name: 'Luigi',
      status: 'pending',
      matched_customer_id: null,
      customer_id: null,
      lead_id: null,
      unread_count: 1,
    };
    WhatsAppThread.create.mockResolvedValue(created);
    const result = await ingestWhatsAppMessage({
      name: 'Luigi',
      phone: '+447910841118',
      body: 'Hey Paul, it’s Luigi',
      meta: { type: 'text' },
    });
    expect(WhatsAppThread.create).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'whatsapp',
      status: 'pending',
      display_name: 'Luigi',
    }));
    expect(ingestInbound).not.toHaveBeenCalled();
    expect(notifyOffice).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'whatsapp_message',
      entity_type: 'conversation_thread',
      entity_id: 8,
    }));
    expect(result.threadId).toBe(8);
    expect(result.leadId).toBeNull();
  });

  test('inbound email lands in Messages without creating a lead', async () => {
    const { ingestChannelMessage } = require('../services/whatsappInbox');
    WhatsAppThread.findOne.mockResolvedValue(null);
    WhatsAppThread.create.mockResolvedValue({
      id: 21,
      channel: 'email',
      phone: 'priya.nair@example.co.uk',
      display_phone: 'priya.nair@example.co.uk',
      display_name: 'Priya Nair',
      status: 'pending',
      customer_id: null,
      lead_id: null,
      unread_count: 1,
    });
    await ingestChannelMessage({
      channel: 'email',
      name: 'Priya Nair',
      phone: 'priya.nair@example.co.uk',
      body: 'Roof quote\n\nPlease call',
      meta: { email: 'priya.nair@example.co.uk', subject: 'Roof quote' },
    });
    expect(WhatsAppThread.create).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'email',
      phone: 'priya.nair@example.co.uk',
      status: 'pending',
    }));
    expect(matchCustomer).toHaveBeenCalledWith({ email: 'priya.nair@example.co.uk' });
    expect(ingestInbound).not.toHaveBeenCalled();
  });

  test('an empty email is stored as Message, not Photo', async () => {
    const { ingestChannelMessage } = require('../services/whatsappInbox');
    WhatsAppThread.findOne.mockResolvedValue(null);
    WhatsAppThread.create.mockResolvedValue({
      id: 22,
      channel: 'email',
      phone: 'priya.nair@example.co.uk',
      display_phone: 'priya.nair@example.co.uk',
      display_name: 'Priya Nair',
      status: 'pending',
      customer_id: null,
      lead_id: null,
      unread_count: 1,
    });
    await ingestChannelMessage({
      channel: 'email',
      name: 'Priya Nair',
      phone: 'priya.nair@example.co.uk',
      body: '',
      meta: { email: 'priya.nair@example.co.uk', subject: '(no subject)' },
    });
    expect(WhatsAppThread.create).toHaveBeenCalledWith(expect.objectContaining({
      last_preview: 'Message',
    }));
    expect(WhatsAppMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      body: 'Message',
    }));
  });

  test('Facebook Messenger chats use the same inbox without creating a lead', async () => {
    const { ingestChannelMessage } = require('../services/whatsappInbox');
    WhatsAppThread.findOne.mockResolvedValue(null);
    WhatsAppThread.create.mockResolvedValue({
      id: 12,
      channel: 'facebook',
      phone: 'psid-1',
      display_phone: 'Facebook contact',
      display_name: 'Facebook contact',
      status: 'pending',
      customer_id: null,
      lead_id: null,
      unread_count: 1,
    });
    await ingestChannelMessage({
      channel: 'facebook',
      name: 'Facebook contact',
      phone: 'psid-1',
      body: 'Need a quote',
      meta: { psid: 'psid-1' },
    });
    expect(WhatsAppThread.create).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'facebook',
      phone: 'psid-1',
      status: 'pending',
    }));
    expect(ingestInbound).not.toHaveBeenCalled();
  });

  test('further messages on a converted thread attach to the customer without a new lead', async () => {
    const thread = {
      id: 8,
      phone: '07700900100',
      display_phone: '+447700900100',
      display_name: 'Dave',
      status: 'converted',
      customer_id: 9,
      lead_id: 12,
      matched_customer_id: 9,
      unread_count: 0,
      display_phone: '+447700900100',
      update: jest.fn().mockResolvedValue(undefined),
      reload: jest.fn().mockResolvedValue(undefined),
    };
    WhatsAppThread.findOne.mockResolvedValue(thread);
    await ingestWhatsAppMessage({
      name: 'Dave',
      phone: '+447700900100',
      body: 'Any update?',
    });
    expect(ingestInbound).toHaveBeenCalledWith(expect.objectContaining({
      customerId: 9,
      createLead: false,
      body: 'Any update?',
    }));
    expect(WhatsAppThread.create).not.toHaveBeenCalled();
  });

  test('convert creates a WhatsApp lead and copies the chat onto the customer', async () => {
    const thread = {
      id: 8,
      display_phone: '+447910841118',
      display_name: 'Luigi',
      status: 'pending',
      customer_id: null,
      lead_id: null,
      matched_customer_id: null,
      update: jest.fn().mockResolvedValue(undefined),
    };
    WhatsAppThread.findByPk.mockResolvedValue(thread);
    WhatsAppMessage.findOne.mockResolvedValue({ id: 1, body: 'Need the roof covering' });
    WhatsAppMessage.findAll.mockResolvedValue([
      { id: 1, direction: 'in', body: 'Need the roof covering', meta: {}, status: 'received', user_id: null, created_at: '2026-12-01T18:00:00Z' },
    ]);
    Message.create.mockResolvedValue({ id: 70 });
    const result = await convertThread(8);
    expect(ingestInbound).toHaveBeenCalledWith(expect.objectContaining({
      source: 'whatsapp',
      createLead: true,
      forceNewLead: true,
      recordMessage: false,
      body: 'Need the roof covering',
    }));
    expect(Message.create).toHaveBeenCalledWith(expect.objectContaining({
      customer_id: 9,
      channel: 'whatsapp',
      body: 'Need the roof covering',
    }));
    expect(thread.update).toHaveBeenCalledWith(expect.objectContaining({
      status: 'converted',
      customer_id: 9,
      lead_id: 40,
    }));
    expect(result.leadId).toBe(40);
  });

  test('convert of an email chat passes the mailbox, not a phone', async () => {
    const thread = {
      id: 21,
      channel: 'email',
      phone: 'priya.nair@example.co.uk',
      display_phone: 'priya.nair@example.co.uk',
      display_name: 'Priya Nair',
      status: 'pending',
      customer_id: null,
      lead_id: null,
      matched_customer_id: null,
      update: jest.fn().mockResolvedValue(undefined),
    };
    WhatsAppThread.findByPk.mockResolvedValue(thread);
    WhatsAppMessage.findOne.mockResolvedValue({
      id: 1, body: 'Roof quote\n\nPlease call', meta: { subject: 'Roof quote' },
    });
    WhatsAppMessage.findAll.mockResolvedValue([
      { id: 1, direction: 'in', body: 'Roof quote\n\nPlease call', meta: { subject: 'Roof quote' }, status: 'received', user_id: null, created_at: '2026-12-01T18:00:00Z' },
    ]);
    Message.create.mockResolvedValue({ id: 71 });
    await convertThread(21);
    expect(ingestInbound).toHaveBeenCalledWith(expect.objectContaining({
      source: 'email',
      channel: 'email',
      phone: null,
      email: 'priya.nair@example.co.uk',
      subject: 'Roof quote',
      createLead: true,
      forceNewLead: true,
    }));
    expect(Message.create).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'email',
      customer_id: 9,
    }));
  });
});
