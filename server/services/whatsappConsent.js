/**
 * WhatsApp messaging permission (opt-in / opt-out), keyed by phone number.
 *
 * Meta's Business Messaging Policy lets a business start a WhatsApp
 * conversation only with people who agreed to it, and requires every request
 * to stop to be honoured. Customers who block or report the number are the
 * main reason an account is restricted, so this module is the single place
 * that answers "may we message this number?".
 *
 * Rules:
 *  - `opted_out` blocks every business-initiated (template) WhatsApp send.
 *    A free-text reply inside the 24h window stays possible so the office can
 *    answer someone who writes in again.
 *  - Automatic follow-ups additionally need a positive signal: an explicit
 *    `opted_in`, or the person has messaged the business number on WhatsApp.
 *  - Only the customer (START keyword) or the office can lift an opt-out.
 *    Automated sources such as the website form never override it.
 *
 * Read helpers fail open: if the lookup itself errors, the send proceeds as it
 * did before this module existed, so a database hiccup cannot stop quotes and
 * invoices going out. Failures are logged.
 */
const { Op } = require('sequelize');
const models = require('../models');
const whatsapp = require('../integrations/whatsapp');
const { normalisePhone } = require('../phone');

const STATUSES = Object.freeze(['opted_in', 'opted_out']);
const SOURCES = Object.freeze(['keyword', 'office', 'website']);

const OPTED_OUT_CODE = 'WHATSAPP_OPTED_OUT';
const NO_OPT_IN_CODE = 'WHATSAPP_NO_OPT_IN';

const OPTED_OUT_ERROR = 'This customer asked not to be contacted on WhatsApp, so nothing was sent. Use email or phone instead. If they have agreed to WhatsApp again, change the WhatsApp permission on their customer record.';
const NO_OPT_IN_ERROR = 'This customer has not agreed to WhatsApp messages and has never messaged the business number on WhatsApp, so the automatic WhatsApp follow-up was not sent.';

/**
 * Whole-message keywords only. "Stop the leak please" is a roofing enquiry,
 * not an opt-out. CANCEL / END / QUIT are left out on purpose: customers use
 * them about visits and jobs.
 */
const OPT_OUT_KEYWORDS = new Set(['STOP', 'STOPALL', 'STOP ALL', 'UNSUBSCRIBE', 'OPT OUT', 'OPTOUT', 'OPT-OUT']);
const OPT_IN_KEYWORDS = new Set(['START', 'UNSTOP', 'SUBSCRIBE', 'OPT IN', 'OPTIN', 'OPT-IN']);

function log(level, event, data = {}) {
  if (typeof whatsapp.logWhatsApp === 'function') whatsapp.logWhatsApp(level, event, data);
}

/**
 * Same key the Messages inbox uses for a WhatsApp thread, so a consent row,
 * a thread and a customer phone for one number always line up.
 * @param {unknown} raw
 * @returns {string}
 */
function phoneKey(raw) {
  const waForm = typeof whatsapp.waNumber === 'function' ? whatsapp.waNumber(raw) : null;
  return normalisePhone(raw) || waForm || String(raw || '').replace(/\D/g, '');
}

/**
 * @param {unknown} body inbound message text
 * @returns {'opt_out'|'opt_in'|null}
 */
