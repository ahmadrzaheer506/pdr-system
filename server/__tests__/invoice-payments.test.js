jest.mock('../models', () => ({
  Invoice: { findOne: jest.fn(), findAll: jest.fn(), count: jest.fn() },
  InvoicePayment: { create: jest.fn(), findAll: jest.fn(), findOne: jest.fn() },
  Job: {},
}));

const invoicePayments = require('../invoicePayments');

describe('invoicePayments helpers (requirement 11.4)', () => {
  test('outstanding is due_now minus amount_paid, never negative', () => {
    expect(invoicePayments.outstanding({ due_now: 548, amount_paid: 48 })).toBe(500);
    expect(invoicePayments.outstanding({ due_now: 548, amount_paid: 548 })).toBe(0);
    expect(invoicePayments.outstanding({ due_now: 548, amount_paid: 600 })).toBe(0);
  });

  test('outstanding totals include drafts as well as sent, part-paid and overdue', () => {
    expect(invoicePayments.OPEN_BALANCE_STATUSES).toEqual(['draft', 'sent', 'part_paid', 'overdue']);
  });

  test('allows payment on draft, sent, part_paid and overdue', () => {
    expect(invoicePayments.canRecordPayment('draft')).toBe(true);
    expect(invoicePayments.canRecordPayment('sent')).toBe(true);
    expect(invoicePayments.canRecordPayment('part_paid')).toBe(true);
    expect(invoicePayments.canRecordPayment('overdue')).toBe(true);
    expect(invoicePayments.canRecordPayment('paid')).toBe(false);
  });

  test('chargeAmount prefers due_now then total then job value', () => {
    expect(invoicePayments.chargeAmount({ due_now: 500, total: 600 })).toBe(500);
    expect(invoicePayments.chargeAmount({ due_now: 0, total: 600 })).toBe(600);
    expect(invoicePayments.chargeAmount({ due_now: 0, total: 0, job_value: 2400 })).toBe(2400);
  });

  test('decorateBalance fills £0 paid invoices from job value', () => {
    const view = invoicePayments.decorateBalance({
      status: 'paid',
      due_now: 0,
      total: 0,
      amount_paid: 0,
      job_value: 1800,
    });
    expect(view.total).toBe(1800);
    expect(view.due_now).toBe(1800);
    expect(view.amount_paid).toBe(1800);
    expect(view.outstanding).toBe(0);
  });

  test('omitted amount pays remaining; overpay is capped at due_now', () => {
    const invoice = { status: 'sent', due_now: 548, amount_paid: 48 };
    expect(invoicePayments.parsePaymentBody({}, invoice, '2026-09-26')).toEqual({
      amount: 500,
      paid_at: '2026-09-26',
      note: null,
    });
    expect(invoicePayments.parsePaymentBody({ amount: 999, note: '  BACS  ' }, invoice, '2026-09-26').amount).toBe(500);
  });

  test('rejects a zero amount and an invalid date', () => {
    const invoice = { status: 'sent', due_now: 548, amount_paid: 0 };
    expect(invoicePayments.parsePaymentBody({ amount: 0 }, invoice, '2026-09-26').status).toBe(400);
    expect(invoicePayments.parsePaymentBody({ amount: 10, paid_at: '26/09/2026' }, invoice, '2026-09-26').error)
      .toMatch(/YYYY-MM-DD/);
  });
});
