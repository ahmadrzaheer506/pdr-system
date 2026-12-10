jest.mock('../models', () => {
  const contactModel = () => ({
    create: jest.fn(),
    findByPk: jest.fn(),
    findAll: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    destroy: jest.fn(),
    count: jest.fn(),
  });
  return {
    sequelize: { transaction: jest.fn(async (fn) => fn({})) },
    Customer: { create: jest.fn(), findByPk: jest.fn(), findAll: jest.fn(), update: jest.fn(), destroy: jest.fn() },
    CustomerSite: contactModel(),
    CustomerPhone: contactModel(),
    CustomerEmail: contactModel(),
    CustomerNote: contactModel(),
    CustomerFile: contactModel(),
    WhatsAppConsent: contactModel(),
    WhatsAppThread: contactModel(),
    Quote: {},
    Task: {},
    Message: { findOne: jest.fn() },
    Activity: {},
    Job: { update: jest.fn(), findAll: jest.fn(async () => []), findByPk: jest.fn() },
    InvoicePayment: { findAll: jest.fn(async () => []), findOne: jest.fn(), create: jest.fn() },
    JobAssignment: {},
    User: { findByPk: jest.fn(), findAll: jest.fn() },
    Invoice: { findAll: jest.fn(async () => []), findOne: jest.fn(async () => null), findByPk: jest.fn(), create: jest.fn() },
    Appointment: { update: jest.fn() },
    Lead: { create: jest.fn(), findAll: jest.fn(), findOne: jest.fn(), update: jest.fn() },
    Followup: {},
    StageHistory: {},
  };
});
jest.mock('../services/pipeline', () => ({
  STAGES: ['ENQUIRY'],
  STAGE_LABELS: { ENQUIRY: 'Enquiry' },
  setStage: jest.fn(),
  logActivity: jest.fn(),
  resolveLeadForCustomer: jest.fn(),
}));
jest.mock('../services/messenger', () => ({
  sendToCustomer: jest.fn(),
}));
jest.mock('../recordDelete', () => ({
  customerDeleteImpact: jest.fn(),
  destroyCustomer: jest.fn(),
}));
jest.mock('../stageGates', () => ({
  evaluateLeadStageMove: jest.fn(async () => ({ ok: true })),
  applyConfirmedJobStatus: jest.fn(async () => {}),
}));
jest.mock('../db', () => ({
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : row),
  nextRef: jest.fn(async () => 'L-0001'),
}));
jest.mock('../auth', () => {
  const actual = jest.requireActual('../auth');
  const state = { user: { id: 1, role: 'ADMIN', name: 'Paul' } };
  return {
    ...actual,
    requireAuth: (req, res, next) => { req.user = state.user; next(); },
    __setUser: (user) => { state.user = user; },
  };
});

const request = require('supertest');
const express = require('express');
const {
  Customer, CustomerPhone, CustomerSite, CustomerEmail, WhatsAppConsent, WhatsAppThread, Message,
} = require('../models');
const { logActivity } = require('../services/pipeline');
const { __setUser } = require('../auth');
const customers = require('../routes/customers');

const app = express();
app.use(express.json());
app.use('/api/customers', customers);
app.use((err, req, res, next) => { res.status(500).json({ error: err.message }); });

const URL = '/api/customers/9/phones/21/whatsapp-consent';