function keywordIntent(body) {
  const text = String(body == null ? '' : body)
    .trim()
    .replace(/^[\s"'.!]+|[\s"'.!]+$/g, '')
    .replace(/\s+/g, ' ')
    .toUpperCase();
  if (!text || text.length > 12) return null;
  if (OPT_OUT_KEYWORDS.has(text)) return 'opt_out';
  if (OPT_IN_KEYWORDS.has(text)) return 'opt_in';
  return null;
}

function serialize(row) {
  if (!row) return null;
  const o = typeof row.toJSON === 'function' ? row.toJSON() : { ...row };
  return {
    phone: o.phone,
    status: o.status,
    source: o.source,
    user_id: o.user_id || null,
    updated_at: o.updated_at || o.created_at || null,
  };
}

/**
 * @param {unknown} phone
 * @returns {Promise<object|null>} stored consent row, or null when none / lookup failed
 */
async function getConsent(phone) {
  const key = phoneKey(phone);
  if (!key) return null;
  try {
    return await models.WhatsAppConsent.findOne({ where: { phone: key } });
  } catch (err) {
    log('error', 'consent_lookup_failed', { error: String(err.message) });
    return null;
  }
}

/** @returns {Promise<boolean>} */
async function isOptedOut(phone) {
  const row = await getConsent(phone);
  return !!row && row.status === 'opted_out';
}

/**
 * Create or update the permission for a number.
 * @param {{ phone: unknown, status: 'opted_in'|'opted_out', source?: string, userId?: number|null }} input
 * @returns {Promise<{ consent: object, changed: boolean }|{ error: string, status: number }|{ skipped: string }>}
 */
async function recordConsent({ phone, status, source = 'office', userId = null }) {
  const key = phoneKey(phone);
  if (!key) return { error: 'A phone number is required', status: 400 };
  if (!STATUSES.includes(status)) return { error: 'Unknown WhatsApp permission', status: 400 };
  if (!SOURCES.includes(source)) return { error: 'Unknown WhatsApp permission source', status: 400 };

  const existing = await models.WhatsAppConsent.findOne({ where: { phone: key } });
  if (existing) {
    if (existing.status === 'opted_out' && status === 'opted_in' && source === 'website') {
      return { skipped: 'opted_out' };
    }
    if (existing.status === status) return { consent: serialize(existing), changed: false };
    await existing.update({ status, source, user_id: userId || null });
    return { consent: serialize(existing), changed: true };
  }
  try {
    const created = await models.WhatsAppConsent.create({
      phone: key,
      status,
      source,
      user_id: userId || null,
    });
    return { consent: serialize(created), changed: true };
  } catch (err) {
    /** Two webhooks for the same number can race on the unique phone. */
    if (err && err.name === 'SequelizeUniqueConstraintError') {
      const row = await models.WhatsAppConsent.findOne({ where: { phone: key } });
      if (row) {
        if (row.status !== status) await row.update({ status, source, user_id: userId || null });
        return { consent: serialize(row), changed: true };
      }
    }
    throw err;
  }
}

/** Back to "not recorded". @returns {Promise<number>} rows removed */
async function clearConsent(phone) {
  const key = phoneKey(phone);
  if (!key) return 0;
  return models.WhatsAppConsent.destroy({ where: { phone: key } });
}

/** True when this number has a WhatsApp chat in the Messages inbox (they wrote to us). */
async function hasWhatsAppThread(key) {
  if (!key) return false;
  const thread = await models.WhatsAppThread.findOne({
    where: { channel: 'whatsapp', phone: key },
    attributes: ['id'],
  });
  return !!thread;
}

/** True when the customer record holds an inbound WhatsApp message (covers chats older than the inbox). */
async function customerMessagedOnWhatsApp(customerId) {
  if (!customerId) return false;
  const row = await models.Message.findOne({
    where: { customer_id: customerId, channel: 'whatsapp', direction: 'in' },
    attributes: ['id'],
  });
  return !!row;
}

/**
 * May an automatic (unprompted) WhatsApp message go to this number?
 * @param {{ customerId?: number|null, phone: unknown }} input
 * @returns {Promise<{ allowed: boolean, reason: string }>}
 */
async function automatedSendDecision({ customerId = null, phone }) {
  const key = phoneKey(phone);
  if (!key) return { allowed: true, reason: 'no_phone' };
  try {
    const row = await models.WhatsAppConsent.findOne({ where: { phone: key } });
    if (row && row.status === 'opted_out') return { allowed: false, reason: 'opted_out' };
    if (row && row.status === 'opted_in') return { allowed: true, reason: 'opted_in' };
    if (await hasWhatsAppThread(key)) return { allowed: true, reason: 'messaged_on_whatsapp' };
    if (await customerMessagedOnWhatsApp(customerId)) return { allowed: true, reason: 'messaged_on_whatsapp' };
    return { allowed: false, reason: 'no_opt_in' };
  } catch (err) {
    log('error', 'consent_check_failed', { error: String(err.message) });
    return { allowed: true, reason: 'check_failed' };
  }
}

function consentError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.consentBlocked = true;
  return err;
}

/** True for the two errors `assertCanSendTemplate` throws. */
function isConsentBlock(err) {
  return !!(err && err.consentBlocked);
}

/**
 * Guard for business-initiated WhatsApp sends (templates). Throws when the
 * number opted out, or - for automatic sends - when there is no opt-in.
 * @param {{ customerId?: number|null, phone: unknown, requireOptIn?: boolean }} input
 */
async function assertCanSendTemplate({ customerId = null, phone, requireOptIn = false }) {
  if (requireOptIn) {
    const decision = await automatedSendDecision({ customerId, phone });
    if (decision.allowed) return;
    if (decision.reason === 'opted_out') throw consentError(OPTED_OUT_CODE, OPTED_OUT_ERROR);
    throw consentError(NO_OPT_IN_CODE, NO_OPT_IN_ERROR);
  }
  if (await isOptedOut(phone)) throw consentError(OPTED_OUT_CODE, OPTED_OUT_ERROR);
}

/**
 * Permission per phone on a customer record, for the office UI.
 * `has_chat` mirrors the follow-up rule: true when the number (or, for chats
 * older than the Messages inbox, the customer) has messaged us on WhatsApp.
 * @param {Array<{ id: number, value: string }>} phones
 * @param {number|null} [customerId]
 * @returns {Promise<Array<{ phone_id: number, value: string, status: string|null, source: string|null, updated_at: string|null, has_chat: boolean }>>}
 */
async function summaryForPhones(phones, customerId = null) {
  const list = Array.isArray(phones) ? phones : [];
  if (!list.length) return [];
  try {
    const keyed = list.map((p) => ({ phone: p, key: phoneKey(p.value) }));
    const keys = [...new Set(keyed.map((k) => k.key).filter(Boolean))];
    if (!keys.length) return [];
    const [consents, threads, messagedBefore] = await Promise.all([
      models.WhatsAppConsent.findAll({ where: { phone: { [Op.in]: keys } } }),
      models.WhatsAppThread.findAll({
        where: { channel: 'whatsapp', phone: { [Op.in]: keys } },
        attributes: ['phone'],
      }),
      customerMessagedOnWhatsApp(customerId),
    ]);
    const byKey = Object.fromEntries(consents.map((row) => [row.phone, serialize(row)]));
    const chatKeys = new Set(threads.map((row) => row.phone));
    return keyed.map(({ phone, key }) => {
      const consent = byKey[key] || null;
      return {
        phone_id: phone.id,
        value: phone.value,
        status: consent ? consent.status : null,
        source: consent ? consent.source : null,
        updated_at: consent ? consent.updated_at : null,
        has_chat: messagedBefore || chatKeys.has(key),
      };
    });
  } catch (err) {
    log('error', 'consent_summary_failed', { error: String(err.message) });
    return [];
  }
}

/**
 * Apply a STOP / START keyword from an inbound WhatsApp text.
 * START only lifts an earlier opt-out; it never invents an opt-in, because
 * "Start" can also be an answer to "when can you start?".
 * @param {{ phone: unknown, body: unknown }} input
 * @returns {Promise<{ intent: 'opt_out'|'opt_in'|null, changed: boolean }>}
 */
async function applyInboundKeyword({ phone, body }) {
  const intent = keywordIntent(body);
  if (!intent) return { intent: null, changed: false };
  if (intent === 'opt_out') {
    const result = await recordConsent({ phone, status: 'opted_out', source: 'keyword' });
    return { intent, changed: !!(result && result.changed) };
  }
  const existing = await models.WhatsAppConsent.findOne({ where: { phone: phoneKey(phone) } });
  if (!existing || existing.status !== 'opted_out') return { intent, changed: false };
  const result = await recordConsent({ phone, status: 'opted_in', source: 'keyword' });
  return { intent, changed: !!(result && result.changed) };
}

module.exports = {
  STATUSES,
  SOURCES,
  OPTED_OUT_CODE,
  NO_OPT_IN_CODE,
  OPTED_OUT_ERROR,
  NO_OPT_IN_ERROR,
  phoneKey,
  keywordIntent,
  getConsent,
  isOptedOut,
  recordConsent,
  clearConsent,
  automatedSendDecision,
  assertCanSendTemplate,
  isConsentBlock,
  summaryForPhones,
  applyInboundKeyword,
};
