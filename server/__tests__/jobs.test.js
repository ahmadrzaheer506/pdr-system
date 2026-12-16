jest.mock('../auth', () => ({
  requireAuth: (req, res, next) => { req.user = { id: 1, role: 'ADMIN' }; next(); },
  requireOffice: (req, res, next) => next(),
  asyncHandler: (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
}));
jest.mock('../db', () => ({
  sequelize: {},
  todayStr: () => '2026-09-24',
  plain: (row) => (row && typeof row.toJSON === 'function' ? row.toJSON() : row),
  getSetting: jest.fn(async () => null),
}));
jest.mock('../services/pipeline', () => ({
  setStage: jest.fn(),
  logActivity: jest.fn(),
  resolveLeadForCustomer: jest.fn(async () => null),
  canPromoteToScheduled: (stage) => stage === 'WON' || stage === 'UNSCHEDULED',
  syncStageForCreatedJob: jest.fn(),
}));
jest.mock('../services/schedulerEngine', () => ({ buildContext: jest.fn(), validateProposal: jest.fn(), proposalConflicts: jest.fn(() => []) }));
jest.mock('../integrations/ai', () => ({
  transcribe: jest.fn(async () => ({ available: false, hint: 'no key' })),
}));
jest.mock('../customerContacts', () => ({
  loadCustomerWithContacts: jest.fn(),
  resolveCustomerContactSelection: jest.fn(),
  formatSite: jest.fn(),
}));
jest.mock('../geocode', () => ({
  ensureJobSitePoint: jest.fn(async () => null),
  geocodeAddress: jest.fn(async () => null),
}));
jest.mock('../calendarSync', () => ({
  syncJob: jest.fn(async () => {}),
}));
jest.mock('../jobLifecycle', () => ({
  unscheduledWhere: jest.fn(async () => ({ status: 'PENDING' })),
  onJobStatusAdvanced: jest.fn(async () => {}),
  syncJobsToStage: jest.fn(async () => {}),
}));
jest.mock('../models', () => ({
  Job: { findByPk: jest.fn(), findAll: jest.fn(), create: jest.fn() },
  Customer: { findByPk: jest.fn() },
  Lead: {},
  Quote: {},
  User: { findAll: jest.fn().mockResolvedValue([]) },
  HolidayRequest: { findAll: jest.fn().mockResolvedValue([]) },
  JobAssignment: { destroy: jest.fn(), findOrCreate: jest.fn() },
  JobDayAssignment: { destroy: jest.fn(), findOrCreate: jest.fn(), findAll: jest.fn().mockResolvedValue([]), findOne: jest.fn() },
  JobMessage: { findAll: jest.fn(), create: jest.fn() },
  JobMaterialLine: { findAll: jest.fn(), findOne: jest.fn(), create: jest.fn(), max: jest.fn() },
  JobChecklistItem: {
    findAll: jest.fn(), findOne: jest.fn(), create: jest.fn(), max: jest.fn(),
    destroy: jest.fn(), bulkCreate: jest.fn(),
  },
  JobFile: { findAll: jest.fn().mockResolvedValue([]), findOne: jest.fn(), create: jest.fn() },
  JobVariation: { findAll: jest.fn().mockResolvedValue([]), findOne: jest.fn(), create: jest.fn(), max: jest.fn() },
  Notification: { bulkCreate: jest.fn().mockResolvedValue([]), update: jest.fn().mockResolvedValue([0]), findAll: jest.fn().mockResolvedValue([]) },
  Invoice: { findOne: jest.fn().mockResolvedValue(null) },
  AiProposal: {},
  Skill: {
    findAll: jest.fn(async () => [
      { id: 1, slug: 'roofing', name: 'Roofing', sort_order: 0 },
      { id: 2, slug: 'flat_roofing', name: 'Flat Roofing', sort_order: 1 },
    ]),
  },
  JobType: { findAll: jest.fn(async () => []) },
}));

const request = require('supertest');
const express = require('express');
const { Job } = require('../models');
const jobLifecycle = require('../jobLifecycle');
const jobs = require('../routes/jobs');

const app = express();
app.use(express.json());
app.use('/api/jobs', jobs);
app.use((err, req, res, next) => { res.status(500).json({ error: err.message }); });

describe('PUT /api/jobs/:id/status (requirement 7.2)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('allows skipping ahead', async () => {
    const row = {
      id: 4,
      title: 'Re-roof',
      status: 'PENDING',
      customer_id: 9,
      completed_at: null,
      update: jest.fn(async function patch(fields) { Object.assign(this, fields); }),
    };
    Job.findByPk.mockResolvedValue(row);
    const { Customer } = require('../models');
    Customer.findByPk.mockResolvedValue({ stage: 'WON' });

    const res = await request(app).put('/api/jobs/4/status').send({ status: 'IN_PROGRESS' });
    expect(res.status).toBe(200);
    expect(row.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'IN_PROGRESS' }));
    expect(jobLifecycle.onJobStatusAdvanced).toHaveBeenCalledWith(row, 'IN_PROGRESS', 1);
  });

  test('rejects moving backwards', async () => {
    Job.findByPk.mockResolvedValue({
      id: 4,
      title: 'Re-roof',
      status: 'COMPLETED',
      customer_id: 9,
      update: jest.fn(),
    });
    const res = await request(app).put('/api/jobs/4/status').send({ status: 'SCHEDULED' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Job status can only move forward');
  });

  test('paid jobs are settled so they leave Unscheduled when the invoice is already paid', async () => {
    const row = {
      id: 4,
      title: 'Re-roof',
      status: 'PENDING',
      customer_id: 9,
      completed_at: null,
      update: jest.fn(async function patch(fields) { Object.assign(this, fields); }),
    };
    Job.findByPk.mockResolvedValue(row);
    const { Customer, Invoice } = require('../models');
    Customer.findByPk.mockResolvedValue({ stage: 'COMPLETED' });
    Invoice.findOne.mockResolvedValue({ id: 12, status: 'paid', ref: 'INV-1' });

    const res = await request(app).put('/api/jobs/4/status').send({ status: 'PAID' });
    expect(res.status).toBe(200);
    expect(jobLifecycle.onJobStatusAdvanced).toHaveBeenCalledWith(row, 'PAID', 1);
  });

  test('blocks invoiced and paid when the job has no invoice', async () => {
    const row = {
      id: 4,
      title: 'Re-roof',
      status: 'COMPLETED',
      customer_id: 9,
      completed_at: new Date(),
      update: jest.fn(),
    };
    Job.findByPk.mockResolvedValue(row);
    const { Invoice } = require('../models');
    Invoice.findOne.mockResolvedValue(null);

    const invoiced = await request(app).put('/api/jobs/4/status').send({ status: 'INVOICED' });
    expect(invoiced.status).toBe(409);
    expect(invoiced.body.gate.code).toBe('create_invoice');
    expect(row.update).not.toHaveBeenCalled();

    const paid = await request(app).put('/api/jobs/4/status').send({ status: 'PAID' });
    expect(paid.status).toBe(409);
    expect(paid.body.gate.code).toBe('create_invoice');
  });

  test('asks to record payment when moving to paid with an unpaid invoice', async () => {
    const row = {
      id: 4,
      title: 'Re-roof',
      status: 'INVOICED',
      customer_id: 9,
      update: jest.fn(),
    };
    Job.findByPk.mockResolvedValue(row);
    const { Invoice } = require('../models');
    Invoice.findOne.mockResolvedValue({ id: 12, status: 'sent', ref: 'INV-1' });

    const res = await request(app).put('/api/jobs/4/status').send({ status: 'PAID' });
    expect(res.status).toBe(409);
    expect(res.body.gate.code).toBe('pay_invoice');
    expect(res.body.gate.invoiceId).toBe(12);
    expect(row.update).not.toHaveBeenCalled();
  });
});

