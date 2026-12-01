/**
 * Apply Meta WhatsApp status webhooks (sent / delivered / failed)
 * onto the outbound message, and undo a false "Quoted" move when
 * Meta later says the quotation never reached the customer.
 */
const { Op } = require('sequelize');
const { Message, Quote, Lead } = require('../models');
const { setStage, logActivity } = require('./pipeline');
const { cancelPendingForQuote } = require('./followups');
const whatsapp = require('../integrations/whatsapp');

function statusErrorText(st) {
  const err = (st && Array.isArray(st.errors) && st.errors[0]) || {};
  if (err.code) return whatsapp.friendlyGraphError(400, err);
  return err.title || err.message || `WhatsApp ${st.status || 'failed'}`;
}

async function findOutboundByWaId(waId) {
  return Message.findOne({
    where: {
      channel: 'whatsapp',
      direction: 'out',
      [Op.or]: [
        { meta: { [Op.contains]: { wa_id: waId } } },
        { meta: { [Op.contains]: { wa_doc_id: waId } } },
      ],
    },
    order: [['id', 'DESC']],
  });
}

async function revertQuotedLead(quote, messageRow, error) {
  if (!quote || !['draft', 'sent'].includes(quote.status)) return;
  if (quote.status === 'sent') {
    await quote.update({ status: 'draft', sent_at: null, sent_via: null });
  }
  try {
    await cancelPendingForQuote(quote.id, 'WhatsApp send failed');
  } catch (err) {
    console.error('[whatsapp]', { event: 'cancel_followups_failed', quoteId: quote.id, error: err.message });
  }
  let stage = null;
  if (quote.lead_id) {
    const lead = await Lead.findByPk(quote.lead_id, { attributes: ['id', 'stage'] });
    stage = lead && lead.stage;
  }
  if (stage === 'QUOTED') {
    await setStage(
      quote.customer_id,
      'QUOTE_PENDING',
      messageRow.user_id || null,
      `WhatsApp failed for quote ${quote.ref}: ${error}`,
      { leadId: quote.lead_id },
    );
  }
  await logActivity(
    quote.customer_id,
    messageRow.user_id || null,
    'quote_send_failed',
    `WhatsApp failed for quote ${quote.ref}: ${error}`,
    'quote',
    quote.id,
  );
}

/**
 * @param {Array<object>} statuses Meta `value.statuses` entries
 */
async function applyWhatsAppMessageStatuses(statuses) {
  for (const st of statuses || []) {
    const waId = st && st.id;
    if (!waId) continue;
    const status = String(st.status || '').toLowerCase();
    whatsapp.logWhatsApp?.('info', 'delivery_status', {
      waId,
      status,
      recipient: st.recipient_id || null,
      errors: st.errors || null,
    });
    const row = await findOutboundByWaId(waId);
    if (!row) {
      whatsapp.logWhatsApp?.('info', 'delivery_status_unmatched', { waId, status });
      continue;
    }
    const meta = { ...(row.meta && typeof row.meta === 'object' ? row.meta : {}) };
    const isDoc = meta.wa_doc_id === waId && meta.wa_id !== waId;
    if (status === 'failed' || status === 'undelivered') {
      const error = statusErrorText(st);
      if (isDoc) {
        meta.pdf_skipped = error;
        meta.wa_doc_status = status;
        await row.update({ meta });
        continue;
      }
      meta.error = error;
      meta.wa_status = status;
      await row.update({ status: 'failed', meta });
      if (meta.quote_id) {
        const quote = await Quote.findByPk(meta.quote_id);
        await revertQuotedLead(quote, row, error);
      }
    } else if (['sent', 'delivered', 'read'].includes(status) && row.status !== 'failed') {
      if (isDoc) meta.wa_doc_status = status;
      else meta.wa_status = status;
      await row.update({ status: row.status === 'simulated' ? 'sent' : row.status, meta });
    }
  }
}

module.exports = { applyWhatsAppMessageStatuses, statusErrorText };
