/** Structured 409 from PUT /customers/:id/stage when related work is missing. */
export function gateFromError(err) {
  if (err?.status === 409 && err.data?.gate) return err.data.gate;
  return null;
}

/**
 * Run the button on a stage-gate modal. Opening another screen is returned
 * as `{ open }` so the page can reuse Book visit / Quote / Job modal.
 */
export async function runStageGateAction(api, gate, { confirmStage } = {}) {
  if (!gate?.code) throw new Error('Nothing to do');
  switch (gate.code) {
    case 'book_visit':
      return { open: 'visit' };
    case 'new_quote':
      return { open: 'quote' };
    case 'schedule_job':
    case 'unschedule_job':
      return { open: 'job', jobId: gate.jobId };
    case 'complete_visit':
      if (!gate.appointmentId) throw new Error('Site visit not found');
      await api.post(`/appointments/${gate.appointmentId}/complete`);
      return { toast: 'Visit completed' };
    case 'create_job':
      if (!gate.quoteId) throw new Error('Quote not found');
      await api.post(`/quotes/${gate.quoteId}/decision`, { decision: 'accepted', create_job: true });
      return { toast: 'Job created' };
    case 'create_invoice':
      if (!gate.jobId) throw new Error('Job not found');
      await api.post('/invoices', { job_id: gate.jobId });
      return { toast: 'Invoice created', retryStage: true };
    case 'pay_invoice':
      if (!gate.invoiceId) throw new Error('Invoice not found');
      await api.post(`/invoices/${gate.invoiceId}/payment`, { note: 'Paid from lead stage' });
      return { toast: 'Invoice marked paid' };
    case 'confirm_job_status': {
      if (typeof confirmStage !== 'function') throw new Error('Could not update status');
      const ok = await confirmStage();
      if (ok === false) return { toast: null, keepOpen: true };
      return { toast: null };
    }
    default:
      throw new Error('Unknown stage action');
  }
}