describe('POST /api/jobs', () => {
  beforeEach(() => jest.clearAllMocks());

  test('moves the lead to Unscheduled when a pending job is created', async () => {
    const contacts = require('../customerContacts');
    const { Customer } = require('../models');
    const { resolveLeadForCustomer, syncStageForCreatedJob, logActivity } = require('../services/pipeline');
    Customer.findByPk.mockResolvedValue({ id: 9, name: 'Dave' });
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'WON' });
    contacts.resolveCustomerContactSelection.mockResolvedValue({
      site_id: null, phone_id: null, email_id: null, site: null, error: null,
    });
    Job.create.mockResolvedValue({ id: 4, lead_id: 2 });

    const res = await request(app).post('/api/jobs').send({ customer_id: 9, title: 'Re-roof' });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(4);
    expect(Job.create.mock.calls[0][0].status).toBe('PENDING');
    expect(syncStageForCreatedJob).toHaveBeenCalledWith(expect.objectContaining({
      customer_id: 9,
      lead_id: 2,
      title: 'Re-roof',
      status: 'PENDING',
    }), 1);
    expect(logActivity).toHaveBeenCalledWith(9, 1, 'job_created', expect.stringMatching(/Re-roof/), 'job', 4);
  });
});

describe('GET /api/jobs/:id/messages', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns Job Chat without the rest of the job card', async () => {
    const { JobMessage } = require('../models');
    Job.findByPk.mockResolvedValue({ id: 4 });
    JobMessage.findAll.mockResolvedValue([
      { toJSON: () => ({ id: 11, body: 'On site', User: { name: 'Jamie', color: '#16a34a' } }) },
    ]);
    const res = await request(app).get('/api/jobs/4/messages');
    expect(res.status).toBe(200);
    expect(res.body.messages).toEqual([
      expect.objectContaining({ id: 11, body: 'On site', user_name: 'Jamie' }),
    ]);
    expect(res.body.job).toBeUndefined();
    const { Notification } = require('../models');
    expect(Notification.update).toHaveBeenCalledWith(
      { read_at: expect.any(Date) },
      { where: { user_id: 1, kind: 'job_chat', job_id: 4, read_at: null } },
    );
  });
});

