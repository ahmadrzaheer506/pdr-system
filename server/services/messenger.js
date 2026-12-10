// ============================================================
// Central message dispatch + inbound ingestion.
// ============================================================
const { Op } = require('sequelize');
const { Customer, Lead, Message, CustomerPhone, CustomerEmail } = require('../models');
const { logActivity } = require('./pipeline');
const whatsapp = require('../integrations/whatsapp');
const email = require('../integrations/email');
const meta = require('../integrations/meta');
const contacts = require('../customerContacts');
const { nextRef } = require('../db');
const { normalisePhone } = require('../phone');
const whatsappConsent = require('./whatsappConsent');

/**
 * Stop remaining follow-ups for quotes already sent when this inbound arrived.
 * Other quotes (sent later) keep their sequences (requirement 12.1).
 */
async function stopFollowupsFor(customerId, reason = 'customer replied') {
  const { stopFollowupsAfterInbound } = require('./followups');
  return stopFollowupsAfterInbound(customerId, new Date(), reason);
}

function isAddressingError(err) {
  const msg = String(err && err.message ? err.message : '');
  return /Customer not found|no phone number|no email address|Unknown channel|No Facebook conversation/i.test(msg);
}

function rethrowSendError(err, extras = {}) {
  const wrapped = err instanceof Error ? err : new Error(String(err));
  Object.assign(wrapped, extras);
  throw wrapped;
}

/**
 * Templates for business-initiated sends; free text only after a template miss,
 * not after a 24h / token / allow-list failure.
 */
async function sendWhatsAppTextOrTemplate(destPhone, body, template, templateParams, meta_, allowTextFallback = true, headerDocument = null) {
  if (template) {
    try {
      const result = await whatsapp.sendTemplate(destPhone, template, templateParams, { headerDocument });
      meta_.template = template;
      return result;
    } catch (err) {
      if (whatsapp.isFatalGraphError(err) || !allowTextFallback) throw err;
      whatsapp.logWhatsApp?.('info', 'template_fallback_text', { to: destPhone, template, error: err.message });
      return whatsapp.sendText(destPhone, body);
    }
  }
  return whatsapp.sendText(destPhone, body);
}

/**
 * Send an outbound message to a customer on a channel.
 * kind: 'text' | 'document'. Returns the created message row id + simulated flag.
 *
 * WhatsApp templates are business-initiated, so they are refused for a number
 * that opted out. `requireWhatsAppOptIn` is for automatic sends (follow-ups):
 * it also refuses numbers with no WhatsApp opt-in. Both refusals throw before
 * anything is sent or recorded; see services/whatsappConsent.js.
 */
