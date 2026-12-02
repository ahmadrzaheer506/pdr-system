import { describe, it, expect, vi } from 'vitest';
import { gateFromError, runStageGateAction } from './stageGate';

describe('gateFromError', () => {
  it('reads a 409 gate payload', () => {
    const err = new Error('Quote needed');
    err.status = 409;
    err.data = { gate: { code: 'new_quote' } };
    expect(gateFromError(err).code).toBe('new_quote');
    expect(gateFromError(new Error('nope'))).toBeNull();
  });
});

describe('runStageGateAction', () => {
  it('opens the matching screen or posts the matching action', async () => {
    const api = { post: vi.fn().mockResolvedValue({ ok: true }) };
    expect(await runStageGateAction(api, { code: 'book_visit' })).toEqual({ open: 'visit' });
    expect(await runStageGateAction(api, { code: 'new_quote' })).toEqual({ open: 'quote' });
    expect(await runStageGateAction(api, { code: 'schedule_job', jobId: 9 })).toEqual({ open: 'job', jobId: 9 });
    expect(await runStageGateAction(api, { code: 'unschedule_job', jobId: 9 })).toEqual({ open: 'job', jobId: 9 });
    await runStageGateAction(api, { code: 'complete_visit', appointmentId: 11 });
    expect(api.post).toHaveBeenCalledWith('/appointments/11/complete');
    await runStageGateAction(api, { code: 'create_job', quoteId: 2 });
    expect(api.post).toHaveBeenCalledWith('/quotes/2/decision', { decision: 'accepted', create_job: true });
    await runStageGateAction(api, { code: 'create_invoice', jobId: 3 });
    expect(api.post).toHaveBeenCalledWith('/invoices', { job_id: 3 });
    await runStageGateAction(api, { code: 'pay_invoice', invoiceId: 4 });
    expect(api.post).toHaveBeenCalledWith('/invoices/4/payment', { note: 'Paid from lead stage' });
  });

  it('confirms in-progress / completed through the stage PUT', async () => {
    const confirmStage = vi.fn().mockResolvedValue(true);
    const result = await runStageGateAction({}, { code: 'confirm_job_status' }, { confirmStage });
    expect(confirmStage).toHaveBeenCalled();
    expect(result.toast).toBeNull();
  });

  it('keeps the confirm modal open if the stage PUT does not succeed', async () => {
    const confirmStage = vi.fn().mockResolvedValue(false);
    const result = await runStageGateAction({}, { code: 'confirm_job_status' }, { confirmStage });
    expect(result.keepOpen).toBe(true);
  });

  it('retries the stage after creating an invoice', async () => {
    const api = { post: vi.fn().mockResolvedValue({ ok: true }) };
    const result = await runStageGateAction(api, { code: 'create_invoice', jobId: 3 });
    expect(result.retryStage).toBe(true);
  });
});