describe('POST /api/jobs/:id/messages', () => {
  beforeEach(() => jest.clearAllMocks());

  test('stores a Job Chat message without failing when nobody is opted in', async () => {
    const { JobMessage } = require('../models');
    Job.findByPk.mockResolvedValue({ id: 4, title: 'Re-roof' });
    JobMessage.create.mockResolvedValue({ id: 91 });
    const res = await request(app).post('/api/jobs/4/messages').send({ body: 'On site now' });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(91);
    expect(JobMessage.create).toHaveBeenCalledWith({ job_id: 4, user_id: 1, body: 'On site now' });
  });
});

describe('POST /api/jobs/:id/unschedule', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns scheduled jobs to pending, clears dates and crew', async () => {
    const row = {
      id: 4,
      title: 'Re-roof',
      status: 'SCHEDULED',
      customer_id: 9,
      lead_id: 2,
      start_date: '2026-10-08',
      end_date: '2026-10-09',
      update: jest.fn(async function patch(fields) { Object.assign(this, fields); }),
    };
    Job.findByPk.mockResolvedValue(row);
    const { Customer, JobDayAssignment } = require('../models');
    JobDayAssignment.findAll.mockResolvedValue([{ work_date: '2026-10-08', user_id: 3 }]);
    JobDayAssignment.destroy.mockResolvedValue(1);
    Customer.findByPk.mockResolvedValue({ stage: 'SCHEDULED' });
    const { resolveLeadForCustomer } = require('../services/pipeline');
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'SCHEDULED' });

    const res = await request(app).post('/api/jobs/4/unschedule').send();
    expect(res.status).toBe(200);
    expect(JobDayAssignment.destroy).toHaveBeenCalledWith({ where: { job_id: 4 }, transaction: undefined });
    expect(row.update).toHaveBeenCalledWith({ status: 'PENDING', start_date: null, end_date: null });
    const { setStage, logActivity } = require('../services/pipeline');
    expect(setStage).toHaveBeenCalledWith(9, 'UNSCHEDULED', 1, expect.stringMatching(/unscheduled/i), { leadId: 2 });
    expect(logActivity).toHaveBeenCalledWith(9, 1, 'job_unscheduled', expect.any(String), 'job', 4);
  });

  test('rejects jobs that are not scheduled or in progress', async () => {
    Job.findByPk.mockResolvedValue({
      id: 4,
      title: 'Re-roof',
      status: 'COMPLETED',
      customer_id: 9,
      update: jest.fn(),
    });
    const res = await request(app).post('/api/jobs/4/unschedule').send();
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/scheduled or in-progress/i);
  });
});

describe('PUT /api/jobs/:id required_skills (requirement 7.2)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('stores allowed skills and drops unknown values', async () => {
    const row = { id: 4, title: 'Re-roof', customer_id: 9, update: jest.fn() };
    Job.findByPk.mockResolvedValue(row);
    const res = await request(app).put('/api/jobs/4').send({
      required_skills: [
        { skill_id: 1, level: 'advanced' },
        { skill_id: 99, level: 'trainee' },
      ],
    });
    expect(res.status).toBe(200);
    expect(row.update).toHaveBeenCalledWith({
      required_skills: [{ skill_id: 1, level: 'advanced' }],
    });
  });
});

