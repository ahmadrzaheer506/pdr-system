'use strict';

/**
 * The same holiday and double-book facts the Python ranker excludes.
 * Node remains the gate that strips them before anything is saved.
 */
const { validateProposal } = require('../services/schedulerEngine');

test('holiday and an existing booking are removed before a proposal can be saved', () => {
  const result = validateProposal({
    assignments: [{ job_id: 20, user_ids: [2, 5], start_time: '08:00', end_time: '16:30' }],
  }, {
    forDate: '2026-12-09',
    catalogue: [],
    staff: [
      { id: 2, name: 'Steven', on_holiday: true, busy_on: [], skills: [], is_driver: true },
      { id: 5, name: 'Nick', on_holiday: false, busy_on: [99], skills: [], is_driver: true },
    ],
    unscheduledJobs: [{ id: 20, title: '16 Exeter Walk', required_skills: [] }],
  });
  expect(result.assignments).toEqual([]);
  expect(result.errors.join(' ')).toMatch(/holiday/);
  expect(result.errors.join(' ')).toMatch(/already scheduled/);
});
