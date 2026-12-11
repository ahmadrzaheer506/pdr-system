'use strict';

/** Checks the assistant cannot bypass (plan §9.0). Prices never come from the message. */

const REASONS = Object.freeze([
  'customer_info_incomplete', 'no_location', 'location_unclear', 'work_unclear', 'no_line_items',
  'low_confidence', 'voice_note_transcribed', 'new_information_after_action', 'emergency',
  'quantity_not_stated', 'quote_ceiling',
]);
const ENQUIRY_FIELDS = Object.freeze([
  'source_key', 'source', 'name', 'phone', 'email', 'customer_type', 'company_name',
  'address_line', 'town', 'postcode', 'access_notes', 'summary', 'urgency',
  'needs_manual_action', 'reasons', 'thread_id', 'same_job', 'requested_by',
]);
const QUOTE_FIELDS = Object.freeze(['source_key', 'lead_id', 'title', 'thread_id', 'lines']);
const OFFICE_QUOTE_FIELDS = Object.freeze([...QUOTE_FIELDS, 'price_source', 'vat_basis', 'admin_price_override', 'requested_by']);
const LINE_FIELDS = Object.freeze(['description', 'catalogue_id', 'quantity', 'unit', 'quantity_stated']);
const OFFICE_LINE_FIELDS = Object.freeze([...LINE_FIELDS, 'unit_price']);
const POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LIMITS = Object.freeze({
  lines: 40, qtyMin: 1, qtyMax: 1000, lineCeiling: 10000, quoteCeiling: 50000, hourlyLeads: 20, perSender: 3,
});

function unknownField(body, allowed) {
  const extra = Object.keys(body || {}).filter((key) => !allowed.includes(key));
  return extra.length ? `unknown field ${extra[0]}` : null;
}

function cleanText(value, max) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > max) return { error: `text is longer than ${max} characters` };
  return text;
}

function measuredUnit(unit) {
  const value = String(unit || '').toLowerCase().replace('²', '2').trim();
  return value === 'm2' || value === 'lin m' || value === 'metre' || value === 'meter' || value === 'm';
}

function countedUnit(unit) {
  const value = String(unit || '').toLowerCase().trim();
  return value === 'each' || value === 'item';
}

function validateEnquiry(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'A JSON object is required' };
  const extra = unknownField(body, ENQUIRY_FIELDS);
  if (extra) return { error: extra };
  const sourceKey = cleanText(body.source_key, 120);
  if (!sourceKey || sourceKey.error) return { error: 'source_key is required' };
  if (!['whatsapp', 'website', 'mcp'].includes(body.source)) return { error: 'source must be whatsapp, website or mcp' };
  const requestedBy = body.requested_by == null || body.requested_by === '' ? null : Number(body.requested_by);
  if (body.source === 'mcp' && (!Number.isInteger(requestedBy) || requestedBy < 1)) {
    return { error: 'requested_by is required' };
  }
  const name = cleanText(body.name, 120);
  if (name && name.error) return { error: 'name is too long' };
  const phone = body.phone == null || body.phone === '' ? null : String(body.phone).trim();
  if (phone && phone.replace(/\D/g, '').length < 10) return { error: 'phone is not valid' };
  const email = body.email == null || body.email === '' ? null : String(body.email).trim();
  if (email && !EMAIL.test(email)) return { error: 'email is not valid' };
  if (!phone && !email) return { error: 'phone or email is required' };
  const customerType = body.customer_type == null ? 'domestic' : String(body.customer_type);
  if (!['domestic', 'commercial'].includes(customerType)) return { error: 'customer_type is not valid' };
  const company = cleanText(body.company_name, 120);
  if (company && company.error) return { error: 'company_name is too long' };
  const address = cleanText(body.address_line, 255);
  if (address && address.error) return { error: 'address is too long' };
  const town = cleanText(body.town, 80);
  if (town && town.error) return { error: 'town is too long' };
  const postcode = body.postcode == null || body.postcode === '' ? null : String(body.postcode).trim().toUpperCase();
  if (postcode && !POSTCODE.test(postcode)) return { error: 'postcode is not valid' };
  const summary = cleanText(body.summary, 2000);
  if (summary && summary.error) return { error: 'summary is too long' };
  const notes = cleanText(body.access_notes, 2000);
  if (notes && notes.error) return { error: 'access_notes are too long' };
  const reasons = Array.isArray(body.reasons) ? body.reasons.map(String) : [];
  if (reasons.some((reason) => !REASONS.includes(reason))) return { error: 'unknown reason' };
  return {
    value: {
      source_key: sourceKey,
      source: body.source,
      name: name || null,
      phone,
      email,
      customer_type: customerType,
      company_name: company || null,
      address_line: address || null,
      town: town || null,
      postcode,
      access_notes: notes || null,
      summary: summary || null,
      urgency: body.urgency == null ? null : String(body.urgency).slice(0, 40),
      needs_manual_action: body.needs_manual_action === true || reasons.length > 0,
      reasons,
      thread_id: body.thread_id == null ? null : Number(body.thread_id),
      same_job: body.same_job === true,
      requested_by: requestedBy,
    },
  };
}