describe('job update notifications (notes, photos, checklist, variations)', () => {
  const { Notification, User, JobDayAssignment } = require('../models');

  function mockJobTeam() {
    User.findAll.mockImplementation(async (opts) => {
      const attrs = opts?.attributes || [];
      if (attrs.length === 1 && attrs[0] === 'id') return [{ id: 1 }, { id: 2 }];
      return [
        { id: 1, role: 'ADMIN', notification_prefs: { in_app: {} } },
        { id: 2, role: 'OFFICE', notification_prefs: { in_app: {} } },
        { id: 4, role: 'STAFF', notification_prefs: { in_app: {} } },
      ];
    });
    JobDayAssignment.findAll.mockResolvedValue([{ user_id: 4 }]);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockJobTeam();
  });

  afterEach(() => {
    User.findAll.mockReset();
    User.findAll.mockResolvedValue([]);
    JobDayAssignment.findAll.mockResolvedValue([]);
  });

  test('internal notes notify office and crew, not the sender', async () => {
    const row = { id: 4, title: 'Re-roof', customer_id: 9, notes: null, update: jest.fn() };
    Job.findByPk.mockResolvedValue(row);
    const res = await request(app).put('/api/jobs/4').send({ notes: 'Tiles on the van' });
    expect(res.status).toBe(200);
    const rows = Notification.bulkCreate.mock.calls[0][0];
    expect(rows.every((n) => n.kind === 'job_update')).toBe(true);
    expect(rows.map((n) => n.user_id).sort()).toEqual([2, 4]);
    expect(rows[0].message).toMatch(/internal note on Re-roof: Tiles on the van/);
  });

  test('required skills and materials do not notify', async () => {
    const { JobMaterialLine } = require('../models');
    const row = { id: 4, title: 'Re-roof', customer_id: 9, update: jest.fn() };
    Job.findByPk.mockResolvedValue(row);
    const skills = await request(app).put('/api/jobs/4').send({
      required_skills: [{ skill_id: 1, level: 'advanced' }],
    });
    expect(skills.status).toBe(200);
    expect(Notification.bulkCreate).not.toHaveBeenCalled();

    JobMaterialLine.max.mockResolvedValue(-1);
    JobMaterialLine.create.mockResolvedValue({
      id: 11, job_id: 4, description: 'Slate', qty: 20, unit: 'm²', status: 'needed', sort_order: 0,
    });
    const materials = await request(app).post('/api/jobs/4/materials').send({ description: 'Slate', qty: 20, unit: 'm²' });
    expect(materials.status).toBe(200);
    expect(Notification.bulkCreate).not.toHaveBeenCalled();
  });

  test('variations notify the job team', async () => {
    const { JobVariation } = require('../models');
    Job.findByPk.mockResolvedValue({ id: 4, title: 'Re-roof', customer_id: 9 });
    JobVariation.max.mockResolvedValue(-1);
    JobVariation.create.mockResolvedValue({
      id: 2, job_id: 4, description: 'Lead soakers', amount: 180, sort_order: 0,
    });
    const res = await request(app).post('/api/jobs/4/variations').send({ description: 'Lead soakers', amount: 180 });
    expect(res.status).toBe(200);
    expect(Notification.bulkCreate).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'job_update', user_id: 2, entity_type: 'job_variation' }),
        expect.objectContaining({ kind: 'job_update', user_id: 4 }),
      ]),
      expect.anything(),
    );
  });

  test('schedule date changes notify; same notes do not', async () => {
    const row = {
      id: 4,
      title: 'Re-roof',
      customer_id: 9,
      notes: 'Tiles on',
      start_date: '2026-09-24',
      end_date: '2026-09-24',
      start_time: null,
      end_time: null,
      status: 'SCHEDULED',
      update: jest.fn(async function patch(fields) { Object.assign(this, fields); }),
      reload: jest.fn(),
    };
    Job.findByPk.mockResolvedValue(row);
    const sameNotes = await request(app).put('/api/jobs/4').send({ notes: 'Tiles on' });
    expect(sameNotes.status).toBe(200);
    expect(Notification.bulkCreate).not.toHaveBeenCalled();

    const dated = await request(app).put('/api/jobs/4').send({ start_date: '2026-09-26', end_date: '2026-09-26' });
    expect(dated.status).toBe(200);
    expect(Notification.bulkCreate).toHaveBeenCalled();
    expect(Notification.bulkCreate.mock.calls[0][0][0].message).toMatch(/changed the schedule on Re-roof/);
  });

  test('does not treat the same calendar day as a schedule change when dates are Date objects', async () => {
    const row = {
      id: 4,
      title: 'Re-roof',
      customer_id: 9,
      notes: null,
      start_date: new Date('2026-09-24T00:00:00.000Z'),
      end_date: new Date('2026-09-24T00:00:00.000Z'),
      start_time: '08:00:00',
      end_time: '16:30:00',
      status: 'SCHEDULED',
      update: jest.fn(),
      reload: jest.fn(),
    };
    Job.findByPk.mockResolvedValue(row);
    const res = await request(app).put('/api/jobs/4').send({
      start_date: '2026-09-24',
      end_date: '2026-09-24',
      start_time: '08:00',
      end_time: '16:30',
    });
    expect(res.status).toBe(200);
    expect(Notification.bulkCreate).not.toHaveBeenCalled();
  });
});

