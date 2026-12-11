'use strict';

/** Shared draft-quote create used by the office screen and the AI endpoint. */
const { Quote, Customer } = require('../models');
const { nextRef, getSetting, money } = require('../db');
const { setStage, logActivity, resolveLeadForCustomer } = require('./pipeline');
const { resolveRule } = require('./taskEngine');
const contacts = require('../customerContacts');
const ukTax = require('./ukTax');
const { normaliseExtras } = require('../quoteExtras');

function buildTotals(items, opts, customer) {
  return ukTax.documentTotals(items, opts, customer, opts.uk || {});
}

async function createDraftQuote({ userId, body, forced = {} }) {
  const b = body || {};
  const customerId = b.customer_id;
  const title = b.title;
  const items = b.items || [];
  if (!customerId || !title) return { status: 400, body: { error: 'customer_id and title required' } };
  const customer = await Customer.findByPk(customerId);
  if (!customer) return { status: 404, body: { error: 'Customer not found' } };
  let lead = null;
  try {
    lead = await resolveLeadForCustomer(customerId, b.lead_id);
  } catch (err) {
    return { status: err.status || 400, body: { error: err.message } };
  }
  const picked = await contacts.resolveCustomerContactSelection(customerId, b);
  if (picked.error) return { status: 400, body: { error: picked.error } };

  const defaults = (await getSetting('quote_defaults')) || {};
  const uk = (await getSetting('uk')) || {};
  const { calc, cols } = buildTotals(items, {
    uk,
    vat_treatment: forced.vat_treatment ?? b.vat_treatment,
    cis_applies: forced.cis_applies ?? b.cis_applies,
    cis_rate: forced.cis_rate ?? b.cis_rate,
    retention_percent: forced.retention_percent ?? b.retention_percent,
    payment_schedule: b.payment_schedule || defaults.payment_schedule || [],
    provisional_sums: b.provisional_sums || [],
    provisional_sums_in_total: b.provisional_sums_in_total,
    optional_extras: b.optional_extras || [],
  }, customer);
  if (forced.maxTotal != null && Number(cols.total) > forced.maxTotal) {
    return { status: 422, body: { error: 'quote total is above the AI ceiling', total: cols.total } };
  }

  const ref = await nextRef('quote');
  const validUntil = b.valid_until || new Date(Date.now() + (await getSetting('quote_validity_days')) * 86400000).toISOString().slice(0, 10);
  const created = await Quote.create({
    customer_id: customerId,
    lead_id: lead?.id || null,
    ref,
    title,
    items,
    subtotal: cols.subtotal,
    vat_rate: await getSetting('vat_rate'),
    vat_amount: cols.vat_amount,
    total: cols.total,
    valid_until: validUntil,
    notes: b.notes || null,
    created_by: userId,
    status: 'draft',
    vat_treatment: cols.vat_treatment,
    labour_total: cols.labour_total,
    materials_total: cols.materials_total,
    vat_breakdown: cols.vat_breakdown,
    cis_applies: cols.cis_applies,
    cis_rate: cols.cis_rate,
    cis_deduction: cols.cis_deduction,
    retention_percent: cols.retention_percent,
    retention_amount: cols.retention_amount,
    due_now: cols.due_now,
    payment_schedule: cols.payment_schedule,
    inclusions: b.inclusions ?? defaults.inclusions ?? null,
    exclusions: b.exclusions ?? defaults.exclusions ?? null,
    warranty_years: b.warranty_years ?? defaults.warranty_years ?? null,
    warranty_text: b.warranty_text ?? defaults.warranty_text ?? null,
    lead_time: b.lead_time ?? defaults.lead_time ?? null,
    duration_estimate: b.duration_estimate ?? null,
    access_requirements: b.access_requirements ?? null,
    provisional_sums: b.provisional_sums || [],
    provisional_sums_in_total: !!cols.provisional_sums_in_total,
    optional_extras: normaliseExtras(b.optional_extras),
    accepted_optional_extras: [],
    cancellation_rights_apply: !!b.cancellation_rights_apply,
    cancellation_notice_text: b.cancellation_notice_text != null ? String(b.cancellation_notice_text) : null,
    ai_created: !!forced.ai_created,
    ai_source_key: forced.ai_source_key || null,
    site_id: picked.site_id,
    phone_id: picked.phone_id,
    email_id: picked.email_id,
  });
  await resolveRule(`produce_quote:customer:${customerId}`);
  if (lead?.id) await resolveRule(`produce_quote:lead:${lead.id}`);
  const enquiryStage = lead?.stage || customer.stage;
  if (['ENQUIRY', 'SITE_VISIT_BOOKED'].includes(enquiryStage)) {
    await setStage(customerId, 'QUOTE_PENDING', userId, `Quote ${ref} created`, lead?.id ? { leadId: lead.id } : {});
  }
  await logActivity(customerId, userId, 'quote_created', `Quote ${ref} created - ${money(cols.total)}`, 'quote', created.id);
  return { status: 200, body: { id: created.id, ref, calc, lead_id: lead?.id || null } };
}

module.exports = { createDraftQuote, buildTotals };