async function sendToCustomer(customerId, channel, body, { userId = null, docUrl = null, docName = null, template = null, templateParams = [], templateHeaderDocument = null, subject = null, attachments = [], phone: phoneOverride = null, email: emailOverride = null, leadId = null, allowTextFallback = true, quoteId = null, quoteRef = null, invoiceId = null, invoiceRef = null, requireWhatsAppOptIn = false } = {}) {
  const customer = await contacts.loadCustomerWithContacts(customerId);
  if (!customer) throw new Error('Customer not found');
  let destPhone = phoneOverride;
  let destEmail = emailOverride;
  if (leadId && (!destPhone || !destEmail)) {
    const lead = await Lead.findByPk(leadId);
    if (lead && Number(lead.customer_id) === Number(customerId)) {
      const chosen = contacts.applyLeadContacts(customer, lead);
      destPhone = destPhone || chosen.phone;
      destEmail = destEmail || chosen.email;
    }
  }
  destPhone = destPhone || customer.phone;
  destEmail = destEmail || customer.email;

  if (channel === 'whatsapp' && destPhone && (template || requireWhatsAppOptIn)) {
    try {
      await whatsappConsent.assertCanSendTemplate({
        customerId,
        phone: destPhone,
        requireOptIn: requireWhatsAppOptIn,
      });
    } catch (err) {
      if (whatsappConsent.isConsentBlock(err)) {
        whatsapp.logWhatsApp?.('info', 'send_blocked_by_consent', {
          customerId,
          quoteId: quoteId || null,
          invoiceId: invoiceId || null,
          template: template || null,
          code: err.code || null,
        });
        throw err;
      }
      /** The permission check itself failed: send as before rather than block the office. */
      whatsapp.logWhatsApp?.('error', 'consent_check_failed', { customerId, error: String(err.message) });
    }
  }

  let result = { simulated: true };
  let meta_ = {};
  if (quoteId) meta_.quote_id = quoteId;
  if (quoteRef) meta_.quote_ref = quoteRef;
  if (invoiceId) meta_.invoice_id = invoiceId;
  if (invoiceRef) meta_.invoice_ref = invoiceRef;

  try {
    if (channel === 'whatsapp') {
      if (!destPhone) throw new Error('Customer has no phone number on record');
      whatsapp.logWhatsApp?.('info', 'send_start', {
        customerId,
        quoteId: quoteId || null,
        quoteRef: quoteRef || null,
        invoiceId: invoiceId || null,
        invoiceRef: invoiceRef || null,
        to: destPhone,
        template: template || null,
      });
      const attachPdf = docUrl && whatsapp.canMetaFetchMedia(docUrl);
      if (docUrl && !attachPdf) {
        meta_.pdf_skipped = whatsapp.LOCALHOST_PDF_WARNING;
      }
      /**
       * Website / first-contact quotes: send the approved template first so Meta
       * will deliver. A PDF document is extra and is blocked outside 24h — do not
       * let a document error stop the template.
       */
      if (template) {
        result = await sendWhatsAppTextOrTemplate(
          destPhone, body, template, templateParams, meta_, allowTextFallback, templateHeaderDocument,
        );
        if (attachPdf && !templateHeaderDocument) {
          try {
            const docResult = await whatsapp.sendDocument(destPhone, docUrl, docName || 'document.pdf', body);
            if (docResult && docResult.wa_id) meta_.wa_doc_id = docResult.wa_id;
          } catch (err) {
            meta_.pdf_skipped = err.message;
          }
        }
      } else if (attachPdf) {
        try {
          result = await whatsapp.sendDocument(destPhone, docUrl, docName || 'document.pdf', body);
        } catch (err) {
          if (err.graphCode !== 131053) throw err;
          meta_.pdf_skipped = err.message;
          result = await sendWhatsAppTextOrTemplate(destPhone, body, template, templateParams, meta_, allowTextFallback);
        }
      } else {
        result = await sendWhatsAppTextOrTemplate(destPhone, body, template, templateParams, meta_, allowTextFallback);
      }
    } else if (channel === 'email') {
      if (!destEmail) throw new Error('Customer has no email address on record');
      result = await email.send(destEmail, subject || 'Message from Paul Douglas Roofing', body, attachments);
      meta_.subject = subject;
    } else if (channel === 'facebook') {
      const psid = (() => { try { return JSON.parse(customer.notes || '{}').fb_psid || null; } catch { return null; } })();
      const lastFb = await Message.findOne({
        where: { customer_id: customerId, channel: 'facebook', direction: 'in' },
        order: [['id', 'DESC']],
      });
      const lastMeta = lastFb ? (lastFb.meta || {}) : {};
      const senderPsid = lastMeta.psid || psid;
      if (!senderPsid) throw new Error('No Facebook conversation reference for this customer yet');
      result = await meta.sendPageMessage(senderPsid, body);
      meta_.psid = senderPsid;
    } else if (channel === 'note' || channel === 'phone' || channel === 'sms') {
      result = { simulated: false };
    } else {
      throw new Error(`Unknown channel: ${channel}`);
    }
  } catch (err) {
    whatsapp.logWhatsApp?.('error', 'send_failed', {
      customerId,
      channel,
      quoteId: quoteId || null,
      quoteRef: quoteRef || null,
      invoiceId: invoiceId || null,
      invoiceRef: invoiceRef || null,
      error: err.message,
      graphCode: err.graphCode || null,
    });
    if (isAddressingError(err)) throw err;
    meta_.error = err.message;
    const created = await Message.create({
      customer_id: customerId,
      direction: 'out',
      channel,
      body,
      meta: meta_,
      status: 'failed',
      user_id: userId,
    });
    await Customer.update({ updated_at: new Date() }, { where: { id: customerId } });
    rethrowSendError(err, { messageId: created.id, status: 'failed' });
  }

  if (docUrl) meta_.document = docName;
  if (result && result.wa_id) meta_.wa_id = result.wa_id;
  const status = channel === 'note' || channel === 'phone' ? 'logged' : result.simulated ? 'simulated' : 'sent';
  const created = await Message.create({
    customer_id: customerId,
    direction: 'out',
    channel,
    body,
    meta: meta_,
    status,
    user_id: userId,
  });
  await Customer.update({ updated_at: new Date() }, { where: { id: customerId } });
  whatsapp.logWhatsApp?.('info', 'send_saved', {
    customerId,
    channel,
    quoteId: quoteId || null,
    invoiceId: invoiceId || null,
    status,
    simulated: !!result.simulated,
    waId: result.wa_id || null,
    messageId: created.id,
  });
  return {
    messageId: created.id,
    simulated: !!result.simulated,
    status,
    channel,
    waId: result.wa_id || null,
    warning: meta_.pdf_skipped || null,
  };
}

/** Digits-only UK form - alias of phone.normalisePhone (requirement 2.5). */
const normPhone = normalisePhone;

