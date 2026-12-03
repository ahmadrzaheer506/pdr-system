import { describe, it, expect } from 'vitest';
import { invoiceSentMessage, isLiveQboId } from './quickbooks.js';

describe('QuickBooks client helpers', () => {
  it('explains simulated vs live send', () => {
    expect(invoiceSentMessage({ qbo: { simulated: true } })).toMatch(/not connected/i);
    expect(invoiceSentMessage({ qbo: { qboId: '88', simulated: false } })).toMatch(/pushed to QuickBooks/i);
    expect(invoiceSentMessage({ qbo: { simulated: false, error: 'Invalid TxnDate' } })).toMatch(/did not create the invoice/i);
    expect(invoiceSentMessage({ qbo: { simulated: false, error: 'Invalid TxnDate' } })).not.toMatch(/not connected/i);
    expect(invoiceSentMessage({ whatsapp: { waId: 'wamid.1' }, qbo: { simulated: true } })).toMatch(/whatsapp/i);
  });

  it('treats SIM ids as not live', () => {
    expect(isLiveQboId('SIM-INV-1')).toBe(false);
    expect(isLiveQboId('88')).toBe(true);
  });
});
