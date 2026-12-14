const { requireOffice, ROLES } = require('../auth');
const request = require('supertest');
const express = require('express');

const app = express();
app.use((req, res, next) => {
  req.user = { id: 13, role: ROLES.STAFF, name: 'Ryan Campbell' };
  next();
});

const officePaths = [
  '/api/quotes',
  '/api/invoices',
  '/api/jobs',
  '/api/customers',
  '/api/leads',
  '/api/dashboard',
  '/api/reports',
  '/api/catalogue',
  '/api/timesheets/costing',
  '/api/settings',
];
for (const path of officePaths) {
  app.get(path, requireOffice, (req, res) => res.json({ leaked: true }));
}

describe('STAFF lock on office financial routes (requirement 1.5)', () => {
  test.each(officePaths)('%s returns 403 and no payload', async (path) => {
    const res = await request(app).get(path);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Not permitted' });
    expect(res.body.leaked).toBeUndefined();
  });
});
