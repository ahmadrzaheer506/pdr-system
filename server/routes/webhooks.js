const express = require('express');
const { logIntegrationEvent, Lead } = require('../models');
const { ingestInbound } = require('../services/messenger');
const { ingestWhatsAppMessage, ingestChannelMessage, attachInboundMedia, applyWhatsAppEdit, applyWhatsAppReaction } = require('../services/whatsappInbox');
const { applyWhatsAppMessageStatuses } = require('../services/whatsappDelivery');
const {
  inboundWhatsAppBody,
  isWhatsAppEditEvent,
  parseWhatsAppEdit,
  isWhatsAppReactionEvent,
  parseWhatsAppReaction,
  isWhatsAppSkipEvent,
} = require('../whatsappInbound');
const email = require('../integrations/email');
const meta = require('../integrations/meta');
const whatsapp = require('../integrations/whatsapp');
const websiteEnquiry = require('../services/websiteEnquiry');
const whatsappConsent = require('../services/whatsappConsent');
const { handleAccountChange } = require('../services/whatsappAccountEvents');
const { logActivity } = require('../services/pipeline');

const router = express.Router();

const metaJson = express.json({
  verify: (req, res, buf) => { req.rawBody = buf; },
});

async function logEvent(provider, event, payload, status = 'ok') {
  await logIntegrationEvent(provider, 'in', event, payload, status);
}

function verifyHandshake(req, res) {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === (process.env.META_VERIFY_TOKEN || 'pdr-verify-2026')) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
}

function requireMetaSignature(req, res, next) {
  if (!meta.verifySignature(req.rawBody || Buffer.alloc(0), req.get('x-hub-signature-256'))) {
    console.error('[whatsapp]', {
      event: 'webhook_signature_rejected',
      hasAppSecret: !!process.env.META_APP_SECRET,
    });
    return res.sendStatus(403);
  }
  next();
}

/**
 * Lead Ad ingest fields. Graph field_data wins when present; otherwise the
 * webhook value is used so a leadgen POST still creates a customer + NEW lead
 * when the page token is not configured (requirement 3.2).
 * @param {object} value
 * @param {object|null} graphFields
 */
function leadAdIntake(value = {}, graphFields = null) {
  const fields = graphFields && typeof graphFields === 'object' ? graphFields : {};
  return {
    source: 'facebook_lead',
    channel: 'facebook',
    name: fields.full_name || fields.name || value.full_name || value.name || 'Facebook lead',
    phone: fields.phone_number || value.phone_number || null,
    email: fields.email || value.email || null,
    body: `Facebook Lead Ad submission (form ${value.form_id || fields.form_id || ''})`,
    meta: { ...value, ...fields },
  };
}

/**
 * The words a customer typed or tapped, for STOP / START detection. A typed
 * message and a tapped quick-reply button ("Stop") both count; captions on
 * photos, lists and everything else do not.
 * @param {object} msg WhatsApp webhook message
 * @returns {string|null}
 */
function consentKeywordText(msg) {
  const type = msg.type || 'text';
  let words = null;
  if (type === 'text') words = msg.text && msg.text.body;
  else if (type === 'button') words = msg.button && msg.button.text;
  else if (type === 'interactive') words = msg.interactive && msg.interactive.button_reply && msg.interactive.button_reply.title;
  return typeof words === 'string' && words.trim() ? words : null;
}

/**
 * A customer who replies STOP must not be messaged again; START lifts it.
 * Runs after the message is stored so the office still sees it in Messages.
 * Never throws: a consent problem must not lose the inbound message.
 * @param {object} msg WhatsApp webhook message
 * @param {string|null} formattedPhone sender in +44... form
 * @param {{ customerId?: number|null }|null} result ingest result
 */
async function applyConsentKeyword(msg, formattedPhone, result) {
  if (!msg || !formattedPhone) return;
  const words = consentKeywordText(msg);
  if (!words) return;
  try {
    const outcome = await whatsappConsent.applyInboundKeyword({
      phone: formattedPhone,
      body: words,
    });
    if (!outcome.intent || !outcome.changed) return;
    const optedOut = outcome.intent === 'opt_out';
    console.info('[whatsapp]', { event: optedOut ? 'consent_opted_out' : 'consent_opted_in', phone: msg.from });
    await logEvent('whatsapp', optedOut ? 'consent.opted_out' : 'consent.opted_in', {
      phone: msg.from,
      wa_id: msg.id || null,
    });
    if (result && result.customerId) {
      await logActivity(
        result.customerId,
        null,
        optedOut ? 'whatsapp_opted_out' : 'whatsapp_opted_in',
        optedOut
          ? 'Customer replied STOP on WhatsApp - quotes, invoices and follow-ups will no longer be sent by WhatsApp'
          : 'Customer replied START on WhatsApp - WhatsApp messages are allowed again',
      );
    }
  } catch (err) {
    console.error('[whatsapp]', { event: 'consent_keyword_failed', error: String(err.message) });
  }
}

