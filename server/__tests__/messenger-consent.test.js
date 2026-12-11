jest.mock('../models', () => ({
  Customer: { update: jest.fn() },
  Lead: { findByPk: jest.fn() },
  Message: { create: jest.fn(), findOne: jest.fn() },
  CustomerPhone: {},
  CustomerEmail: {},
  WhatsAppConsent: { findOne: jest.fn() },
  WhatsAppThread: { findOne: jest.fn() },
}));
jest.mock('../services/pipeline', () => ({ logActivity: jest.fn() }));
jest.mock('../customerContacts', () => ({
  loadCustomerWithContacts: jest.fn(),
  applyLeadContacts: jest.fn(),
}));
jest.mock('../integrations/whatsapp', () => ({
  canMetaFetchMedia: jest.fn(() => false),
  LOCALHOST_PDF_WARNING: 'localhost pdf skipped',
  MEDIA_FETCH_ERROR: 'could not download pdf',
  isFatalGraphError: jest.fn(() => false),
  logWhatsApp: jest.fn(),
  waNumber: (p) => String(p || '').replace(/\D/g, ''),
  sendDocument: jest.fn(),
  sendTemplate: jest.fn(),
  sendText: jest.fn(),
}));
jest.mock('../integrations/email', () => ({ send: jest.fn() }));
jest.mock('../integrations/meta', () => ({ sendPageMessage: jest.fn() }));

const { Customer, Lead, Message, WhatsAppConsent, WhatsAppThread } = require('../models');
const contacts = require('../customerContacts');
const whatsapp = require('../integrations/whatsapp');
const email = require('../integrations/email');
const consent = require('../services/whatsappConsent');
const { sendToCustomer } = require('../services/messenger');

describe('sendToCustomer WhatsApp consent gate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    contacts.loadCustomerWithContacts.mockResolvedValue({ id: 9, phone: '07700 900100', email: 'dave@example.com' });
    Customer.update.mockResolvedValue([1]);
    Message.create.mockResolvedValue({ id: 55 });
    Message.findOne.mockResolvedValue(null);
    WhatsAppConsent.findOne.mockResolvedValue(null);
    WhatsAppThread.findOne.mockResolvedValue(null);
    whatsapp.sendText.mockResolvedValue({ simulated: false, wa_id: 'wamid.text' });
    whatsapp.sendTemplate.mockResolvedValue({ simulated: false, wa_id: 'wamid.tpl' });
    email.send.mockResolvedValue({ simulated: false });
  });

  test('a quote template still sends when no permission is recorded', async () => {
    const result = await sendToCustomer(9, 'whatsapp', 'Quote body', {
      template: 'quote_sent',
      allowTextFallback: false,
    });
    expect(whatsapp.sendTemplate).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'sent', waId: 'wamid.tpl' });
  });

  test('a template is refused for a number that opted out, and nothing is sent or recorded', async () => {
    WhatsAppConsent.findOne.mockResolvedValue({ phone: '07700900100', status: 'opted_out' });
    const err = await sendToCustomer(9, 'whatsapp', 'Quote body', {
      template: 'quote_sent',
      allowTextFallback: false,
      quoteId: 4,
    }).catch((e) => e);
    expect(err.code).toBe(consent.OPTED_OUT_CODE);
    expect(err.message).toMatch(/asked not to be contacted on WhatsApp/i);
    expect(WhatsAppConsent.findOne).toHaveBeenCalledWith({ where: { phone: '07700900100' } });
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
    expect(whatsapp.sendText).not.toHaveBeenCalled();
    expect(whatsapp.sendDocument).not.toHaveBeenCalled();
    expect(Message.create).not.toHaveBeenCalled();
  });

  test('the opt-out check uses the number the message is actually going to', async () => {
    WhatsAppConsent.findOne.mockImplementation(async ({ where }) => (
      where.phone === '07700900200' ? { phone: '07700900200', status: 'opted_out' } : null
    ));
    await expect(sendToCustomer(9, 'whatsapp', 'Quote body', {
      template: 'quote_sent',
      phone: '+447700900200',
    })).rejects.toMatchObject({ code: consent.OPTED_OUT_CODE });

    Lead.findByPk.mockResolvedValue({ id: 40, customer_id: 9 });
    contacts.applyLeadContacts.mockReturnValue({ phone: '07700 900200', email: 'dave@example.com' });
    await expect(sendToCustomer(9, 'whatsapp', 'Quote body', {
      template: 'quote_sent',
      leadId: 40,
    })).rejects.toMatchObject({ code: consent.OPTED_OUT_CODE });
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
  });

  test('a typed reply is still allowed after an opt-out (customer wrote in again)', async () => {
    WhatsAppConsent.findOne.mockResolvedValue({ phone: '07700900100', status: 'opted_out' });
    const result = await sendToCustomer(9, 'whatsapp', 'Thanks, we will call you');
    expect(whatsapp.sendText).toHaveBeenCalledWith('07700 900100', 'Thanks, we will call you');
    expect(result.status).toBe('sent');
    expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
  });

  test('email is never affected by a WhatsApp opt-out', async () => {
    WhatsAppConsent.findOne.mockResolvedValue({ phone: '07700900100', status: 'opted_out' });
    const result = await sendToCustomer(9, 'email', 'Quote body', { subject: 'Your quote' });
    expect(email.send).toHaveBeenCalled();
    expect(result.status).toBe('sent');
    expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
  });

  test('an automatic send is refused when there is no WhatsApp opt-in', async () => {
    const err = await sendToCustomer(9, 'whatsapp', 'Follow-up body', {
      template: 'quote_followup',
      requireWhatsAppOptIn: true,
    }).catch((e) => e);
    expect(err.code).toBe(consent.NO_OPT_IN_CODE);
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
    expect(Message.create).not.toHaveBeenCalled();
  });

  test('an automatic send goes out when the customer has a WhatsApp chat', async () => {
    WhatsAppThread.findOne.mockResolvedValue({ id: 8 });
    const result = await sendToCustomer(9, 'whatsapp', 'Follow-up body', {
      template: 'quote_followup',
      templateParams: ['Dave', 'Felt overlay'],
      requireWhatsAppOptIn: true,
    });
    expect(whatsapp.sendTemplate).toHaveBeenCalledWith('07700 900100', 'quote_followup', ['Dave', 'Felt overlay'], { headerDocument: null });
    expect(result.status).toBe('sent');
  });

  test('an automatic send goes out when the office recorded an opt-in', async () => {
    WhatsAppConsent.findOne.mockResolvedValue({ phone: '07700900100', status: 'opted_in' });
    const result = await sendToCustomer(9, 'whatsapp', 'Follow-up body', {
      template: 'quote_followup',
      requireWhatsAppOptIn: true,
    });
    expect(whatsapp.sendTemplate).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('sent');
  });

  test('a failed permission lookup does not stop a quote going out', async () => {
    WhatsAppConsent.findOne.mockRejectedValue(new Error('connection lost'));
    const result = await sendToCustomer(9, 'whatsapp', 'Quote body', { template: 'quote_sent' });
    expect(whatsapp.sendTemplate).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('sent');
  });

  test('a customer with no phone still gets the usual error', async () => {
    contacts.loadCustomerWithContacts.mockResolvedValue({ id: 9, phone: null, email: null });
    await expect(sendToCustomer(9, 'whatsapp', 'Quote body', { template: 'quote_sent' }))
      .rejects.toThrow('Customer has no phone number on record');
    expect(WhatsAppConsent.findOne).not.toHaveBeenCalled();
  });
});
