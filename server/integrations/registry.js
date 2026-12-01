const { IntegrationEvent } = require('../models');
const { plain } = require('../db');
const whatsapp = require('./whatsapp');
const email = require('./email');
const meta = require('./meta');
const gcal = require('./gcal');
const quickbooks = require('./quickbooks');
const ai = require('./ai');

function websiteStatus() {
  const secret = String(process.env.WEBSITE_ENQUIRY_SECRET || '').trim();
  const configured = !!(secret && secret !== 'change-me');
  const base = process.env.APP_URL || 'http://localhost:4000';
  return {
    id: 'website',
    name: 'Website enquiry form',
    configured,
    connected: configured,
    mode: configured ? 'live' : 'simulated',
    env_needed: ['WEBSITE_ENQUIRY_SECRET'],
    webhook_url: configured ? `${base}/api/webhooks/website` : null,
    detail: configured
      ? 'Live - landing-page enquiries create inbox leads; photos upload as files (not URLs).'
      : 'Add WEBSITE_ENQUIRY_SECRET so the public contact form can post into the inbox.',
  };
}

function telephonyStatus() {
  const configured = !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);
  return {
    id: 'telephony',
    name: 'Phone & SMS capture (Twilio - optional)',
    configured,
    connected: configured,
    mode: configured ? 'live' : 'simulated',
    env_needed: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_NUMBER'],
    webhook_url: `${process.env.APP_URL || 'http://localhost:4000'}/api/webhooks/twilio/voice (+ /sms)`,
    detail: configured
      ? 'Live - calls/SMS to the tracked number create leads automatically'
      : 'Optional. Until connected, phone enquiries are logged with the one-tap "Log enquiry" button.',
  };
}

async function all(userId) {
  return [
    await gcal.status(userId),
    await quickbooks.status(),
    email.status(),
    whatsapp.status(),
    ai.status(),
    meta.status(),
    websiteStatus(),
    telephonyStatus(),
  ];
}

/** Messages-screen mapping: conversation channel → integration card. */
const INBOX_CHANNEL_INTEGRATION = Object.freeze({
  whatsapp: 'whatsapp',
  facebook: 'facebook',
  sms: 'telephony',
  email: 'email',
});

const INBOX_CHANNEL_NAMES = Object.freeze({
  whatsapp: 'WhatsApp',
  facebook: 'Facebook',
  sms: 'SMS',
  email: 'Email',
});

async function inboxConnections(userId) {
  const rows = await all(userId);
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  const out = {};
  for (const [channel, integrationId] of Object.entries(INBOX_CHANNEL_INTEGRATION)) {
    const row = byId[integrationId] || {};
    out[channel] = {
      connected: !!row.connected,
      mode: row.mode || 'simulated',
      name: INBOX_CHANNEL_NAMES[channel],
      detail: row.detail || '',
    };
  }
  return out;
}

async function recentEvents(limit = 50) {
  const rows = await IntegrationEvent.findAll({ order: [['id', 'DESC']], limit });
  return plain(rows);
}

module.exports = { all, recentEvents, inboxConnections, INBOX_CHANNEL_INTEGRATION };
