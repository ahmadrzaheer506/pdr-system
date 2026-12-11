'use strict';

/**
 * The only CRM writes the assistant may make: a customer, a site, a lead, a draft quote.
 * Existing customers are reused and never edited. WhatsApp and website create only when
 * the switch is on. A confirmed office write is allowed in shadow, and refused when it is off.
 */
const { Op } = require('sequelize');
const {
  User, Customer, CustomerSite, CustomerPhone, CustomerEmail, Lead, Quote, Job,
} = require('../models');
const { getSetting, setSetting, nextRef, plain } = require('../db');
const { normalisePhone } = require('../phone');
const { matchCustomer } = require('./messenger');
const { logActivity } = require('./pipeline');
const contacts = require('../customerContacts');
const catalogue = require('../catalogue');
const { safeNotify, notifyOffice } = require('../notifications');
const { createDraftQuote } = require('./quoteCreate');
const { geocodeAddress } = require('../geocode');
const { LIMITS, validateEnquiry, validateQuote, priceLines, priceOfficeLines } = require('./aiEnquiryValidate');

const AI_EMAIL = 'ai-assistant@internal.local';
const OPEN_STAGES = ['ENQUIRY', 'SITE_VISIT_BOOKED', 'QUOTE_PENDING', 'QUOTED', 'FOLLOW_UP'];

function modeOf(value) {
  return ['off', 'shadow', 'on'].includes(value) ? value : 'shadow';
}

async function automationMode() {
  return modeOf(await getSetting('ai_enquiry_automation'));
}

async function aiUser() {
  const row = await User.findOne({ where: { email: AI_EMAIL } });
  if (!row) throw Object.assign(new Error('AI user is not configured'), { status: 503 });
  return row;
}

async function actingUser(requestedBy) {
  if (!requestedBy) return { user: await aiUser() };
  const person = await User.findByPk(requestedBy);
  if (!person || !person.active || !['ADMIN', 'OFFICE'].includes(person.role)) {
    return { error: { status: 403, body: { error: 'requested_by is not an office user' } } };
  }
  return { user: person };
}

async function knownStaff(phone) {
  const digits = normalisePhone(phone);
  if (!digits) return false;
  const users = await User.findAll({ attributes: ['id', 'phone', 'role'] });
  return users.some((user) => normalisePhone(user.phone) === digits);
}

async function blocked(phone, email) {
  const list = (await getSetting('ai_sender_blocklist')) || [];
  const digits = normalisePhone(phone);
  return (Array.isArray(list) ? list : []).some((item) => {
    const text = String(item || '').trim().toLowerCase();
    return (digits && normalisePhone(text) === digits) || (email && text === String(email).toLowerCase());
  });
}

async function senderCount(phone, email) {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const digits = normalisePhone(phone);
  if (digits) {
    return Lead.count({
      where: { ai_created: true, created_at: { [Op.gte]: since } },
      include: [{
        model: Customer,
        required: true,
        include: [{ model: CustomerPhone, as: 'phones', required: true, where: { normalised: digits } }],
      }],
      distinct: true,
    });
  }
  if (!email) return 0;
  return Lead.count({
    where: { ai_created: true, created_at: { [Op.gte]: since }, message: { [Op.iLike]: `%${email}%` } },
  });
}

async function pauseForVolume() {
  await setSetting('ai_enquiry_automation', 'shadow');
  await safeNotify(() => notifyOffice({
    kind: 'new_enquiry',
    message: 'AI enquiry automation paused itself and switched to shadow after too many new records.',
    entity_type: 'lead',
    entity_id: null,
  }));
}

