jest.mock('../models', () => ({
  User: { findOne: jest.fn(), findByPk: jest.fn() },
  SecurityEvent: { create: jest.fn() },
}));
jest.mock('../db', () => ({
  plain: (row) => {
    if (row == null) return null;
    return typeof row.toJSON === 'function' ? row.toJSON() : { ...row };
  },
}));

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const { User, SecurityEvent } = require('../models');
const { hashPassword, enforceCsrf } = require('../auth');
const authRoutes = require('../routes/auth');
const assistantRoutes = require('../routes/assistantAuth');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api', enforceCsrf);
app.use('/api/auth', authRoutes);
app.use('/api/assistant', assistantRoutes);

function csrfFrom(res) {
  const cookies = res.headers['set-cookie'] || [];
  const line = cookies.find((c) => c.startsWith('pdr_csrf='));
  return line ? decodeURIComponent(line.split(';')[0].slice('pdr_csrf='.length)) : '';
}

function stubUser(overrides = {}) {
  const password_hash = hashPassword(overrides.plainPassword || 'password123');
  const row = {
    id: 1,
    name: 'Paul Douglas',
    email: 'paul@pauldouglasroofing.co.uk',
    role: 'ADMIN',
    active: true,
    token_version: 0,
    financials_restricted: false,
    password_hash,
    ...overrides,
    update: jest.fn(async function update(values) { Object.assign(this, values); return this; }),
    toJSON() {
      const { update, toJSON, plainPassword, ...rest } = this;
      return rest;
    },
  };
  return row;
}

describe('assistant OAuth bridge', () => {
  const previous = process.env.ASSISTANT_SERVICE_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.ASSISTANT_SERVICE_SECRET = 'test-assistant-secret';
  });

  afterAll(() => {
    if (previous === undefined) delete process.env.ASSISTANT_SERVICE_SECRET;
    else process.env.ASSISTANT_SERVICE_SECRET = previous;
  });

  test('refuses a call without the service secret', async () => {
    const res = await request(app).post('/api/assistant/verify-login').send({
      email: 'paul@pauldouglasroofing.co.uk',
      password: 'password123',
    });
    expect(res.status).toBe(503);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  test('checks an office password and returns token_version without the hash', async () => {
    User.findOne.mockResolvedValue(stubUser());
    const res = await request(app)
      .post('/api/assistant/verify-login')
      .set('X-Assistant-Secret', 'test-assistant-secret')
      .send({ email: 'paul@pauldouglasroofing.co.uk', password: 'password123' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 1, role: 'ADMIN', token_version: 0, active: true });
    expect(res.body.password_hash).toBeUndefined();
    expect(SecurityEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      action: 'assistant_login_success', actor_user_id: 1,
    }));
  });

  test('refuses a field staff account', async () => {
    User.findOne.mockResolvedValue(stubUser({ role: 'STAFF' }));
    const res = await request(app)
      .post('/api/assistant/verify-login')
      .set('X-Assistant-Secret', 'test-assistant-secret')
      .send({ email: 'paul@pauldouglasroofing.co.uk', password: 'password123' });
    expect(res.status).toBe(403);
    expect(res.body.token_version).toBeUndefined();
  });

  test('disconnect bumps token_version and clears the CRM session', async () => {
    const user = stubUser();
    User.findOne.mockResolvedValue(user);
    User.findByPk.mockResolvedValue(user);
    const agent = request.agent(app);
    const loginRes = await agent.post('/api/auth/login').send({
      email: 'paul@pauldouglasroofing.co.uk',
      password: 'password123',
    });
    const res = await agent
      .post('/api/auth/disconnect-assistant')
      .set('X-CSRF-Token', csrfFrom(loginRes));
    expect(res.status).toBe(200);
    expect(user.update).toHaveBeenCalledWith({ token_version: 1 });
    expect(SecurityEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      action: 'assistant_disconnect',
    }));
    const cookies = res.headers['set-cookie'] || [];
    expect(cookies.some((c) => /pdr_token=;/i.test(c))).toBe(true);
  });
});
