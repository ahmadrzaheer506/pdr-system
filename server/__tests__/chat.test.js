jest.mock('../auth', () => ({
  requireAuth: (req, res, next) => {
    req.user = { id: 3, role: 'STAFF', name: 'Jamie Fisher' };
    next();
  },
  asyncHandler: (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
}));
jest.mock('../db', () => ({
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : row),
}));
jest.mock('../integrations/email', () => ({ send: jest.fn() }));
jest.mock('../models', () => ({
  TeamMessage: { findAll: jest.fn(), create: jest.fn() },
  User: { findAll: jest.fn(), findByPk: jest.fn() },
  Notification: { bulkCreate: jest.fn(), findOne: jest.fn() },
}));

const request = require('supertest');
const express = require('express');
const { TeamMessage, User, Notification } = require('../models');
const chat = require('../routes/chat');

const app = express();
app.use(express.json());
app.use('/api/chat', chat);
app.use((err, req, res, next) => { res.status(500).json({ error: err.message }); });

describe('POST /api/chat', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Notification.bulkCreate.mockResolvedValue([]);
    Notification.findOne.mockResolvedValue(null);
    TeamMessage.create.mockResolvedValue({ id: 44 });
    User.findAll.mockImplementation(async (opts) => {
      const attrs = opts?.attributes || [];
      if (attrs.length === 1 && attrs[0] === 'id') {
        return [{ id: 4 }, { id: 1 }];
      }
      return [
        {
          id: 4, role: 'STAFF', email: 'daley@example.com', name: 'Daley',
          notification_prefs: { in_app: {} },
        },
        {
          id: 1, role: 'ADMIN', email: 'paul@example.com', name: 'Paul',
          notification_prefs: { in_app: {} },
        },
      ];
    });
  });

  test('notifies other active users of a new Team Chat message', async () => {
    const res = await request(app).post('/api/chat').send({ body: 'Van is 10 minutes out' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 44 });
    expect(TeamMessage.create).toHaveBeenCalledWith({ user_id: 3, body: 'Van is 10 minutes out' });
    expect(Notification.bulkCreate).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          user_id: 4, kind: 'team_chat', message: 'Jamie: Van is 10 minutes out',
        }),
        expect.objectContaining({
          user_id: 1, kind: 'team_chat',
        }),
      ]),
      expect.anything(),
    );
    const created = Notification.bulkCreate.mock.calls[0][0];
    expect(created.every((row) => row.user_id !== 3)).toBe(true);
  });

  test('strips quote amounts from Team Chat when the reader is STAFF', async () => {
    TeamMessage.findAll.mockResolvedValue([{
      toJSON: () => ({
        id: 9,
        body: 'Customer accepted £1,895.00 — van 8am',
        created_at: '2026-12-11T10:00:00.000Z',
        User: { name: 'Paul', color: '#ea580c', role: 'ADMIN' },
      }),
    }]);
    const res = await request(app).get('/api/chat');
    expect(res.status).toBe(200);
    expect(res.body.messages[0].body).toBe('Customer accepted — van 8am');
  });

  test('rejects an empty body', async () => {
    const res = await request(app).post('/api/chat').send({ body: '   ' });
    expect(res.status).toBe(400);
    expect(TeamMessage.create).not.toHaveBeenCalled();
    expect(Notification.bulkCreate).not.toHaveBeenCalled();
  });
});