describe('PUT /api/customers/:id/phones/:phoneId/whatsapp-consent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'info').mockImplementation(() => {});
    __setUser({ id: 3, role: 'OFFICE', name: 'Lisa' });
    Customer.findByPk.mockResolvedValue({ id: 9, name: 'Dave Whitfield' });
    CustomerSite.findAll.mockResolvedValue([]);
    CustomerEmail.findAll.mockResolvedValue([]);
    CustomerPhone.findAll.mockResolvedValue([
      { id: 21, customer_id: 9, value: '07700 900100', normalised: '07700900100', type: 'mobile', is_primary: true },
    ]);
    WhatsAppConsent.findOne.mockResolvedValue(null);
    WhatsAppConsent.findAll.mockResolvedValue([]);
    WhatsAppConsent.create.mockImplementation(async (row) => ({ id: 1, ...row }));
    WhatsAppConsent.destroy.mockResolvedValue(1);
    WhatsAppThread.findAll.mockResolvedValue([]);
    Message.findOne.mockResolvedValue(null);
  });

  afterEach(() => {
    console.error.mockRestore();
    console.info.mockRestore();
  });

  test('office records that the customer must not be contacted on WhatsApp', async () => {
    WhatsAppConsent.findAll.mockResolvedValue([
      { phone: '07700900100', status: 'opted_out', source: 'office', user_id: 3 },
    ]);
    const res = await request(app).put(URL).send({ status: 'opted_out' });
    expect(res.status).toBe(200);
    expect(WhatsAppConsent.create).toHaveBeenCalledWith({
      phone: '07700900100',
      status: 'opted_out',
      source: 'office',
      user_id: 3,
    });
    expect(logActivity).toHaveBeenCalledWith(9, 3, 'whatsapp_consent', '07700 900100: must not be contacted on WhatsApp');
    expect(res.body.ok).toBe(true);
    expect(res.body.whatsapp_consent).toEqual([
      expect.objectContaining({ phone_id: 21, value: '07700 900100', status: 'opted_out', source: 'office' }),
    ]);
  });

  test('office records that the customer agreed to WhatsApp', async () => {
    const res = await request(app).put(URL).send({ status: 'opted_in' });
    expect(res.status).toBe(200);
    expect(WhatsAppConsent.create).toHaveBeenCalledWith(expect.objectContaining({
      phone: '07700900100', status: 'opted_in', source: 'office', user_id: 3,
    }));
    expect(logActivity).toHaveBeenCalledWith(9, 3, 'whatsapp_consent', '07700 900100: agreed to WhatsApp messages');
  });

  test('"unset" clears the record back to not recorded', async () => {
    const res = await request(app).put(URL).send({ status: 'unset' });
    expect(res.status).toBe(200);
    expect(WhatsAppConsent.destroy).toHaveBeenCalledWith({ where: { phone: '07700900100' } });
    expect(WhatsAppConsent.create).not.toHaveBeenCalled();
    expect(logActivity).toHaveBeenCalledWith(9, 3, 'whatsapp_consent', expect.stringMatching(/not recorded/));
  });

  test('rejects an unknown status before touching anything', async () => {
    for (const body of [{}, { status: 'maybe' }, { status: '' }, { status: ['opted_in'] }]) {
      const res = await request(app).put(URL).send(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/Choose agreed/);
    }
    expect(WhatsAppConsent.create).not.toHaveBeenCalled();
    expect(WhatsAppConsent.destroy).not.toHaveBeenCalled();
    expect(logActivity).not.toHaveBeenCalled();
  });

  test('404 when the customer does not exist', async () => {
    Customer.findByPk.mockResolvedValue(null);
    const res = await request(app).put(URL).send({ status: 'opted_out' });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Customer not found');
    expect(WhatsAppConsent.create).not.toHaveBeenCalled();
  });

  test('404 when the phone belongs to another customer', async () => {
    const res = await request(app).put('/api/customers/9/phones/999/whatsapp-consent').send({ status: 'opted_out' });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Phone number not found');
    expect(WhatsAppConsent.create).not.toHaveBeenCalled();
  });

  test('a database failure returns a clear 500 and logs no activity', async () => {
    WhatsAppConsent.create.mockRejectedValue(new Error('connection lost'));
    const res = await request(app).put(URL).send({ status: 'opted_out' });
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/Could not save the WhatsApp permission/);
    expect(res.body.error).not.toMatch(/connection lost/);
    expect(logActivity).not.toHaveBeenCalled();
  });

  test('field staff cannot change the permission', async () => {
    __setUser({ id: 5, role: 'STAFF', name: 'Jamie' });
    const res = await request(app).put(URL).send({ status: 'opted_out' });
    expect(res.status).toBe(403);
    expect(WhatsAppConsent.create).not.toHaveBeenCalled();
  });
});
