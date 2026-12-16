jest.mock('../auth', () => ({
  requireAuth: (req, res, next) => { req.user = { id: 3, role: 'STAFF' }; next(); },
  asyncHandler: (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
}));
jest.mock('../db', () => ({
  getSetting: jest.fn(),
  DATA_DIR: '/tmp',
  todayStr: () => '2026-09-24',
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : row),
}));
jest.mock('../services/pipeline', () => ({ logActivity: jest.fn() }));
jest.mock('../services/timesheets', () => ({
  jobClockInClosed: jest.fn(async () => false),
  paidInvoiceJobIds: jest.fn(async () => new Set()),
}));
jest.mock('../models', () => ({
  Job: { findByPk: jest.fn(), findAll: jest.fn() },
  Customer: {},
  User: { findAll: jest.fn().mockResolvedValue([]) },
  JobAssignment: { findOne: jest.fn(), findAll: jest.fn() },
  JobDayAssignment: { findOne: jest.fn(), findAll: jest.fn().mockResolvedValue([]) },
  JobMessage: { findAll: jest.fn(), create: jest.fn() },
  HolidayRequest: { findAll: jest.fn() },
  Timesheet: {},
  JobMaterialLine: { findAll: jest.fn(), findOne: jest.fn(), create: jest.fn(), max: jest.fn() },
  JobChecklistItem: { findAll: jest.fn(), findOne: jest.fn(), create: jest.fn(), max: jest.fn() },
  JobFile: { findAll: jest.fn().mockResolvedValue([]), findOne: jest.fn(), create: jest.fn() },
  Notification: { bulkCreate: jest.fn().mockResolvedValue([]), update: jest.fn().mockResolvedValue([0]), findAll: jest.fn().mockResolvedValue([]) },
}));

const request = require('supertest');
const express = require('express');
const { Job, JobDayAssignment, JobMaterialLine } = require('../models');
const staff = require('../routes/staff');

const app = express();
app.use(express.json());
app.use('/api/staff', staff);
app.use((err, req, res, next) => { res.status(500).json({ error: err.message }); });

describe('GET /api/staff/jobs/:id/messages', () => {
  beforeEach(() => jest.clearAllMocks());

  test('assigned staff can poll Job Chat', async () => {
    const { JobMessage } = require('../models');
    Job.findByPk.mockResolvedValue({ id: 8 });
    JobDayAssignment.findOne.mockResolvedValue({ job_id: 8, user_id: 3 });
    JobMessage.findAll.mockResolvedValue([
      { toJSON: () => ({ id: 11, body: 'On site', created_at: '2026-09-24', User: { name: 'Paul' } }) },
    ]);
    const res = await request(app).get('/api/staff/jobs/8/messages');
    expect(res.status).toBe(200);
    expect(res.body.messages[0]).toMatchObject({ id: 11, body: 'On site', user_name: 'Paul' });
    const { Notification } = require('../models');
    expect(Notification.update).toHaveBeenCalledWith(
      { read_at: expect.any(Date) },
      { where: { user_id: 3, kind: 'job_chat', job_id: 8, read_at: null } },
    );
  });

  test('unassigned staff cannot poll Job Chat', async () => {
    Job.findByPk.mockResolvedValue({ id: 8 });
    JobDayAssignment.findOne.mockResolvedValue(null);
    const res = await request(app).get('/api/staff/jobs/8/messages');
    expect(res.status).toBe(403);
  });
});

describe('GET /api/staff/jobs', () => {
  beforeEach(() => jest.clearAllMocks());

  function jobRow(overrides) {
    const row = {
      id: 25,
      title: 'M19 3FD',
      address: 'M19 3FD',
      start_date: '2026-09-20',
      end_date: '2026-09-20',
      start_time: '08:00',
      end_time: '16:30',
      status: 'IN_PROGRESS',
      priority: 'normal',
      Customer: { name: 'Test' },
      selectedPhone: null,
      ...overrides,
    };
    return { ...row, toJSON: () => row };
  }

  test('includes an unfinished job booked before the from date', async () => {
    JobDayAssignment.findAll
      .mockResolvedValueOnce([{ job_id: 25, work_date: '2026-09-20' }])
      .mockResolvedValueOnce([{ job_id: 25, user_id: 3, User: { name: 'Ryan Campbell' } }]);
    Job.findAll.mockResolvedValue([jobRow()]);
    const res = await request(app).get('/api/staff/jobs').query({ from: '2026-09-24', to: '2026-10-07' });
    expect(res.status).toBe(200);
    expect(res.body.jobs).toHaveLength(1);
    expect(res.body.jobs[0]).toMatchObject({
      id: 25,
      title: 'M19 3FD',
      work_dates: ['2026-09-20'],
    });
  });

  test('omits a paid job booked before the from date', async () => {
    JobDayAssignment.findAll.mockResolvedValueOnce([{ job_id: 25, work_date: '2026-09-20' }]);
    Job.findAll.mockResolvedValue([jobRow({ status: 'PAID' })]);
    const res = await request(app).get('/api/staff/jobs').query({ from: '2026-09-24', to: '2026-10-07' });
    expect(res.status).toBe(200);
    expect(res.body.jobs).toEqual([]);
    expect(JobDayAssignment.findAll).toHaveBeenCalledTimes(1);
  });
});

describe('staff job kit (requirement 7.3)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('assigned staff can add a materials line', async () => {
    Job.findByPk.mockResolvedValue({ id: 8, customer_id: 7, title: 'Porch' });
    JobDayAssignment.findOne.mockResolvedValue({ job_id: 8, user_id: 3 });
    JobMaterialLine.max.mockResolvedValue(-1);
    JobMaterialLine.create.mockResolvedValue({
      id: 2, job_id: 8, description: 'EPDM', qty: 8, unit: 'm²', status: 'needed', sort_order: 0,
    });
    const res = await request(app).post('/api/staff/jobs/8/materials').send({ description: 'EPDM', qty: 8, unit: 'm²' });
    expect(res.status).toBe(200);
    expect(res.body.line.description).toBe('EPDM');
  });

  test('unassigned staff cannot change materials', async () => {
    Job.findByPk.mockResolvedValue({ id: 8, customer_id: 7, title: 'Porch' });
    JobDayAssignment.findOne.mockResolvedValue(null);
    const res = await request(app).post('/api/staff/jobs/8/materials').send({ description: 'EPDM' });
    expect(res.status).toBe(403);
    expect(JobMaterialLine.create).not.toHaveBeenCalled();
  });
});
