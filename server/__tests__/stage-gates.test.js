const { evaluateSnapshot, evaluateJobInvoice } = require('../stageGates');

const visit = (over = {}) => ({ id: 1, status: 'booked', ...over });
const quote = (over = {}) => ({ id: 2, status: 'sent', ...over });
const job = (over = {}) => ({ id: 3, status: 'PENDING', ...over });
const invoice = (over = {}) => ({ id: 4, status: 'sent', ref: 'INV-1', ...over });

describe('evaluateSnapshot (manual pipeline stage)', () => {
  test('site visit booked without a visit is blocked', () => {
    const g = evaluateSnapshot({ toStage: 'SITE_VISIT_BOOKED', appointments: [] });
    expect(g.ok).toBe(false);
    expect(g.code).toBe('book_visit');
  });

  test('site visit booked with a live visit is allowed', () => {
    expect(evaluateSnapshot({ toStage: 'SITE_VISIT_BOOKED', appointments: [visit()] }).ok).toBe(true);
  });

  test('cancelled visits do not count as booked', () => {
    const g = evaluateSnapshot({ toStage: 'SITE_VISIT_BOOKED', appointments: [visit({ status: 'cancelled' })] });
    expect(g.code).toBe('book_visit');
  });

  test('quote pending with an open visit asks to complete it', () => {
    const g = evaluateSnapshot({ toStage: 'QUOTE_PENDING', appointments: [visit()] });
    expect(g.code).toBe('complete_visit');
    expect(g.appointmentId).toBe(1);
  });

  test('quote pending with no visit is allowed', () => {
    expect(evaluateSnapshot({ toStage: 'QUOTE_PENDING', appointments: [] }).ok).toBe(true);
  });

  test('quote pending after a completed visit is allowed', () => {
    expect(evaluateSnapshot({ toStage: 'QUOTE_PENDING', appointments: [visit({ status: 'done' })] }).ok).toBe(true);
  });

  test('a booked follow-up visit does not block quote pending', () => {
    expect(evaluateSnapshot({
      toStage: 'QUOTE_PENDING',
      appointments: [visit({ visit_type: 'follow_up' })],
    }).ok).toBe(true);
  });

  test('quoted / follow up / won need a live quote', () => {
    for (const toStage of ['QUOTED', 'FOLLOW_UP', 'WON']) {
      const g = evaluateSnapshot({ toStage, quotes: [] });
      expect(g.code).toBe('new_quote');
    }
    expect(evaluateSnapshot({ toStage: 'QUOTED', quotes: [quote({ status: 'declined' })] }).code).toBe('new_quote');
    expect(evaluateSnapshot({ toStage: 'WON', quotes: [quote()] }).ok).toBe(true);
  });

  test('unscheduled needs a job but not dates or crew', () => {
    expect(evaluateSnapshot({ toStage: 'UNSCHEDULED', quotes: [] }).code).toBe('new_quote');
    expect(evaluateSnapshot({ toStage: 'UNSCHEDULED', quotes: [quote()], jobs: [] }).code).toBe('create_job');
    expect(evaluateSnapshot({
      toStage: 'UNSCHEDULED', quotes: [quote()], jobs: [job()],
    }).ok).toBe(true);
    expect(evaluateSnapshot({
      toStage: 'UNSCHEDULED',
      quotes: [quote()],
      jobs: [job({ status: 'SCHEDULED', start_date: '2026-04-01', crew: 'Jamie' })],
    }).code).toBe('unschedule_job');
  });

  test('scheduled needs quote, then job, then date and crew', () => {
    expect(evaluateSnapshot({ toStage: 'SCHEDULED', quotes: [] }).code).toBe('new_quote');
    expect(evaluateSnapshot({ toStage: 'SCHEDULED', quotes: [quote()], jobs: [] }).code).toBe('create_job');
    expect(evaluateSnapshot({
      toStage: 'SCHEDULED', quotes: [quote()], jobs: [job()],
    }).code).toBe('schedule_job');
    expect(evaluateSnapshot({
      toStage: 'SCHEDULED', quotes: [quote()], jobs: [job({ start_date: '2026-04-01', crew: 'Jamie' })],
    }).ok).toBe(true);
    expect(evaluateSnapshot({
      toStage: 'SCHEDULED', quotes: [quote()], jobs: [job({ status: 'SCHEDULED' })],
    }).ok).toBe(true);
  });

  test('in progress and completed confirm when the job is already scheduled', () => {
    const snap = { quotes: [quote()], jobs: [job({ status: 'SCHEDULED', start_date: '2026-04-01', crew: 'Jamie' })] };
    const g = evaluateSnapshot({ toStage: 'IN_PROGRESS', ...snap });
    expect(g.kind).toBe('confirm');
    expect(g.nextJobStatus).toBe('IN_PROGRESS');
    expect(evaluateSnapshot({ toStage: 'IN_PROGRESS', quotes: [quote()], jobs: [job({ status: 'IN_PROGRESS' })] }).ok).toBe(true);
    expect(evaluateSnapshot({ toStage: 'COMPLETED', quotes: [quote()], jobs: [job({ status: 'COMPLETED' })] }).ok).toBe(true);
  });

  test('invoiced asks to create an invoice when the job has none', () => {
    const g = evaluateSnapshot({
      toStage: 'INVOICED', quotes: [quote()], jobs: [job({ status: 'COMPLETED' })], invoices: [],
    });
    expect(g.code).toBe('create_invoice');
    expect(evaluateSnapshot({
      toStage: 'INVOICED', quotes: [quote()], jobs: [job({ status: 'COMPLETED' })], invoices: [invoice()],
    }).ok).toBe(true);
  });

  test('paid asks to create then pay the invoice', () => {
    const base = { quotes: [quote()], jobs: [job({ status: 'INVOICED' })] };
    expect(evaluateSnapshot({ toStage: 'PAID', ...base, invoices: [] }).code).toBe('create_invoice');
    const pay = evaluateSnapshot({ toStage: 'PAID', ...base, invoices: [invoice()] });
    expect(pay.code).toBe('pay_invoice');
    expect(pay.invoiceId).toBe(4);
    expect(evaluateSnapshot({ toStage: 'PAID', ...base, invoices: [invoice({ status: 'paid' })] }).ok).toBe(true);
  });

  test('enquiry and lost are not gated', () => {
    expect(evaluateSnapshot({ toStage: 'ENQUIRY' }).ok).toBe(true);
    expect(evaluateSnapshot({ toStage: 'LOST' }).ok).toBe(true);
  });
});

describe('evaluateJobInvoice (job stepper)', () => {
  test('invoiced and paid without an invoice ask to create one', () => {
    expect(evaluateJobInvoice('INVOICED', null, 4).code).toBe('create_invoice');
    expect(evaluateJobInvoice('PAID', null, 4).code).toBe('create_invoice');
  });

  test('invoiced is allowed when an invoice exists', () => {
    expect(evaluateJobInvoice('INVOICED', invoice(), 4).ok).toBe(true);
  });

  test('paid with an unpaid invoice asks to record payment', () => {
    const g = evaluateJobInvoice('PAID', invoice(), 4);
    expect(g.code).toBe('pay_invoice');
    expect(g.invoiceId).toBe(4);
    expect(evaluateJobInvoice('PAID', invoice({ status: 'paid' }), 4).ok).toBe(true);
  });

  test('other job statuses are not gated', () => {
    expect(evaluateJobInvoice('COMPLETED', null, 4).ok).toBe(true);
  });
});