/**
 * Account, template and phone-number events share the WhatsApp webhook URL
 * but carry no `messages` / `statuses`. Anything with a message payload keeps
 * going through the message path exactly as before.
 */
function isAccountChange(change, value) {
  if (!change || !change.field || change.field === 'messages') return false;
  return !Array.isArray(value.messages) && !Array.isArray(value.statuses);
}

/**
 * A website enquirer who ticked consent and chose WhatsApp as their preferred
 * contact has agreed to WhatsApp messages. It never overrides an earlier STOP.
 * @param {{ phone?: string|null, meta?: { contact_pref?: string|null } }} enquiry
 */
async function recordWebsiteWhatsAppOptIn(enquiry) {
  const preference = String((enquiry && enquiry.meta && enquiry.meta.contact_pref) || '');
  if (!enquiry || !enquiry.phone || !/whats\s*app/i.test(preference)) return;
  try {
    await whatsappConsent.recordConsent({ phone: enquiry.phone, status: 'opted_in', source: 'website' });
  } catch (err) {
    console.error('[whatsapp]', { event: 'website_opt_in_failed', error: String(err.message) });
  }
}

router.get('/whatsapp', verifyHandshake);
router.get('/facebook', verifyHandshake);

router.post('/whatsapp', metaJson, requireMetaSignature, async (req, res) => {
  console.info('[whatsapp]', {
    event: 'webhook_hit',
    entries: Array.isArray(req.body?.entry) ? req.body.entry.length : 0,
    hasAppSecret: !!process.env.META_APP_SECRET,
  });
  try {
    for (const entry of req.body?.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        if (isAccountChange(change, value)) {
          try {
            await handleAccountChange(String(change.field), value);
          } catch (err) {
            console.error('[whatsapp]', { event: 'account_webhook_error', field: change.field, error: String(err.message) });
            await logEvent('whatsapp', 'webhook.error', { field: change.field, error: String(err.message) }, 'error');
          }
          continue;
        }
        if (Array.isArray(value.statuses) && value.statuses.length) {
          await applyWhatsAppMessageStatuses(value.statuses);
          await logEvent('whatsapp', 'status_update', value.statuses[0]);
        }
        const messages = Array.isArray(value.messages) ? value.messages : [];
        const contact = value.contacts?.[0];
        for (const msg of messages) {
          const phone = msg.from;
          const name = contact?.profile?.name || phone;
          const formattedPhone = phone ? (String(phone).startsWith('+') ? String(phone) : `+${phone}`) : null;
          if (isWhatsAppSkipEvent(msg)) {
            console.info('[whatsapp]', { event: 'inbound_skipped', phone, type: msg.type || 'unknown' });
            await logEvent('whatsapp', 'message.skipped', { phone, type: msg.type || 'unknown', wa_id: msg.id || null });
            continue;
          }
          if (isWhatsAppReactionEvent(msg)) {
            const reaction = parseWhatsAppReaction(msg);
            console.info('[whatsapp]', {
              event: 'inbound_reaction',
              phone,
              originalWaId: reaction.originalWaId,
              emoji: reaction.emoji || null,
            });
            await applyWhatsAppReaction({
              originalWaId: reaction.originalWaId,
              emoji: reaction.emoji,
              eventId: reaction.eventId,
              from: 'in',
            });
            await logEvent('whatsapp', 'message.reacted', {
              phone,
              original_wa_id: reaction.originalWaId,
              emoji: reaction.emoji || null,
              wa_id: reaction.eventId,
            });
            continue;
          }
          if (isWhatsAppEditEvent(msg)) {
            const edit = parseWhatsAppEdit(msg);
            console.info('[whatsapp]', {
              event: 'inbound_edit',
              phone,
              originalWaId: edit.originalWaId,
              hasBody: !!edit.body,
            });
            const result = await applyWhatsAppEdit({
              name,
              phone: formattedPhone,
              originalWaId: edit.originalWaId,
              body: edit.body,
              inner: edit.inner,
              eventId: edit.eventId,
            });
            if (edit.inner && result && !result.skipped && !result.duplicate) {
              await attachInboundMedia(edit.inner, result);
            }
            await logEvent('whatsapp', 'message.edited', {
              phone,
              original_wa_id: edit.originalWaId,
              wa_id: edit.eventId,
            });
            continue;
          }
          const body = inboundWhatsAppBody(msg);
          const mediaRef = whatsapp.inboundMediaRef(msg);
          const unsupportedType = msg.unsupported && msg.unsupported.type ? String(msg.unsupported.type) : null;
          const msgMeta = {
            wa_id: msg.id || null,
            type: msg.type || 'text',
            ...(msg.type === 'edit' ? { original_wa_id: msg.edit?.original_message_id || msg.context?.id || null } : {}),
            ...(unsupportedType ? { unsupported_type: unsupportedType } : {}),
            ...(msg.errors && msg.errors[0] && msg.errors[0].code ? { error_code: msg.errors[0].code } : {}),
            ...(mediaRef ? { media_id: mediaRef.id } : {}),
          };
          console.info('[whatsapp]', { event: 'inbound_message', phone, type: msg.type || 'text' });
          const result = await ingestWhatsAppMessage({
            name,
            phone: formattedPhone,
            body,
            meta: msgMeta,
          });
          if (result && result.duplicate) {
            /** Meta retries a webhook for up to 7 days; the message is already stored. */
            console.info('[whatsapp]', { event: 'inbound_duplicate', phone, wa_id: msg.id || null });
            await logEvent('whatsapp', 'message.duplicate', { phone, wa_id: msg.id || null });
            continue;
          }
          await applyConsentKeyword(msg, formattedPhone, result);
          await attachInboundMedia(msg, result);
          await logEvent('whatsapp', 'message.received', {
            phone,
            type: msg.type || 'text',
            wa_id: msg.id || null,
            media_id: mediaRef ? mediaRef.id : null,
          });
        }
      }
    }
  } catch (err) {
    console.error('[whatsapp]', { event: 'webhook_error', error: String(err.message) });
    await logEvent('whatsapp', 'webhook.error', { error: String(err.message) }, 'error');
  }
  res.sendStatus(200);
});