/** Dedup: existing customer by normalised phone, then email (requirement 3.4). */
async function matchCustomer({ phone, email: em }) {
  const np = normalisePhone(phone);
  if (np) {
    const row = await CustomerPhone.findOne({
      attributes: ['customer_id'],
      where: { normalised: np },
    });
    if (row) return row.customer_id;
  }
  if (em) {
    const row = await CustomerEmail.findOne({
      attributes: ['customer_id'],
      where: { value: { [Op.iLike]: em.trim() } },
    });
    if (row) return row.customer_id;
  }
  return null;
}

/**
 * Ingest an inbound enquiry/message from any channel.
 * Webhooks attach to a matched customer; office Log enquiry 409s first (3.4).
 * Creates/updates Customer, creates a Lead (if newish enquiry), records the
 * Message, stops follow-ups. Returns { customerId, leadId, messageId, matched }.
 * `ownerId` is applied only when a new customer is created (office Log enquiry).
 * `customerId` attaches the enquiry to an existing customer without creating or merging contacts.
 * `forceNewLead` always opens a new inbox row (office Log enquiry). Webhooks omit it
 * so further messages on an open NEW enquiry stay on the same lead.
 */
async function ingestInbound({ source, channel = null, name = null, phone = null, email: em = null, address = null, body = '', subject = null, meta: meta_ = {}, createLead = true, recordMessage = true, forceNewLead = false, ownerId = null, customerId: knownId = null, phone_type = null, email_type = null, postcode = null, customer_type = null, company_name = null, vat_number = null }) {
  channel = channel || (source === 'facebook_lead' ? 'facebook' : source);
  let matched = true;
  let customerId = knownId == null || knownId === '' ? null : Number(knownId);

  if (customerId) {
    if (!Number.isInteger(customerId) || customerId <= 0) throw new Error('Customer not found');
    const existingRow = await Customer.findByPk(customerId, { attributes: ['id'] });
    if (!existingRow) throw new Error('Customer not found');
  } else {
    customerId = await matchCustomer({ phone, email: em });
    if (!customerId) {
      matched = false;
      const created = await Customer.create({
        name: name || phone || em || 'Unknown enquirer',
        stage: 'ENQUIRY',
        source,
        owner_id: ownerId || null,
        customer_type: customer_type || 'domestic',
        company_name: company_name || null,
        vat_number: vat_number || null,
      });
      customerId = created.id;
      const lists = contacts.parseContactInput({ phone, email: em, address, phone_type, email_type, postcode });
      if (!lists.error) await contacts.saveContactLists(customerId, lists);
      await logActivity(customerId, null, 'customer_created', `New customer created from ${source} enquiry`);
    } else {
      const attached = await contacts.ensureInboundContacts(customerId, {
        phone,
        email: em,
        address,
        postcode,
        phone_type,
        email_type,
      });
      meta_ = { ...meta_, ...attached };
    }
  }

  let leadId = null;
  let createdNewLead = false;
  if (createLead) {
    const openLead = forceNewLead
      ? null
      : await Lead.findOne({ where: { customer_id: customerId, status: 'NEW' } });
    if (!openLead) {
      const contactBody = meta_ && typeof meta_ === 'object' && !Array.isArray(meta_) ? meta_ : {};
      const picked = await contacts.resolveLeadContactsForCreate(customerId, contactBody);
      const contactIds = picked.error
        ? { site_id: null, phone_id: null, email_id: null }
        : { site_id: picked.site_id, phone_id: picked.phone_id, email_id: picked.email_id };
      const created = await Lead.create({
        customer_id: customerId,
        ref: await nextRef('lead'),
        source,
        subject,
        message: (body || '').slice(0, 2000),
        status: 'NEW',
        next_action: 'Review & respond',
        meta: { ...contactBody, ...contactIds },
        stage: 'ENQUIRY',
        ...contactIds,
      });
      leadId = created.id;
      createdNewLead = true;
    } else {
      leadId = openLead.id;
    }
  }

  let messageId = null;
  if (recordMessage && body) {
    const created = await Message.create({
      customer_id: customerId,
      direction: 'in',
      channel,
      body,
      meta: meta_,
      status: 'received',
    });
    messageId = created.id;
  }

  await stopFollowupsFor(customerId);
  await logActivity(customerId, null, 'inbound', `Inbound ${channel} ${subject ? `- ${subject}` : 'message'}`);
  if (createdNewLead) {
    const { safeNotify, notifyOffice } = require('../notifications');
    const who = name || phone || em || 'Unknown enquirer';
    const snippet = (body || subject || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    await safeNotify(() => notifyOffice({
      kind: 'new_enquiry',
      message: snippet ? `${who} (${source}): ${snippet}` : `${who} - new ${source} enquiry`,
      entity_type: 'lead',
      entity_id: leadId,
    }, { excludeId: ownerId || undefined }));
  }
  await Customer.update({ updated_at: new Date() }, { where: { id: customerId } });

  return { customerId, leadId, messageId, matched };
}

module.exports = { sendToCustomer, ingestInbound, stopFollowupsFor, matchCustomer, normPhone };