describe('GET /api/jobs/unscheduled', () => {
  beforeEach(() => jest.clearAllMocks());

  test('excludes jobs that already have an invoice', async () => {
    const { Op } = require('sequelize');
    jobLifecycle.unscheduledWhere.mockResolvedValue({
      status: 'PENDING',
      id: { [Op.notIn]: [8, 9] },
    });
    Job.findAll.mockResolvedValue([]);
    const res = await request(app).get('/api/jobs/unscheduled');
    expect(res.status).toBe(200);
    expect(Job.findAll).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'PENDING', id: { [Op.notIn]: [8, 9] } },
    }));
  });
});

describe('GET /api/jobs/availability (requirement 8.2)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns approved holidays and live bookings', async () => {
    const { HolidayRequest, JobDayAssignment } = require('../models');
    HolidayRequest.findAll.mockResolvedValue([{
      id: 7, user_id: 3, start_date: '2026-09-22', end_date: '2026-09-22', User: { name: 'Jamie Fisher' },
    }]);
    JobDayAssignment.findAll.mockResolvedValue([{
      user_id: 4, job_id: 8, work_date: '2026-09-22',
      User: { name: 'Liam Ozturk' },
      Job: { id: 8, title: 'Porch roof rebuild', status: 'SCHEDULED' },
    }]);
    const res = await request(app).get('/api/jobs/availability?from=2026-09-22&to=2026-09-22');
    expect(res.status).toBe(200);
    expect(res.body.holidays[0].user_name).toBe('Jamie Fisher');
    expect(res.body.bookings[0].job_title).toBe('Porch roof rebuild');
  });

  test('rejects a missing from date', async () => {
    const res = await request(app).get('/api/jobs/availability');
    expect(res.status).toBe(400);
  });
});

