/** Invoice payments and balances (requirement 11.4). */

export function canRecordPayment(status) {
  return status === 'draft' || status === 'sent' || status === 'part_paid' || status === 'overdue';
}

export function chargeAmount(inv) {
  const due = Number(inv?.due_now);
  if (Number.isFinite(due) && due > 0) {
    return Math.round((due + Number.EPSILON) * 100) / 100;
  }
  const total = Number(inv?.total);
  if (Number.isFinite(total) && total > 0) {
    return Math.round((total + Number.EPSILON) * 100) / 100;
  }
  const jobValue = Number(inv?.job_value);
  if (Number.isFinite(jobValue) && jobValue > 0) {
    return Math.round((jobValue + Number.EPSILON) * 100) / 100;
  }
  return 0;
}

export function invoiceOutstanding(inv) {
  const n = Math.max(0, chargeAmount(inv) - Number(inv?.amount_paid || 0));
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function todayDateInput() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
