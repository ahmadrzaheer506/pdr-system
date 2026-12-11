'use strict';

jest.mock('../db', () => ({
  getSetting: jest.fn(async () => 'shadow'),
  setSetting: jest.fn(),
  nextRef: jest.fn(async () => 'L-9000'),
  plain: (row) => row,
}));
jest.mock('../models', () => ({
  User: { findOne: jest.fn(), findByPk: jest.fn(), findAll: jest.fn(async () => []) },
  Customer: { create: jest.fn(), findByPk: jest.fn() },
  CustomerSite: { findAll: jest.fn(async () => []), create: jest.fn(), findOne: jest.fn(), findByPk: jest.fn(), destroy: jest.fn() },
  CustomerPhone: {},
  CustomerEmail: {},
  Lead: { findOne: jest.fn(), count: jest.fn(), create: jest.fn(), findAll: jest.fn(), findByPk: jest.fn() },
  Quote: { findOne: jest.fn(), findAll: jest.fn(), create: jest.fn() },
  Job: { findOne: jest.fn() },
}));
jest.mock('../services/messenger', () => ({ matchCustomer: jest.fn(async () => null) }));
jest.mock('../services/pipeline', () => ({ logActivity: jest.fn() }));
jest.mock('../customerContacts', () => ({ parseContactInput: jest.fn(() => ({})), saveContactLists: jest.fn() }));
jest.mock('../catalogue', () => ({ listItems: jest.fn(async () => []) }));
jest.mock('../notifications', () => ({ safeNotify: jest.fn(), notifyOffice: jest.fn() }));
jest.mock('../services/quoteCreate', () => ({ createDraftQuote: jest.fn() }));
jest.mock('../geocode', () => ({ geocodeAddress: jest.fn(async () => ({ lat: 53.4, lng: -2.1 })) }));

const { getSetting } = require('../db');
const { Lead, Customer, CustomerSite, Quote, User } = require('../models');
const { geocodeAddress } = require('../geocode');
const { createDraftQuote } = require('../services/quoteCreate');
const { priceLines, priceOfficeLines, validateEnquiry, validateQuote } = require('../services/aiEnquiryValidate');
const { createEnquiry, createQuote } = require('../services/aiEnquiry');

const CATALOGUE = [
  { id: 'velux', description: 'Supply & fit Velux window', unit: 'each', unit_price: 640, vat_code: 'standard', kind: 'both' },
  { id: 'slate', description: 'Supply & fit natural slate', unit: 'm²', unit_price: 68, vat_code: 'standard', kind: 'materials' },
];

test('shadow mode writes nothing', async () => {
  getSetting.mockResolvedValue('shadow');
  const result = await createEnquiry({
    source_key: 'thread:1',
    source: 'whatsapp',
    name: 'Helen',
    phone: '07700900123',
    summary: 'Reslate the roof',
  });
  expect(result.status).toBe(409);
  expect(Lead.create).not.toHaveBeenCalled();
});

test('unknown fields and prices from the message are rejected', () => {
  expect(validateEnquiry({ source_key: 'a', source: 'whatsapp', phone: '07700900123', status: 'WON' }).error).toMatch(/unknown field/);
  expect(validateQuote({
    source_key: 'q',
    lead_id: 1,
    title: 'Roof',
    lines: [{ description: 'Skip', catalogue_id: 'skip', quantity: 1, quantity_stated: true, unit_price: 99999 }],
  }).error).toMatch(/unknown field/);
});

test('catalogue prices are used only for counted items with a stated quantity', () => {
  const counted = priceLines([{ description: 'Velux', catalogue_id: 'velux', quantity: 2, quantity_stated: true }], CATALOGUE);
  expect(counted.items[0].unit_price).toBe(640);
  const measured = priceLines([{ description: 'Slate', catalogue_id: 'slate', quantity: 10, quantity_stated: true }], CATALOGUE);
  expect(measured.items[0].unit_price).toBe(0);
  expect(measured.items[0].description).toMatch(/measure on site/);
  const unstated = priceLines([{ description: 'Velux', catalogue_id: 'velux', quantity: 1, quantity_stated: false }], CATALOGUE);
  expect(unstated.items[0].unit_price).toBe(0);
  expect(unstated.reasons).toContain('quantity_not_stated');
});

test('an address that does not geocode does not become a draft quote', async () => {
  getSetting.mockResolvedValue('on');
  geocodeAddress.mockResolvedValue(null);
  const update = jest.fn();
  Lead.findByPk.mockResolvedValue({
    id: 4, customer_id: 2, site_id: 8, ref: 'L-4', manual_action_reasons: [], update,
  });
  Quote.findOne.mockResolvedValue(null);
  CustomerSite.findByPk.mockResolvedValue({ address: '20 Ventnor Rd', postcode: 'SK3 8AB' });
  const catalogue = require('../catalogue');
  catalogue.listItems.mockResolvedValue(CATALOGUE);
  const result = await createQuote({
    source_key: 'quote:1',
    lead_id: 4,
    title: '20 Ventnor Rd',
    lines: [{ description: 'Velux', catalogue_id: 'velux', quantity: 1, quantity_stated: true }],
  });
  expect(result.status).toBe(422);
  expect(result.body.reasons).toContain('location_unclear');
  expect(createDraftQuote).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalled();
  geocodeAddress.mockResolvedValue({ lat: 53.4, lng: -2.1 });
  getSetting.mockResolvedValue('shadow');
});

