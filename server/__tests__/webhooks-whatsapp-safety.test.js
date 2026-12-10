jest.mock('../models', () => ({
  logIntegrationEvent: jest.fn().mockResolvedValue(undefined),
  Lead: { update: jest.fn().mockResolvedValue([1]) },
  Message: { update: jest.fn().mockResolvedValue([1]) },
  WhatsAppConsent: { findOne: jest.fn(), create: jest.fn() },
}));
jest.mock('../integrations/whatsapp', () => {
  const actual = jest.requireActual('../integrations/whatsapp');
  return {
    ...actual,
    isConfigured: jest.fn(() => false),
    downloadMedia: jest.fn(),
  };
});
jest.mock('../services/messenger', () => ({ ingestInbound: jest.fn() }));
jest.mock('../services/whatsappInbox', () => ({
  ingestWhatsAppMessage: jest.fn(),
  ingestChannelMessage: jest.fn(),
  attachInboundMedia: jest.fn().mockResolvedValue(undefined),
  applyWhatsAppEdit: jest.fn(),
  applyWhatsAppReaction: jest.fn(),
}));
jest.mock('../services/whatsappDelivery', () => ({
  applyWhatsAppMessageStatuses: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/pipeline', () => ({ logActivity: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../notifications', () => ({
  safeNotify: jest.fn(async (work) => work()),
  notifyOffice: jest.fn().mockResolvedValue([]),
}));
jest.mock('../customerNotes', () => ({
  copyRemark: jest.fn(async () => ({ ok: true })),
}));

const request = require('supertest');
const express = require('express');
const { logIntegrationEvent, WhatsAppConsent } = require('../models');
const { ingestInbound } = require('../services/messenger');
const { ingestWhatsAppMessage, attachInboundMedia, applyWhatsAppEdit } = require('../services/whatsappInbox');
const { applyWhatsAppMessageStatuses } = require('../services/whatsappDelivery');
const { logActivity } = require('../services/pipeline');
const { notifyOffice } = require('../notifications');
const webhooks = require('../routes/webhooks');

const app = express();
app.use(webhooks);

const ORIG_META = process.env.META_APP_SECRET;
const ORIG_WEBSITE = process.env.WEBSITE_ENQUIRY_SECRET;

function textPayload(body, { from = '447700900100', id = 'wamid.1', field } = {}) {
  return {
    entry: [{
      changes: [{
        ...(field ? { field } : {}),
        value: {
          messages: [{ from, id, type: 'text', text: { body } }],
          contacts: [{ profile: { name: 'Dave Whitfield' } }],
        },
      }],
    }],
  };
}

function loggedEvents() {
  return logIntegrationEvent.mock.calls.map((call) => call[2]);
}

describe('WhatsApp webhook safety', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.META_APP_SECRET;
    delete process.env.WEBSITE_ENQUIRY_SECRET;
    jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    ingestWhatsAppMessage.mockResolvedValue({ threadId: 8, messageId: 9, customerId: 9, leadId: null });
    WhatsAppConsent.findOne.mockResolvedValue(null);
    WhatsAppConsent.create.mockImplementation(async (row) => ({ id: 1, ...row }));
  });

  afterEach(() => {
    console.info.mockRestore();
    console.error.mockRestore();
    if (ORIG_META === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = ORIG_META;
    if (ORIG_WEBSITE === undefined) delete process.env.WEBSITE_ENQUIRY_SECRET;
    else process.env.WEBSITE_ENQUIRY_SECRET = ORIG_WEBSITE;
  });

  describe('STOP / START replies', () => {
    test('STOP is stored in Messages and records an opt-out for that number', async () => {
      const res = await request(app).post('/whatsapp').send(textPayload('STOP'));
      expect(res.status).toBe(200);
      expect(ingestWhatsAppMessage).toHaveBeenCalledWith(expect.objectContaining({
        phone: '+447700900100',
        body: 'STOP',
      }));
      expect(WhatsAppConsent.create).toHaveBeenCalledWith({
        phone: '07700900100',
        status: 'opted_out',
        source: 'keyword',
        user_id: null,
      });
      expect(loggedEvents()).toEqual(expect.arrayContaining(['consent.opted_out', 'message.received']));
      expect(logActivity).toHaveBeenCalledWith(9, null, 'whatsapp_opted_out', expect.stringMatching(/replied STOP/));
    });

    test('STOP from a chat that is not a customer yet still records the opt-out', async () => {
      ingestWhatsAppMessage.mockResolvedValue({ threadId: 8, messageId: 9, customerId: null, leadId: null });
      await request(app).post('/whatsapp').send(textPayload('stop'));
      expect(WhatsAppConsent.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'opted_out' }));
      expect(logActivity).not.toHaveBeenCalled();
    });

    test('START lifts an earlier opt-out', async () => {
      const row = { phone: '07700900100', status: 'opted_out', source: 'keyword' };
      row.update = jest.fn(async (patch) => Object.assign(row, patch));
      WhatsAppConsent.findOne.mockResolvedValue(row);
      await request(app).post('/whatsapp').send(textPayload('START'));
      expect(row.update).toHaveBeenCalledWith({ status: 'opted_in', source: 'keyword', user_id: null });
      expect(loggedEvents()).toContain('consent.opted_in');
      expect(logActivity).toHaveBeenCalledWith(9, null, 'whatsapp_opted_in', expect.stringMatching(/replied START/));
    });

    test('an ordinary enquiry that mentions "stop" changes nothing', async () => {
      await request(app).post('/whatsapp').send(textPayload('Can you stop the leak in my roof?'));
      expect(ingestWhatsAppMessage).toHaveBeenCalledTimes(1);
      expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
      expect(WhatsAppConsent.create).not.toHaveBeenCalled();
      expect(loggedEvents()).toEqual(['message.received']);
    });

    test('an image captioned STOP is not an opt-out', async () => {
      await request(app).post('/whatsapp').send({
        entry: [{
          changes: [{
            value: {
              messages: [{ from: '447700900100', id: 'wamid.2', type: 'image', image: { id: 'media-1', caption: 'STOP' } }],
              contacts: [{ profile: { name: 'Dave Whitfield' } }],
            },
          }],
        }],
      });
      expect(WhatsAppConsent.create).not.toHaveBeenCalled();
    });

    function messagePayload(message) {
      return {
        entry: [{
          changes: [{
            field: 'messages',
            value: {
              messages: [{ from: '447700900100', id: 'wamid.btn', ...message }],
              contacts: [{ profile: { name: 'Dave Whitfield' } }],
            },
          }],
        }],
      };
    }

    test('tapping a "Stop" quick-reply button on a template records an opt-out', async () => {
      const res = await request(app).post('/whatsapp').send(messagePayload({
        type: 'button', button: { text: 'Stop', payload: 'anything-the-template-defines' },
      }));
      expect(res.status).toBe(200);
      expect(ingestWhatsAppMessage).toHaveBeenCalledWith(expect.objectContaining({ body: 'Stop' }));
      expect(WhatsAppConsent.create).toHaveBeenCalledWith(expect.objectContaining({
        phone: '07700900100', status: 'opted_out', source: 'keyword',
      }));
    });

    test('tapping an interactive "Unsubscribe" reply button records an opt-out', async () => {
      await request(app).post('/whatsapp').send(messagePayload({
        type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'Unsubscribe' } },
      }));
      expect(WhatsAppConsent.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'opted_out' }));
    });

    test('other button taps, list picks and malformed buttons change nothing', async () => {
      const harmless = [
        { type: 'button', button: { text: 'Yes, book me in', payload: 'STOP' } },
        { type: 'button', button: {} },
        { type: 'button' },
        { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'l1', title: 'Stop' } } },
        { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'Call me' } } },
        { type: 'interactive' },
        { type: 'text' },
        { type: 'text', text: { body: '   ' } },
        { type: 'location', location: { name: 'STOP' } },
      ];
      for (const message of harmless) {
        const res = await request(app).post('/whatsapp').send(messagePayload(message));
        expect(res.status).toBe(200);
      }
      expect(ingestWhatsAppMessage).toHaveBeenCalledTimes(harmless.length);
      expect(WhatsAppConsent.create).not.toHaveBeenCalled();
      expect(loggedEvents()).not.toContain('webhook.error');
    });

    test('a consent failure never loses the inbound message or the 200', async () => {
      WhatsAppConsent.findOne.mockRejectedValue(new Error('connection lost'));
      const res = await request(app).post('/whatsapp').send(textPayload('STOP'));
      expect(res.status).toBe(200);
      expect(ingestWhatsAppMessage).toHaveBeenCalledTimes(1);
      expect(attachInboundMedia).toHaveBeenCalledTimes(1);
      expect(loggedEvents()).toContain('message.received');
      expect(loggedEvents()).not.toContain('webhook.error');
    });
  });

  describe('repeated deliveries', () => {
    test('a message Meta re-delivers is logged as a duplicate and nothing else happens', async () => {
      ingestWhatsAppMessage.mockResolvedValue({ duplicate: true, threadId: 8, messageId: 9, customerId: null });
      const res = await request(app).post('/whatsapp').send(textPayload('STOP', { id: 'wamid.repeat' }));
      expect(res.status).toBe(200);
      expect(loggedEvents()).toEqual(['message.duplicate']);
      expect(logIntegrationEvent).toHaveBeenCalledWith('whatsapp', 'in', 'message.duplicate', {
        phone: '447700900100',
        wa_id: 'wamid.repeat',
      }, 'ok');
      expect(attachInboundMedia).not.toHaveBeenCalled();
      expect(WhatsAppConsent.create).not.toHaveBeenCalled();
    });

    test('a duplicate does not stop later messages in the same payload', async () => {
      ingestWhatsAppMessage
        .mockResolvedValueOnce({ duplicate: true, threadId: 8, messageId: 9, customerId: null })
        .mockResolvedValueOnce({ threadId: 8, messageId: 10, customerId: null, leadId: null });
      await request(app).post('/whatsapp').send({
        entry: [{
          changes: [{
            value: {
              messages: [
                { from: '447700900100', id: 'wamid.a', type: 'text', text: { body: 'Hello' } },
                { from: '447700900100', id: 'wamid.b', type: 'text', text: { body: 'Are you there?' } },
              ],
              contacts: [{ profile: { name: 'Dave Whitfield' } }],
            },
          }],
        }],
      });
      expect(loggedEvents()).toEqual(['message.duplicate', 'message.received']);
      expect(attachInboundMedia).toHaveBeenCalledTimes(1);
    });

    function editPayload() {
      return {
        entry: [{
          changes: [{
            value: {
              messages: [{
                from: '447700900100',
                id: 'wamid.edit',
                type: 'edit',
                edit: {
                  original_message_id: 'wamid.original',
                  message: { type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } },
                },
              }],
              contacts: [{ profile: { name: 'Dave Whitfield' } }],
            },
          }],
        }],
      };
    }

    test('a re-delivered edit does not attach its photo a second time', async () => {
      applyWhatsAppEdit.mockResolvedValue({ duplicate: true, threadId: 8, messageId: 9, customerId: null });
      const res = await request(app).post('/whatsapp').send(editPayload());
      expect(res.status).toBe(200);
      expect(applyWhatsAppEdit).toHaveBeenCalledTimes(1);
      expect(attachInboundMedia).not.toHaveBeenCalled();
      expect(loggedEvents()).toEqual(['message.edited']);
    });

    test('a first-time edit still attaches its photo', async () => {
      applyWhatsAppEdit.mockResolvedValue({ threadId: 8, messageId: 9, customerId: null });
      await request(app).post('/whatsapp').send(editPayload());
      expect(attachInboundMedia).toHaveBeenCalledTimes(1);
    });
  });

  describe('Meta account, template and number events', () => {
    function accountPayload(field, value) {
      return { object: 'whatsapp_business_account', entry: [{ id: 'waba-1', changes: [{ field, value }] }] };
    }

    test('an account violation is logged and raised to the office', async () => {
      const value = { event: 'ACCOUNT_VIOLATION', violation_info: { violation_type: 'SPAM' } };
      const res = await request(app).post('/whatsapp').send(accountPayload('account_update', value));
      expect(res.status).toBe(200);
      expect(logIntegrationEvent).toHaveBeenCalledWith('whatsapp', 'in', 'account_update.account_violation', value, 'ok');
      expect(notifyOffice).toHaveBeenCalledWith({
        kind: 'whatsapp_alert',
        message: expect.stringMatching(/policy violation/i),
      });
      expect(ingestWhatsAppMessage).not.toHaveBeenCalled();
      expect(applyWhatsAppMessageStatuses).not.toHaveBeenCalled();
    });

    test('a paused template is raised to the office', async () => {
      await request(app).post('/whatsapp').send(accountPayload('message_template_status_update', {
        event: 'PAUSED', message_template_name: 'quote_followup', reason: 'NONE',
      }));
      expect(notifyOffice).toHaveBeenCalledWith({
        kind: 'whatsapp_alert',
        message: expect.stringMatching(/"quote_followup" was paused/),
      });
    });

    test('an approved template is logged without a notification', async () => {
      await request(app).post('/whatsapp').send(accountPayload('message_template_status_update', {
        event: 'APPROVED', message_template_name: 'quote_sent', reason: 'NONE',
      }));
      expect(loggedEvents()).toEqual(['message_template_status_update.approved']);
      expect(notifyOffice).not.toHaveBeenCalled();
    });

    test('account events and messages in one POST are each handled', async () => {
      const res = await request(app).post('/whatsapp').send({
        entry: [{
          changes: [
            { field: 'account_update', value: { event: 'ACCOUNT_RESTRICTION', restriction_info: [] } },
            {
              field: 'messages',
              value: {
                messages: [{ from: '447700900100', id: 'wamid.3', type: 'text', text: { body: 'Hello' } }],
                contacts: [{ profile: { name: 'Dave Whitfield' } }],
              },
            },
          ],
        }],
      });
      expect(res.status).toBe(200);
      expect(notifyOffice).toHaveBeenCalledTimes(1);
      expect(ingestWhatsAppMessage).toHaveBeenCalledTimes(1);
    });

    test('a failing account event is logged as an error and later changes still run', async () => {
      logIntegrationEvent.mockRejectedValueOnce(new Error('db down'));
      const res = await request(app).post('/whatsapp').send({
        entry: [{
          changes: [
            { field: 'account_update', value: { event: 'ACCOUNT_VIOLATION' } },
            {
              field: 'messages',
              value: {
                messages: [{ from: '447700900100', id: 'wamid.4', type: 'text', text: { body: 'Hello' } }],
                contacts: [{ profile: { name: 'Dave Whitfield' } }],
              },
            },
          ],
        }],
      });
      expect(res.status).toBe(200);
      expect(logIntegrationEvent).toHaveBeenCalledWith('whatsapp', 'in', 'webhook.error', {
        field: 'account_update',
        error: 'db down',
      }, 'error');
      expect(ingestWhatsAppMessage).toHaveBeenCalledTimes(1);
    });

    test('messages and statuses are processed whatever the field says, or with no field at all', async () => {
      await request(app).post('/whatsapp').send(textPayload('Hello', { field: 'messages' }));
      await request(app).post('/whatsapp').send(textPayload('Hello again', { id: 'wamid.5' }));
      await request(app).post('/whatsapp').send({
        entry: [{ changes: [{ field: 'some_future_field', value: { statuses: [{ id: 'wamid.out', status: 'delivered' }] } }] }],
      });
      expect(ingestWhatsAppMessage).toHaveBeenCalledTimes(2);
      expect(applyWhatsAppMessageStatuses).toHaveBeenCalledTimes(1);
      expect(notifyOffice).not.toHaveBeenCalled();
    });
  });

  describe('website enquiry WhatsApp preference', () => {
    const enquiry = {
      ref: 'ENQ-261209-A1',
      service: 'Flat Roofing',
      first_name: 'Priya',
      last_name: 'Nair',
      phone: '07700 900300',
      email: 'priya@example.co.uk',
      message: 'Flat roof leaking',
      consent: 'yes',
    };

    beforeEach(() => {
      process.env.WEBSITE_ENQUIRY_SECRET = 'landing-secret-value';
      ingestInbound.mockResolvedValue({ customerId: 12, leadId: 34, messageId: 56, matched: false });
    });

    function postEnquiry(body) {
      return request(app)
        .post('/website')
        .set('X-Enquiry-Secret', 'landing-secret-value')
        .send(body);
    }

    test('choosing WhatsApp as preferred contact records an opt-in', async () => {
      const res = await postEnquiry({ ...enquiry, contact_pref: 'WhatsApp' });
      expect(res.status).toBe(200);
      expect(WhatsAppConsent.create).toHaveBeenCalledWith({
        phone: '07700900300',
        status: 'opted_in',
        source: 'website',
        user_id: null,
      });
    });

    test('any other preference records nothing', async () => {
      const res = await postEnquiry({ ...enquiry, contact_pref: 'Phone call' });
      expect(res.status).toBe(200);
      expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
      expect(WhatsAppConsent.create).not.toHaveBeenCalled();
    });

    test('a website form cannot undo an earlier STOP', async () => {
      const row = { phone: '07700900300', status: 'opted_out', source: 'keyword', update: jest.fn() };
      WhatsAppConsent.findOne.mockResolvedValue(row);
      const res = await postEnquiry({ ...enquiry, contact_pref: 'WhatsApp' });
      expect(res.status).toBe(200);
      expect(row.update).not.toHaveBeenCalled();
      expect(WhatsAppConsent.create).not.toHaveBeenCalled();
    });

    test('a consent failure does not fail the enquiry', async () => {
      WhatsAppConsent.findOne.mockRejectedValue(new Error('connection lost'));
      const res = await postEnquiry({ ...enquiry, contact_pref: 'WhatsApp' });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
    });
  });
});
