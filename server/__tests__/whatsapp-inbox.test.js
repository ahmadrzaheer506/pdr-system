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
  Message: { create: jest.fn(), findAll: jest.fn(), findByPk: jest.fn(), update: jest.fn() },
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
  ALLOWED_MIME: {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'application/pdf': 'pdf',
  },
}));
jest.mock('../db', () => ({
  DATA_DIR: '/tmp',
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : { ...row }),
}));

const { WhatsAppThread, WhatsAppMessage, Message, Customer } = require('../models');
const fs = require('fs');
const path = require('path');
const { ingestInbound, matchCustomer } = require('../services/messenger');
const { notifyOffice } = require('../notifications');
const whatsapp = require('../integrations/whatsapp');
const customerFiles = require('../customerFiles');
const {
  ingestWhatsAppMessage,
  convertThread,
  attachInboundMedia,
} = require('../services/whatsappInbox');

describe('WhatsApp inbox (no auto-lead)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    matchCustomer.mockResolvedValue(null);
    WhatsAppMessage.create.mockImplementation(async (row) => ({ id: 51, ...row }));
    ingestInbound.mockResolvedValue({ customerId: 9, leadId: 40, messageId: null });
    Message.findAll.mockResolvedValue([]);
    Customer.findByPk.mockImplementation(async (id) => (id ? { id: Number(id) } : null));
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

  test('ignored chats do not copy onto a matching customer record', async () => {
    matchCustomer.mockResolvedValue(9);
    const thread = {
      id: 8,
      phone: '07700900100',
      display_phone: '+447700900100',
      display_name: 'Supplier',
      status: 'ignored',
      customer_id: null,
      lead_id: null,
      matched_customer_id: 9,
      unread_count: 0,
      update: jest.fn().mockResolvedValue(undefined),
      reload: jest.fn().mockResolvedValue(undefined),
    };
    WhatsAppThread.findOne.mockResolvedValue(thread);
    await ingestWhatsAppMessage({
      name: 'Supplier',
      phone: '+447700900100',
      body: 'Invoice attached',
    });
    expect(ingestInbound).not.toHaveBeenCalled();
    expect(notifyOffice).not.toHaveBeenCalled();
  });

  test('a deleted customer does not block the same number from landing in Messages', async () => {
    matchCustomer.mockResolvedValue(null);
    Customer.findByPk.mockResolvedValue(null);
    const thread = {
      id: 8,
      phone: '447511824127',
      display_phone: '+447511824127',
      display_name: 'Customer',
      status: 'converted',
      customer_id: 79,
      matched_customer_id: 79,
      lead_id: 12,
      unread_count: 0,
      update: jest.fn(async function update(patch) { Object.assign(this, patch); }),
      reload: jest.fn(async function reload() { return this; }),
    };
    WhatsAppThread.findOne.mockResolvedValue(thread);
    const result = await ingestWhatsAppMessage({
      name: 'Customer',
      phone: '+447511824127',
      body: 'Hello again',
    });
    expect(thread.update).toHaveBeenCalledWith(expect.objectContaining({
      customer_id: null,
      matched_customer_id: null,
      lead_id: null,
      status: 'pending',
    }));
    expect(ingestInbound).not.toHaveBeenCalled();
    expect(result.status).toBe('pending');
    expect(result.customerId).toBeNull();
  });

  test('a known customer keeps the photo on their timeline without creating a lead', async () => {
    matchCustomer.mockResolvedValue(79);
    WhatsAppThread.findOne.mockResolvedValue(null);
    WhatsAppThread.create.mockResolvedValue({
      id: 8,
      phone: '447511824127',
      display_phone: '+447511824127',
      display_name: 'Customer',
      status: 'pending',
      matched_customer_id: 79,
      customer_id: null,
      lead_id: null,
      unread_count: 1,
    });
    ingestInbound.mockResolvedValue({ customerId: 79, leadId: null, messageId: 76 });
    const result = await ingestWhatsAppMessage({
      name: 'Customer',
      phone: '+447511824127',
      body: 'Photo',
      meta: { type: 'image', media_id: 'media-99' },
    });
    expect(ingestInbound).toHaveBeenCalledWith(expect.objectContaining({
      customerId: 79,
      createLead: false,
      body: 'Photo',
      meta: expect.objectContaining({ type: 'image', media_id: 'media-99' }),
    }));
    expect(result.customerId).toBe(79);
    expect(result.customerMessageId).toBe(76);
  });

  test('attachInboundMedia stores the image and patches the customer timeline message', async () => {
    fs.mkdirSync(path.join('/tmp', 'files'), { recursive: true });
    whatsapp.isConfigured.mockReturnValue(true);
    whatsapp.inboundMediaRef.mockReturnValue({
      id: 'media-99', type: 'image', mime: 'image/jpeg', filename: 'roof.jpg',
    });
    whatsapp.downloadMedia.mockResolvedValue({ buffer: Buffer.from('jpeg-bytes'), mime: 'image/jpeg' });
    WhatsAppMessage.findByPk.mockResolvedValue({ id: 51, meta: { type: 'image' } });
    Message.findByPk.mockResolvedValue({ id: 76, body: 'Photo', meta: { type: 'image' } });
    customerFiles.addFile.mockResolvedValue({ file: { id: 41 } });
    await attachInboundMedia(
      { type: 'image', image: { id: 'media-99', mime_type: 'image/jpeg' } },
      { threadId: 8, messageId: 51, customerMessageId: 76, customerId: 79 },
    );
    expect(WhatsAppMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({ stored_name: 'wa-8-51.jpg', file_id: 41, mime: 'image/jpeg' }),
      }),
      { where: { id: 51 } },
    );
    expect(Message.update).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({ file_id: 41, stored_name: 'wa-8-51.jpg' }),
        body: 'Photo',
      }),
      { where: { id: 76 } },
    );
  });

  test('attachInboundMedia stores a voice note without a customer file record', async () => {
    fs.mkdirSync(path.join('/tmp', 'files'), { recursive: true });
    whatsapp.isConfigured.mockReturnValue(true);
    whatsapp.inboundMediaRef.mockReturnValue({
      id: 'media-audio', type: 'audio', mime: 'audio/ogg',
    });
    whatsapp.downloadMedia.mockResolvedValue({ buffer: Buffer.from('ogg-bytes'), mime: 'audio/ogg' });
    WhatsAppMessage.findByPk.mockResolvedValue({ id: 53, meta: { type: 'audio' } });
    Message.findByPk.mockResolvedValue({ id: 77, body: 'Voice note', meta: { type: 'audio' } });
    await attachInboundMedia(
      { type: 'audio', audio: { id: 'media-audio', mime_type: 'audio/ogg' } },
      { threadId: 8, messageId: 53, customerMessageId: 77, customerId: 79 },
    );
    expect(customerFiles.addFile).not.toHaveBeenCalled();
    expect(WhatsAppMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({ stored_name: 'wa-8-53.ogg', mime: 'audio/ogg', type: 'audio' }),
      }),
      { where: { id: 53 } },
    );
  });

  test('convert skips chat lines already copied onto the customer', async () => {
    const thread = {
      id: 8,
      display_phone: '+447910841118',
      display_name: 'Luigi',
      status: 'pending',
      customer_id: null,
      lead_id: null,
      matched_customer_id: 9,
      channel: 'whatsapp',
      update: jest.fn().mockResolvedValue(undefined),
    };
    WhatsAppThread.findByPk.mockResolvedValue(thread);
    WhatsAppMessage.findOne.mockResolvedValue({ id: 1, body: 'Need the roof covering' });
    WhatsAppMessage.findAll.mockResolvedValue([
      { id: 51, direction: 'in', body: 'Photo', meta: { type: 'image' }, status: 'received', user_id: null, created_at: '2026-12-01T18:00:00Z' },
    ]);
    Message.findAll.mockResolvedValue([{ id: 76, meta: { conversation_message_id: 51 } }]);
    await convertThread(8);
    expect(Message.create).not.toHaveBeenCalled();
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

  test('convert ignores a stale matched customer id and still creates a lead', async () => {
    Customer.findByPk.mockResolvedValue(null);
    const thread = {
      id: 8,
      display_phone: '+447511824127',
      display_name: 'Customer',
      status: 'pending',
      customer_id: 79,
      lead_id: null,
      matched_customer_id: 79,
      channel: 'whatsapp',
      update: jest.fn().mockResolvedValue(undefined),
    };
    WhatsAppThread.findByPk.mockResolvedValue(thread);
    WhatsAppMessage.findOne.mockResolvedValue({ id: 1, body: 'Hello again' });
    WhatsAppMessage.findAll.mockResolvedValue([
      { id: 1, direction: 'in', body: 'Hello again', meta: {}, status: 'received', user_id: null, created_at: '2026-12-01T19:00:00Z' },
    ]);
    Message.create.mockResolvedValue({ id: 80 });
    await convertThread(8);
    expect(ingestInbound).toHaveBeenCalledWith(expect.objectContaining({
      createLead: true,
      forceNewLead: true,
      customerId: undefined,
    }));
  });

  test('convert is a no-op when the chat is already converted', async () => {
    WhatsAppThread.findByPk.mockResolvedValue({
      id: 8,
      status: 'converted',
      customer_id: 9,
      lead_id: null,
    });
    const result = await convertThread(8);
    expect(result.already).toBe(true);
    expect(ingestInbound).not.toHaveBeenCalled();
  });
});