router.post('/facebook', metaJson, requireMetaSignature, async (req, res) => {
  try {
    for (const entry of req.body?.entry || []) {
      for (const messaging of entry.messaging || []) {
        if (messaging.message && !messaging.message.is_echo) {
          const psid = messaging.sender.id;
          const name = (await meta.fetchProfileName(psid)) || 'Facebook contact';
          await ingestChannelMessage({
            channel: 'facebook',
            name,
            phone: psid,
            body: messaging.message.text || '[attachment]',
            meta: { psid },
          });
          await logEvent('facebook', 'message.received', { psid });
        }
      }
      for (const change of entry.changes || []) {
        if (change.field === 'leadgen') {
          const value = change.value || {};
          const fields = value.leadgen_id ? await meta.fetchLeadgen(value.leadgen_id) : null;
          await ingestInbound(leadAdIntake(value, fields));
          await logEvent('facebook', 'leadgen.received', { leadgenId: value.leadgen_id || null });
        }
      }
    }
  } catch (err) {
    await logEvent('facebook', 'webhook.error', { error: String(err.message) }, 'error');
  }
  res.sendStatus(200);
});

router.post('/email', express.urlencoded({ extended: true, limit: '10mb' }), express.json({ limit: '10mb' }), async (req, res) => {
  if (req.query.secret !== (process.env.EMAIL_INBOUND_SECRET || 'change-me')) return res.sendStatus(403);
  try {
    const b = req.body || {};
    const from = b.from || b.sender || b.From || '';
    const emailMatch = from.match(/<([^>]+)>/);
    const emailAddr = emailMatch ? emailMatch[1] : from.split(' ')[0];
    const name = from.replace(/<[^>]+>/, '').trim() || emailAddr;
    const subject = b.subject || b.Subject || '(no subject)';
    const text = b['stripped-text'] || b.text || b['body-plain'] || b.TextBody || '';
    if (email.isOfficeOutboundEcho(from) || email.isOfficeOutboundEcho(emailAddr)) {
      await logEvent('email', 'message.echo_skipped', { from: emailAddr, subject });
    } else {
      const body = subject && subject !== '(no subject)' ? `${subject}\n\n${text}` : text;
      await ingestChannelMessage({
        channel: 'email',
        name,
        phone: emailAddr,
        body,
        meta: { email: emailAddr, subject },
      });
      await logEvent('email', 'message.received', { from: emailAddr, subject });
    }
  } catch (err) {
    await logEvent('email', 'webhook.error', { error: String(err.message) }, 'error');
  }
  res.sendStatus(200);
});

