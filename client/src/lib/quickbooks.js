function invoiceSendVerb(result) {
  const via = result?.results ? Object.keys(result.results) : [];
  const wa = via.includes('whatsapp') || !!result?.whatsapp;
  const em = via.includes('email') || !!result?.email;
  if (wa && em) return 'Invoice sent on WhatsApp and email';
  if (wa) return 'Invoice sent on WhatsApp';
  return 'Invoice emailed';
}

/** Toast copy after sending an invoice (QuickBooks push is best-effort). */
export function invoiceSentMessage(result) {
  const sent = invoiceSendVerb(result);
  if (result?.qbo?.error) {
    return `${sent}. QuickBooks did not create the invoice: ${result.qbo.error}`;
  }
  if (result?.qbo?.simulated) {
    return `${sent}. QuickBooks is not connected, so it stayed in the CRM only.`;
  }
  if (result?.qbo?.qboId) return `${sent} and pushed to QuickBooks.`;
  return `${sent}.`;
}

export function isLiveQboId(id) {
  return !!(id && !String(id).startsWith('SIM-'));
}