async function createEnquiry(raw) {
  const parsed = validateEnquiry(raw);
  if (parsed.error) return { status: 400, body: { error: parsed.error } };
  const body = parsed.value;
  const mode = await automationMode();
  if (body.source === 'mcp') {
    if (mode === 'off') return { status: 409, body: { error: 'automation is off', mode } };
  } else if (mode !== 'on') {
    return { status: 409, body: { error: 'automation is not on', mode } };
  }
  if (body.source !== 'mcp' && (await knownStaff(body.phone) || await blocked(body.phone, body.email))) {
    return { status: 200, body: { created: false, outcome: 'C', reason: 'known_sender' } };
  }
  const existingKey = await Lead.findOne({ where: { ai_source_key: body.source_key } });
  if (existingKey) {
    return { status: 200, body: { created: false, already: true, lead_id: existingKey.id, customer_id: existingKey.customer_id } };
  }
  const hourly = await Lead.count({ where: { ai_created: true, created_at: { [Op.gte]: new Date(Date.now() - 3600 * 1000) } } });
  if (hourly >= LIMITS.hourlyLeads) {
    await pauseForVolume();
    return { status: 429, body: { error: 'hourly cap reached', mode: 'shadow' } };
  }
  if (await senderCount(body.phone, body.email) >= LIMITS.perSender) {
    return { status: 429, body: { error: 'sender cap reached' } };
  }

  const customerId = await matchCustomer({ phone: body.phone, email: body.email });
  if (customerId && body.same_job) {
    const open = await Lead.findOne({ where: { customer_id: customerId, stage: { [Op.in]: OPEN_STAGES } } });
    if (open) return { status: 200, body: { created: false, outcome: 'E', lead_id: open.id, customer_id: customerId } };
  }
  const actorResult = await actingUser(body.requested_by);
  if (actorResult.error) return actorResult.error;
  const actor = actorResult.user;
  let createdCustomer = false;
  let id = customerId;
  if (!id) {
    const created = await Customer.create({
      name: body.name || body.phone || body.email || 'Unknown enquirer',
      stage: 'ENQUIRY',
      source: body.source,
      customer_type: body.customer_type,
      company_name: body.company_name,
      ai_created: true,
    });
    id = created.id;
    createdCustomer = true;
    const lists = contacts.parseContactInput({
      phone: body.phone, email: body.email, address: [body.address_line, body.town].filter(Boolean).join(', '), postcode: body.postcode,
    });
    if (!lists.error) await contacts.saveContactLists(id, lists);
    await logActivity(id, actor.id, 'customer_created', 'New customer created by the assistant');
  } else if (body.address_line || body.postcode) {
    const sites = await CustomerSite.findAll({ where: { customer_id: id } });
    const wanted = (body.postcode || '').replace(/\s/g, '').toUpperCase();
    const match = sites.find((site) => (wanted && String(site.postcode || '').replace(/\s/g, '').toUpperCase() === wanted)
      || (body.address_line && String(site.address || '').toLowerCase() === body.address_line.toLowerCase()));
    if (!match && body.address_line) {
      await CustomerSite.create({
        customer_id: id,
        address: [body.address_line, body.town].filter(Boolean).join(', ').slice(0, 255),
        postcode: body.postcode,
        is_primary: sites.length === 0,
      });
    }
  }

  const site = await CustomerSite.findOne({ where: { customer_id: id }, order: [['is_primary', 'DESC'], ['id', 'ASC']] });
  const lead = await Lead.create({
    customer_id: id,
    ref: await nextRef('lead'),
    source: body.source,
    subject: body.summary ? body.summary.slice(0, 180) : null,
    message: (body.summary || '').slice(0, 2000),
    status: 'NEW',
    next_action: body.needs_manual_action ? 'Need manual action' : 'Review AI draft',
    stage: 'ENQUIRY',
    site_id: site ? site.id : null,
    needs_manual_action: body.needs_manual_action,
    manual_action_reasons: body.reasons,
    ai_summary: body.summary,
    ai_created: true,
    ai_source_key: body.source_key,
    meta: { thread_id: body.thread_id, urgency: body.urgency, access_notes: body.access_notes },
  });
  await logActivity(id, actor.id, 'inbound', body.requested_by
    ? `Enquiry ${lead.ref} created from an office instruction`
    : `AI created enquiry ${lead.ref}`);
  await safeNotify(() => notifyOffice({
    kind: 'new_enquiry',
    message: `${body.name || body.phone || 'Enquiry'} - AI created ${lead.ref}`,
    entity_type: 'lead',
    entity_id: lead.id,
  }));
  return {
    status: 200,
    body: { created: true, outcome: body.needs_manual_action ? 'B' : 'A', customer_id: id, lead_id: lead.id, customer_created: createdCustomer, site_id: site ? site.id : null },
  };
}