describe('PUT /api/jobs/:id/assignments (requirement 8.1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const { HolidayRequest } = require('../models');
    HolidayRequest.findAll.mockResolvedValue([]);
  });

  test('assigns crew for a work date without checking required skills', async () => {
    const { JobDayAssignment } = require('../models');
    Job.findByPk.mockResolvedValue({
      id: 4, title: 'Re-roof', customer_id: 9, required_skills: ['slate'],
      start_date: '2026-09-24', end_date: '2026-09-24',
    });
    JobDayAssignment.destroy.mockResolvedValue(1);
    JobDayAssignment.findOrCreate.mockResolvedValue([{}, true]);
    const res = await request(app).put('/api/jobs/4/assignments').send({ work_date: '2026-09-24', user_ids: [99] });
    expect(res.status).toBe(200);
    expect(JobDayAssignment.findOrCreate).toHaveBeenCalledWith({
      where: { job_id: 4, work_date: '2026-09-24', user_id: 99 },
      transaction: undefined,
    });
  });

  test('moves a one-day job when crew is saved on another date', async () => {
    const { JobDayAssignment } = require('../models');
    const row = {
      id: 4, title: 'Re-roof', customer_id: 9,
      start_date: '2026-09-24', end_date: '2026-09-24',
      update: jest.fn().mockResolvedValue(true),
    };
    Job.findByPk.mockResolvedValue(row);
    JobDayAssignment.findAll.mockResolvedValue([]);
    JobDayAssignment.destroy.mockResolvedValue(1);
    JobDayAssignment.findOrCreate.mockResolvedValue([{}, true]);
    const res = await request(app).put('/api/jobs/4/assignments').send({ work_date: '2026-09-26', user_ids: [99] });
    expect(res.status).toBe(200);
    expect(row.update).toHaveBeenCalledWith(
      { start_date: '2026-09-26', end_date: '2026-09-26' },
      expect.anything(),
    );
    expect(JobDayAssignment.findOrCreate).toHaveBeenCalledWith({
      where: { job_id: 4, work_date: '2026-09-26', user_id: 99 },
      transaction: undefined,
    });
  });

  test('asks for confirmation when crew is on approved holiday', async () => {
    const { JobDayAssignment, HolidayRequest, User } = require('../models');
    Job.findByPk.mockResolvedValue({
      id: 4, title: 'Re-roof', customer_id: 9,
      start_date: '2026-09-24', end_date: '2026-09-24',
    });
    HolidayRequest.findAll.mockResolvedValue([{ user_id: 99 }]);
    User.findAll.mockResolvedValue([{ id: 99, name: 'Jamie Fisher' }]);

    const res = await request(app).put('/api/jobs/4/assignments').send({ work_date: '2026-09-24', user_ids: [99] });
    expect(res.status).toBe(409);
    expect(res.body.needs_confirm).toBe(true);
    expect(res.body.conflicts[0].message).toMatch(/approved holiday/);
    expect(JobDayAssignment.findOrCreate).not.toHaveBeenCalled();
  });

  test('saves holiday crew after confirmation', async () => {
    const { JobDayAssignment, HolidayRequest, User } = require('../models');
    Job.findByPk.mockResolvedValue({
      id: 4, title: 'Re-roof', customer_id: 9,
      start_date: '2026-09-24', end_date: '2026-09-24',
    });
    HolidayRequest.findAll.mockResolvedValue([{ user_id: 99 }]);
    User.findAll.mockResolvedValue([{ id: 99, name: 'Jamie Fisher' }]);
    JobDayAssignment.findAll.mockResolvedValue([]);
    JobDayAssignment.destroy.mockResolvedValue(0);
    JobDayAssignment.findOrCreate.mockResolvedValue([{}, true]);

    const res = await request(app).put('/api/jobs/4/assignments').send({
      work_date: '2026-09-24', user_ids: [99], confirm_conflicts: true,
    });
    expect(res.status).toBe(200);
    expect(JobDayAssignment.findOrCreate).toHaveBeenCalled();
  });

  test('assigns crew on every work_date for a multi-day job', async () => {
    const { JobDayAssignment } = require('../models');
    Job.findByPk.mockResolvedValue({
      id: 4, title: 'Re-roof', customer_id: 9,
      start_date: '2026-10-07', end_date: '2026-10-09',
    });
    JobDayAssignment.findAll.mockResolvedValue([]);
    JobDayAssignment.destroy.mockResolvedValue(0);
    JobDayAssignment.findOrCreate.mockResolvedValue([{}, true]);
    const res = await request(app).put('/api/jobs/4/assignments').send({
      work_date: '2026-10-07',
      work_dates: ['2026-10-07', '2026-10-08', '2026-10-09'],
      user_ids: [99],
    });
    expect(res.status).toBe(200);
    expect(JobDayAssignment.findOrCreate).toHaveBeenCalledTimes(3);
    expect(res.body.work_dates).toEqual(['2026-10-07', '2026-10-08', '2026-10-09']);
  });

  test('rejects crew before the job has dates', async () => {
    Job.findByPk.mockResolvedValue({ id: 4, title: 'Re-roof', customer_id: 9, start_date: null });
    const res = await request(app).put('/api/jobs/4/assignments').send({ work_date: '2026-09-24', user_ids: [99] });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Place this job on the schedule before assigning crew');
  });

  test('saves crew without a required skill or driver and notifies staff (requirement 8.3)', async () => {
    const { JobDayAssignment, Notification, User, HolidayRequest } = require('../models');
    Job.findByPk.mockResolvedValue({
      id: 4, title: 'Re-roof', customer_id: 9,
      start_date: '2026-09-24', end_date: '2026-09-24',
      required_skills: [{ skill_id: 1, level: 'advanced' }], needs_driver: true,
    });
    JobDayAssignment.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    JobDayAssignment.destroy.mockResolvedValue(0);
    JobDayAssignment.findOrCreate.mockResolvedValue([{}, true]);
    User.findAll.mockResolvedValue([{
      id: 4, name: 'Liam Ozturk', skills: [{ skill_id: 15, level: 'competent' }], is_driver: false, role: 'STAFF',
      notification_prefs: { in_app: { crew_added: true, crew_removed: true }, email: {} },
    }]);
    HolidayRequest.findAll.mockResolvedValue([]);
    Notification.bulkCreate.mockResolvedValue([]);

    const res = await request(app).put('/api/jobs/4/assignments').send({ work_date: '2026-09-24', user_ids: [4] });
    expect(res.status).toBe(200);
    expect(res.body.warnings.map((w) => w.type)).toEqual(['skill', 'driver']);
    expect(Notification.bulkCreate.mock.calls[0][0][0]).toMatchObject({
      user_id: 4, kind: 'crew_added', job_id: 4, work_date: '2026-09-24',
    });
  });
});