test('a confirmed office write is allowed while WhatsApp stays in shadow', async () => {
  getSetting.mockResolvedValue('shadow');
  Lead.findOne.mockResolvedValue(null);
  Lead.count.mockResolvedValue(0);
  User.findByPk.mockResolvedValue({ id: 3, active: true, role: 'OFFICE' });
  Customer.create.mockResolvedValue({ id: 20 });
  Lead.create.mockResolvedValue({ id: 21, ref: 'L-21' });
  const result = await createEnquiry({
    source_key: 'mcp:office',
    source: 'mcp',
    requested_by: 3,
    name: 'Mrs Patel',
    phone: '07700900123',
    address_line: '12 High Street',
    postcode: 'SK3 8AB',
    summary: 'Re-slate the roof',
  });
  expect(result.status).toBe(200);
  expect(result.body.lead_id).toBe(21);
  expect(Customer.create).toHaveBeenCalled();
  getSetting.mockResolvedValue('off');
  const blocked = await createEnquiry({
    source_key: 'mcp:off',
    source: 'mcp',
    requested_by: 3,
    phone: '07700900123',
    summary: 'Re-slate the roof',
  });
  expect(blocked.status).toBe(409);
  getSetting.mockResolvedValue('shadow');
});

test('an office price is stored ex VAT and a customer message cannot set one', () => {
  const office = validateQuote({
    source_key: 'q',
    lead_id: 4,
    title: 'Roof',
    price_source: 'office',
    vat_basis: 'inc_vat',
    requested_by: 1,
    lines: [{ description: 'Roof repair', quantity: 1, unit_price: 2400 }],
  });
  expect(office.error).toBeUndefined();
  const priced = priceOfficeLines(office.value.lines, CATALOGUE, { vatBasis: 'inc_vat' });
  expect(priced.items[0].unit_price).toBe(2000);
  const tooHigh = priceOfficeLines(
    [{ description: 'Roof', quantity: 1, unit_price: 15000, quantity_stated: true }],
    CATALOGUE,
    { vatBasis: 'ex_vat' },
  );
  expect(tooHigh.error).toMatch(/ceiling/);
  const admin = priceOfficeLines(
    [{ description: 'Roof', quantity: 1, unit_price: 15000, quantity_stated: true }],
    CATALOGUE,
    { vatBasis: 'ex_vat', adminOverride: true },
  );
  expect(admin.items[0].unit_price).toBe(15000);
  expect(validateQuote({
    source_key: 'q',
    lead_id: 4,
    title: 'Roof',
    price_source: 'office',
    requested_by: 1,
    lines: [{ description: 'Roof repair', quantity: 1, unit_price: 2000 }],
  }).error).toMatch(/plus VAT or including VAT/);
});

test('an office draft quote is attributed to the confirming person', async () => {
  getSetting.mockResolvedValue('shadow');
  User.findByPk.mockResolvedValue({ id: 3, active: true, role: 'OFFICE' });
  Lead.findByPk.mockResolvedValue({ id: 4, customer_id: 2, site_id: null, ref: 'L-4', manual_action_reasons: [] });
  Quote.findOne.mockResolvedValue(null);
  const catalogue = require('../catalogue');
  catalogue.listItems.mockResolvedValue(CATALOGUE);
  createDraftQuote.mockResolvedValue({ status: 201, body: { id: 11, ref: 'Q-11' } });
  const result = await createQuote({
    source_key: 'mcp:quote',
    lead_id: 4,
    title: '12 High Street',
    price_source: 'office',
    vat_basis: 'inc_vat',
    requested_by: 3,
    lines: [{ description: 'Roof repair', quantity: 1, unit_price: 2400 }],
  });
  expect(result.status).toBe(201);
  expect(createDraftQuote).toHaveBeenCalledWith(expect.objectContaining({
    userId: 3,
    forced: expect.objectContaining({ ai_created: true, maxTotal: 50000 }),
  }));
  expect(createDraftQuote.mock.calls.at(-1)[0].body.items[0].unit_price).toBe(2000);
});

test('a quote over the line ceiling is refused', () => {
  const huge = [{ id: 'skip', description: 'Skip', unit: 'each', unit_price: 9000, vat_code: 'standard', kind: 'materials' }];
  const result = priceLines([{ description: 'Skip', catalogue_id: 'skip', quantity: 2, quantity_stated: true }], huge);
  expect(result.error).toMatch(/ceiling/);
});