async function createQuote(raw) {
  const parsed = validateQuote(raw);
  if (parsed.error) return { status: 400, body: { error: parsed.error } };
  const body = parsed.value;
  const mode = await automationMode();
  if (body.price_source === 'office') {
    if (mode === 'off') return { status: 409, body: { error: 'automation is off', mode } };
  } else if (mode !== 'on') {
    return { status: 409, body: { error: 'automation is not on', mode } };
  }
  const lead = await Lead.findByPk(body.lead_id);
  if (!lead) return { status: 404, body: { error: 'Lead not found' } };
  const existing = await Quote.findOne({ where: { ai_source_key: body.source_key } });
  if (existing) return { status: 200, body: { created: false, already: true, id: existing.id, ref: existing.ref } };
  let allowOverride = false;
  if (body.admin_price_override) {
    const person = body.requested_by ? await User.findByPk(body.requested_by) : null;
    allowOverride = !!(person && person.active && person.role === 'ADMIN');
    if (!allowOverride) return { status: 403, body: { error: 'only an admin can confirm a price above the line ceiling' } };
  }
  const priced = body.price_source === 'office'
    ? priceOfficeLines(body.lines, await catalogue.listItems(), { vatBasis: body.vat_basis, adminOverride: allowOverride })
    : priceLines(body.lines, await catalogue.listItems());
  if (priced.error || (priced.reasons || []).length) {
    const reasons = [...new Set([...(lead.manual_action_reasons || []), ...(priced.reasons || ['no_line_items'])])];
    await lead.update({ needs_manual_action: true, manual_action_reasons: reasons });
    return { status: 422, body: { error: priced.error || 'quote was not created', reasons } };
  }
  const site = lead.site_id ? await CustomerSite.findByPk(lead.site_id) : null;
  const where = [site && site.address, site && site.postcode].filter(Boolean).join(', ');
  if (body.price_source !== 'office' && where) {
    const point = await geocodeAddress(where);
    if (!point) {
      const reasons = [...new Set([...(lead.manual_action_reasons || []), 'location_unclear'])];
      await lead.update({ needs_manual_action: true, manual_action_reasons: reasons });
      return { status: 422, body: { error: 'address did not geocode', reasons } };
    }
  }
  const actorResult = await actingUser(body.requested_by);
  if (actorResult.error) return actorResult.error;
  const actor = actorResult.user;
  const thread = body.thread_id ? `WhatsApp thread ${body.thread_id}` : (body.price_source === 'office' ? 'an office instruction' : `lead ${lead.ref}`);
  const result = await createDraftQuote({
    userId: actor.id,
    forced: { ai_created: true, ai_source_key: body.source_key, maxTotal: LIMITS.quoteCeiling },
    body: {
      customer_id: lead.customer_id,
      lead_id: lead.id,
      title: body.title,
      items: priced.items,
      notes: `AI draft from ${thread}. Quantities and prices need office review.`,
      site_id: lead.site_id,
    },
  });
  if (result.status === 422) {
    const reasons = [...new Set([...(lead.manual_action_reasons || []), 'quote_ceiling'])];
    await lead.update({ needs_manual_action: true, manual_action_reasons: reasons });
    return { status: 422, body: { error: 'quote total is above the AI ceiling', reasons } };
  }
  return result;
}

async function setManualAction(leadId, raw) {
  const lead = await Lead.findByPk(leadId);
  if (!lead) return { status: 404, body: { error: 'Lead not found' } };
  if (raw && raw.clear === true) return { status: 403, body: { error: 'the assistant cannot clear this flag' } };
  const reasons = Array.isArray(raw?.reasons) ? raw.reasons.map(String) : [];
  if (reasons.some((reason) => !require('./aiEnquiryValidate').REASONS.includes(reason))) {
    return { status: 400, body: { error: 'unknown reason' } };
  }
  const merged = [...new Set([...(lead.manual_action_reasons || []), ...reasons])];
  await lead.update({
    needs_manual_action: true,
    manual_action_reasons: merged,
    ai_summary: raw?.summary ? String(raw.summary).slice(0, 2000) : lead.ai_summary,
  });
  return { status: 200, body: { id: lead.id, needs_manual_action: true, reasons: merged } };
}

async function clearManualAction(leadId, userId) {
  const lead = await Lead.findByPk(leadId);
  if (!lead) return { status: 404, body: { error: 'Lead not found' } };
  await lead.update({ needs_manual_action: false, manual_action_reasons: [] });
  await logActivity(lead.customer_id, userId, 'note', `Marked ${lead.ref} as handled`);
  return { status: 200, body: { id: lead.id, needs_manual_action: false } };
}

async function discardAiRecord(leadId, userId) {
  const lead = await Lead.findByPk(leadId);
  if (!lead || !lead.ai_created) return { status: 404, body: { error: 'AI lead not found' } };
  if (lead.status !== 'NEW') return { status: 409, body: { error: 'this enquiry has been touched' } };
  const quotes = await Quote.findAll({ where: { lead_id: lead.id } });
  if (quotes.some((quote) => quote.status !== 'draft' || !quote.ai_created)) {
    return { status: 409, body: { error: 'a quote on this enquiry has been touched' } };
  }
  const job = await Job.findOne({ where: { lead_id: lead.id } });
  if (job) return { status: 409, body: { error: 'a job already exists' } };
  for (const quote of quotes) await quote.destroy();
  const customerId = lead.customer_id;
  await lead.destroy();
  const customer = await Customer.findByPk(customerId);
  const others = await Lead.count({ where: { customer_id: customerId } });
  if (customer && customer.ai_created && others === 0) {
    await CustomerSite.destroy({ where: { customer_id: customerId } });
    await CustomerPhone.destroy({ where: { customer_id: customerId } });
    await CustomerEmail.destroy({ where: { customer_id: customerId } });
    await customer.destroy();
  }
  await logActivity(customerId, userId, 'note', 'Discarded an untouched AI enquiry');
  return { status: 200, body: { discarded: true } };
}

async function activity() {
  const rows = await Lead.findAll({
    where: { ai_created: true },
    include: [{ model: Customer, attributes: ['name'] }],
    order: [['created_at', 'DESC']],
    limit: 100,
  });
  return rows.map((row) => {
    const item = plain(row);
    item.customer_name = item.Customer?.name || null;
    delete item.Customer;
    return item;
  });
}

module.exports = {
  AI_EMAIL,
  automationMode,
  createEnquiry,
  createQuote,
  setManualAction,
  clearManualAction,
  discardAiRecord,
  activity,
};