describe('PUT /api/jobs/:id needs_driver (requirement 8.3)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('stores the job-level driver toggle', async () => {
    const row = { id: 4, title: 'Re-roof', customer_id: 9, update: jest.fn() };
    Job.findByPk.mockResolvedValue(row);
    const res = await request(app).put('/api/jobs/4').send({ needs_driver: true });
    expect(res.status).toBe(200);
    expect(row.update).toHaveBeenCalledWith({ needs_driver: true });
  });
});

describe('PUT /api/jobs/:id priority', () => {
  beforeEach(() => jest.clearAllMocks());

  test('stores a valid priority', async () => {
    const row = { id: 4, title: 'Re-roof', customer_id: 9, priority: 'normal', update: jest.fn() };
    Job.findByPk.mockResolvedValue(row);
    const res = await request(app).put('/api/jobs/4').send({ priority: 'high' });
    expect(res.status).toBe(200);
    expect(row.update).toHaveBeenCalledWith({ priority: 'high' });
  });

  test('rejects an unknown priority', async () => {
    Job.findByPk.mockResolvedValue({ id: 4, title: 'Re-roof', customer_id: 9, update: jest.fn() });
    const res = await request(app).put('/api/jobs/4').send({ priority: 'critical' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/low, normal, high, or urgent/i);
  });
});

describe('PUT /api/jobs/:id dates (requirement 8.1)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('rejects an end date before the start date', async () => {
    Job.findByPk.mockResolvedValue({
      id: 4, title: 'Re-roof', customer_id: 9, start_date: null, end_date: null, status: 'PENDING', update: jest.fn(),
    });
    const res = await request(app).put('/api/jobs/4').send({ start_date: '2026-09-26', end_date: '2026-09-25' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('End date cannot be before the start date');
  });

  test('stores a blank end date as null', async () => {
    const row = {
      id: 4, title: 'Re-roof', customer_id: 9, start_date: '2026-09-26', end_date: '2026-09-28',
      status: 'SCHEDULED', update: jest.fn(), reload: jest.fn(),
    };
    Job.findByPk.mockResolvedValue(row);
    const res = await request(app).put('/api/jobs/4').send({ end_date: '' });
    expect(res.status).toBe(200);
    expect(row.update).toHaveBeenCalledWith({ end_date: null });
  });

  test('placing a start date on a pending job moves Unscheduled to Scheduled', async () => {
    const row = {
      id: 4,
      title: 'Re-roof',
      customer_id: 9,
      lead_id: 2,
      start_date: null,
      end_date: null,
      status: 'PENDING',
      update: jest.fn(async function patch(fields) { Object.assign(this, fields); }),
      reload: jest.fn(),
    };
    Job.findByPk.mockResolvedValue(row);
    const { Customer } = require('../models');
    Customer.findByPk.mockResolvedValue({ stage: 'UNSCHEDULED' });
    const { resolveLeadForCustomer, setStage } = require('../services/pipeline');
    resolveLeadForCustomer.mockResolvedValue({ id: 2, stage: 'UNSCHEDULED' });

    const res = await request(app).put('/api/jobs/4').send({ start_date: '2026-09-26' });
    expect(res.status).toBe(200);
    expect(row.status).toBe('SCHEDULED');
    expect(setStage).toHaveBeenCalledWith(9, 'SCHEDULED', 1, 'Job dated and scheduled', { leadId: 2 });
  });
});

describe('job materials and checklists (requirement 7.3)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('lists seeded checklist templates', async () => {
    const res = await request(app).get('/api/jobs/checklist-templates');
    expect(res.status).toBe(200);
    expect(res.body.templates.map((t) => t.id)).toEqual(['generic', 're_roof', 'felt', 'guttering']);
  });

  test('adds a materials line starting as needed', async () => {
    const { JobMaterialLine } = require('../models');
    Job.findByPk.mockResolvedValue({ id: 4, title: 'Re-roof', customer_id: 9 });
    JobMaterialLine.max.mockResolvedValue(-1);
    JobMaterialLine.create.mockResolvedValue({
      id: 11, job_id: 4, description: 'Slate', qty: 20, unit: 'm²', status: 'needed', sort_order: 0,
    });
    const res = await request(app).post('/api/jobs/4/materials').send({ description: 'Slate', qty: 20, unit: 'm²' });
    expect(res.status).toBe(200);
    expect(res.body.line.status).toBe('needed');
  });

  test('applies a template onto the job', async () => {
    const { JobChecklistItem } = require('../models');
    Job.findByPk.mockResolvedValue({ id: 4, title: 'Re-roof', customer_id: 9, update: jest.fn() });
    JobChecklistItem.destroy.mockResolvedValue(0);
    JobChecklistItem.bulkCreate.mockResolvedValue([]);
    JobChecklistItem.findAll.mockResolvedValue([]);
    const res = await request(app).post('/api/jobs/4/checklist/apply').send({ template_id: 're_roof' });
    expect(res.status).toBe(200);
    expect(res.body.checklist_template).toBe('re_roof');
  });
});