function validateQuote(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'A JSON object is required' };
  const office = body.price_source === 'office';
  const extra = unknownField(body, office ? OFFICE_QUOTE_FIELDS : QUOTE_FIELDS);
  if (extra) return { error: extra };
  if (office && body.vat_basis != null && !['ex_vat', 'inc_vat'].includes(body.vat_basis)) {
    return { error: 'vat_basis must be ex_vat or inc_vat' };
  }
  const sourceKey = cleanText(body.source_key, 120);
  if (!sourceKey || sourceKey.error) return { error: 'source_key is required' };
  const leadId = Number(body.lead_id);
  if (!Number.isInteger(leadId) || leadId < 1) return { error: 'lead_id is required' };
  const title = cleanText(body.title, 180);
  if (!title || title.error) return { error: 'title is required' };
  if (!Array.isArray(body.lines) || !body.lines.length) return { error: 'at least one line is required' };
  if (body.lines.length > LIMITS.lines) return { error: 'at most 40 lines' };
  const lines = [];
  for (const line of body.lines) {
    if (!line || typeof line !== 'object' || Array.isArray(line)) return { error: 'a line must be an object' };
    const lineExtra = unknownField(line, office ? OFFICE_LINE_FIELDS : LINE_FIELDS);
    if (lineExtra) return { error: lineExtra };
    const description = cleanText(line.description, 500);
    if (!description || description.error) return { error: 'each line needs a description' };
    const quantity = Number(line.quantity);
    if (!Number.isFinite(quantity) || quantity < LIMITS.qtyMin || quantity > LIMITS.qtyMax) {
      return { error: 'quantity must be from 1 to 1000' };
    }
    const stated = line.unit_price == null || line.unit_price === '' ? null : Number(line.unit_price);
    if (stated != null && (!office || !Number.isFinite(stated) || stated < 0)) return { error: 'unit_price is not valid' };
    lines.push({
      description,
      catalogue_id: line.catalogue_id == null || line.catalogue_id === '' ? null : String(line.catalogue_id),
      quantity,
      unit: line.unit == null ? null : String(line.unit).slice(0, 20),
      quantity_stated: line.quantity_stated === true || stated != null,
      unit_price: stated,
    });
  }
  if (office && lines.some((line) => line.unit_price != null) && !body.vat_basis) {
    return { error: 'say whether the price is plus VAT or including VAT' };
  }
  const requestedBy = body.requested_by == null || body.requested_by === '' ? null : Number(body.requested_by);
  return {
    value: {
      source_key: sourceKey,
      lead_id: leadId,
      title,
      thread_id: body.thread_id == null ? null : Number(body.thread_id),
      lines,
      price_source: office ? 'office' : null,
      vat_basis: office ? (body.vat_basis || null) : null,
      admin_price_override: office && body.admin_price_override === true,
      requested_by: Number.isInteger(requestedBy) ? requestedBy : null,
    },
  };
}

function toExVat(amount, basis) {
  const value = Number(amount);
  if (basis === 'inc_vat') return Math.round((value / 1.2) * 100) / 100;
  return Math.round(value * 100) / 100;
}

function priceOfficeLines(lines, catalogue, { vatBasis, adminOverride = false } = {}) {
  const items = [];
  for (const line of lines) {
    if (line.unit_price == null && !line.catalogue_id) return { error: 'each line needs a price or a catalogue item' };
    if (line.unit_price != null) {
      const unitPrice = toExVat(line.unit_price, vatBasis);
      const extended = unitPrice * line.quantity;
      if (!adminOverride && (unitPrice > LIMITS.lineCeiling || extended > LIMITS.lineCeiling)) {
        return { error: 'a line is outside the AI price ceiling', reasons: ['quote_ceiling'] };
      }
      items.push({
        qty: line.quantity, kind: 'both', unit: line.unit || 'item', vat_code: 'standard',
        unit_price: unitPrice, description: line.description, catalogue_id: null,
      });
      continue;
    }
    const priced = priceLines([line], catalogue);
    if (priced.error) return priced;
    items.push(priced.items[0]);
  }
  return { items, reasons: [] };
}

function priceLines(lines, catalogue) {
  const byId = new Map((catalogue || []).map((item) => [String(item.id), item]));
  const items = [];
  const reasons = [];
  for (const line of lines) {
    if (!line.catalogue_id) {
      items.push({
        qty: line.quantity, kind: 'both', unit: line.unit || 'item', vat_code: 'standard',
        unit_price: 0, description: line.description, catalogue_id: null,
      });
      continue;
    }
    const cat = byId.get(String(line.catalogue_id));
    if (!cat) return { error: 'catalogue id is not in the live catalogue', reasons: ['no_line_items'] };
    let unitPrice = 0;
    let description = cat.description;
    if (measuredUnit(cat.unit)) description = `${cat.description} (measure on site)`;
    else if (countedUnit(cat.unit) && line.quantity_stated) unitPrice = Number(cat.unit_price) || 0;
    else if (countedUnit(cat.unit)) reasons.push('quantity_not_stated');
    else description = `${cat.description} (measure on site)`;
    if (unitPrice < 0 || unitPrice > LIMITS.lineCeiling || unitPrice * line.quantity > LIMITS.lineCeiling) {
      return { error: 'a line is outside the AI price ceiling', reasons: ['quote_ceiling'] };
    }
    items.push({
      qty: line.quantity, kind: cat.kind || 'both', unit: cat.unit, vat_code: cat.vat_code || 'standard',
      unit_price: unitPrice, description, catalogue_id: cat.id,
    });
  }
  return { items, reasons: [...new Set(reasons)] };
}

module.exports = {
  REASONS, LIMITS, validateEnquiry, validateQuote, priceLines, priceOfficeLines, toExVat, measuredUnit, countedUnit,
};
