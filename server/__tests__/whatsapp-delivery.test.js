jest.mock('../models', () => ({
  Message: { findOne: jest.fn() },
  Quote: { findByPk: jest.fn() },
  Lead: { findByPk: jest.fn() },
}));
jest.mock('../services/pipeline', () => ({
  setStage: jest.fn(),
  logActivity: jest.fn(),
}));
jest.mock('../services/followups', () => ({
  cancelPendingForQuote: jest.fn().mockResolvedValue(1),
}));
jest.mock('../integrations/whatsapp', () => ({
  friendlyGraphError: jest.fn((_http, err) => `Meta ${err.code}`),
  logWhatsApp: jest.fn(),
}));

const { Message, Quote, Lead } = require('../models');
const { setStage, logActivity } = require('../services/pipeline');
const { applyWhatsAppMessageStatuses } = require('../services/whatsappDelivery');

describe('applyWhatsAppMessageStatuses', () => {
  beforeEach(() => jest.clearAllMocks());

  test('marks the outbound quote message failed and moves Quoted back to Quote Pending', async () => {
    const row = {
      id: 62,
      status: 'sent',
      user_id: 1,
      meta: { wa_id: 'wamid.fail', quote_id: 59 },
      update: jest.fn(async function patch(fields) { Object.assign(this, fields); }),
    };
    Message.findOne.mockResolvedValue(row);
    Quote.findByPk.mockResolvedValue({
      id: 59,
      ref: 'Q-2026-0054',
      customer_id: 47,
      lead_id: 12,
      status: 'sent',
      update: jest.fn(),
    });
    Lead.findByPk.mockResolvedValue({ id: 12, stage: 'QUOTED' });

    await applyWhatsAppMessageStatuses([{
      id: 'wamid.fail',
      status: 'failed',
      errors: [{ code: 131026, title: 'Undeliverable' }],
    }]);

    expect(row.update).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed',
      meta: expect.objectContaining({ error: 'Meta 131026' }),
    }));
    expect(setStage).toHaveBeenCalledWith(
      47, 'QUOTE_PENDING', 1,
      expect.stringMatching(/WhatsApp failed for quote Q-2026-0054/),
      { leadId: 12 },
    );
    expect(logActivity).toHaveBeenCalledWith(
      47, 1, 'quote_send_failed',
      expect.stringMatching(/Q-2026-0054/),
      'quote', 59,
    );
  });

  test('does not move a won job when a later document status fails', async () => {
    const row = {
      id: 64,
      status: 'sent',
      user_id: 1,
      meta: { wa_id: 'wamid.ok', wa_doc_id: 'wamid.doc', quote_id: 60 },
      update: jest.fn(),
    };
    Message.findOne.mockResolvedValue(row);

    await applyWhatsAppMessageStatuses([{
      id: 'wamid.doc',
      status: 'failed',
      errors: [{ code: 131053 }],
    }]);

    expect(row.update).toHaveBeenCalledWith({
      meta: expect.objectContaining({ pdf_skipped: 'Meta 131053' }),
    });
    expect(setStage).not.toHaveBeenCalled();
  });
});