describe('job variations (requirement 7.5)', () => {
  beforeEach(() => jest.clearAllMocks());

  test('adds an office-only priced line', async () => {
    const { JobVariation } = require('../models');
    Job.findByPk.mockResolvedValue({ id: 4, title: 'Re-roof', customer_id: 9 });
    JobVariation.max.mockResolvedValue(-1);
    JobVariation.create.mockResolvedValue({
      id: 2, job_id: 4, description: 'Lead soakers', amount: 180, sort_order: 0,
    });
    const res = await request(app).post('/api/jobs/4/variations').send({ description: 'Lead soakers', amount: 180 });
    expect(res.status).toBe(200);
    expect(res.body.line.amount).toBe(180);
    const { logActivity } = require('../services/pipeline');
    expect(logActivity).toHaveBeenCalledWith(9, 1, 'job_variation', expect.any(String), 'job', 4);
  });
});

describe('GET /api/jobs list filters', () => {
  beforeEach(() => jest.clearAllMocks());

  test('does not treat status=ALL as a job status', async () => {
    Job.findAll.mockResolvedValue([]);
    const res = await request(app).get('/api/jobs?status=ALL');
    expect(res.status).toBe(200);
    expect(Job.findAll).toHaveBeenCalledWith(expect.objectContaining({
      where: {},
      limit: 200,
    }));
  });

  test('filters by status, priority, search and created range', async () => {
    Job.findAll.mockResolvedValue([{
      toJSON: () => ({
        id: 4,
        title: 'Re-roof',
        status: 'SCHEDULED',
        priority: 'high',
        customer_id: 9,
        lead_id: 40,
        Customer: { id: 9, name: 'testdeveloper' },
        Lead: { id: 40, ref: 'L-0001' },
        Quote: { id: 1, ref: 'Q-2026-0001' },
        selectedPhone: null,
        required_skills: [],
      }),
    }]);
    const res = await request(app).get('/api/jobs?status=SCHEDULED&priority=high&q=roof&created_from=2026-11-01&created_to=2026-11-30');
    expect(res.status).toBe(200);
    expect(res.body.jobs[0].customer_name).toBe('testdeveloper');
    expect(res.body.jobs[0].lead_ref).toBe('L-0001');
    expect(res.body.jobs[0].quote_ref).toBe('Q-2026-0001');
    expect(res.body.jobs[0].job_chat_unread).toBe(0);
    const arg = Job.findAll.mock.calls[0][0];
    expect(arg.where.status).toBe('SCHEDULED');
    expect(arg.where.priority).toBe('high');
    expect(arg.where.created_at).toBeTruthy();
    expect(arg.limit).toBe(200);
  });

  test('keeps calendar overlap queries unlimited and ordered by start date', async () => {
    Job.findAll.mockResolvedValue([]);
    const res = await request(app).get('/api/jobs?from=2026-11-03&to=2026-11-09');
    expect(res.status).toBe(200);
    const arg = Job.findAll.mock.calls[0][0];
    expect(arg.limit).toBeUndefined();
    expect(arg.order[1]).toEqual(['start_date', 'ASC']);
  });
});

describe('POST /api/jobs/ai/transcribe', () => {
  const ai = require('../integrations/ai');

  beforeEach(() => jest.clearAllMocks());

  test('returns Whisper text when the key is configured', async () => {
    ai.transcribe.mockResolvedValue({
      available: true,
      text: 'A simple sentence has one independent clause with a subject and a verb that express one complete thought.',
    });
    const res = await request(app)
      .post('/api/jobs/ai/transcribe')
      .attach('file', Buffer.from('webm-audio'), { filename: 'note.webm', contentType: 'audio/webm' });
    expect(res.status).toBe(200);
    expect(res.body.available).toBe(true);
    expect(res.body.text).toMatch(/independent clause/i);
    expect(ai.transcribe).toHaveBeenCalled();
  });

  test('rejects an empty recording', async () => {
    const res = await request(app).post('/api/jobs/ai/transcribe');
    expect(res.status).toBe(400);
    expect(ai.transcribe).not.toHaveBeenCalled();
  });
});