router.post('/twilio/sms', express.urlencoded({ extended: false }), async (req, res) => {
  res.set('Content-Type', 'text/xml').send('<Response></Response>');
  try {
    const { From, Body } = req.body || {};
    await ingestChannelMessage({
      channel: 'sms',
      name: From,
      phone: From,
      body: Body || '',
    });
    await logEvent('telephony', 'sms.received', { from: From });
  } catch (err) {
    await logEvent('telephony', 'webhook.error', { error: String(err.message) }, 'error');
  }
});

router.post('/website', (req, res, next) => {
  if (!websiteEnquiry.secretConfigured() || !websiteEnquiry.secretMatches(req)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return websiteEnquiry.handleWebsiteUpload(req, res, next);
}, async (req, res) => {
  const body = websiteEnquiry.enquiryBodyFromRequest(req);
  if (body.__parseError) return res.status(400).json({ error: body.__parseError });
  const parsed = websiteEnquiry.parseWebsiteEnquiry(body);
  if (parsed.error) return res.status(parsed.status || 400).json({ error: parsed.error });
  const photos = websiteEnquiry.collectEnquiryPhotos(req);
  if (photos.files.length) {
    parsed.value.meta.photo_count = photos.files.length;
    parsed.value.body = `${parsed.value.body}\n\nPhotos: ${photos.files.length} attached`.slice(0, 2000);
  }
  try {
    const result = await ingestInbound(parsed.value);
    await recordWebsiteWhatsAppOptIn(parsed.value);
    const customerNote = String(parsed.value.enquiry_message || parsed.value.body || '').trim();
    if (customerNote) {
      await require('../customerNotes').copyRemark(result.customerId, null, customerNote, {
        source: 'customer',
        leadId: result.leadId,
      });
    }
    const stored = await websiteEnquiry.saveEnquiryPhotos(result.customerId, photos.files, {
      leadId: result.leadId,
    });
    const photo_ids = stored.saved.map((f) => f.id);
    const photo_names = stored.saved.map((f) => f.original_name);
    if (result.leadId && photo_ids.length) {
      await Lead.update({
        meta: {
          ...parsed.value.meta,
          photo_count: photo_ids.length,
          photo_file_ids: photo_ids,
          photo_names,
        },
      }, { where: { id: result.leadId } });
    }
    const warnings = [...photos.warnings, ...stored.warnings];
    await logEvent('website', 'enquiry.received', {
      ref: parsed.value.meta.external_ref,
      leadId: result.leadId,
      matched: result.matched,
      photos: photo_ids.length,
    });
    try {
      const { getSetting } = require('../db');
      await require('../services/assistantClient').analyzeEnquiry({
        lead_id: result.leadId,
        channel: 'website',
        mode: (await getSetting('ai_enquiry_automation')) || 'shadow',
        name: parsed.value.name,
        phone: parsed.value.phone,
        email: parsed.value.email,
        address: parsed.value.address,
        postcode: parsed.value.postcode,
        message: parsed.value.body,
        service: parsed.value.meta && parsed.value.meta.service,
        urgency: parsed.value.meta && parsed.value.meta.urgency,
        photo_count: photo_ids.length,
      });
    } catch {
      /* the lead is already saved; analysis can be retried */
    }
    res.status(200).json({
      ok: true,
      matched: result.matched,
      customerId: result.customerId,
      leadId: result.leadId,
      photos: photo_ids.length,
      ...(warnings.length ? { warnings } : {}),
    });
  } catch (err) {
    await logEvent('website', 'webhook.error', { error: String(err.message) }, 'error');
    res.status(500).json({ error: 'Could not save this enquiry' });
  }
});

router.post('/twilio/voice', express.urlencoded({ extended: false }), async (req, res) => {
  res.set('Content-Type', 'text/xml').send(
    '<Response><Say voice="woman">Thanks for calling Paul Douglas Roofing. Please leave a message after the tone and we will call you back.</Say><Record maxLength="120" /></Response>'
  );
  try {
    const { From } = req.body || {};
    await ingestInbound({ source: 'phone', channel: 'phone', name: From, phone: From, body: 'Missed/inbound call - voicemail recording pending' });
    await logEvent('telephony', 'call.received', { from: From });
  } catch (err) {
    await logEvent('telephony', 'webhook.error', { error: String(err.message) }, 'error');
  }
});

module.exports = Object.assign(router, { leadAdIntake });
