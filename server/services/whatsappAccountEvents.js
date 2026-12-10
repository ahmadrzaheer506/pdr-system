/**
 * Early-warning webhooks from Meta about the WhatsApp Business account.
 *
 * Besides `messages`, Meta can POST account, template and phone-number events
 * to the same webhook URL. They are how a business learns that it has been
 * warned, that a template was paused for bad feedback, or that messaging is
 * about to be restricted - before the number stops working. Every event is
 * kept in the integration log; the ones that need a person tell the office
 * through the notification centre.
 *
 * Payload shapes follow Meta's webhook reference (account_update,
 * message_template_status_update, message_template_quality_update,
 * template_category_update, phone_number_quality_update, account_alerts).
 * Unknown fields or events are logged and never alert.
 */
const { logIntegrationEvent } = require('../models');
const { safeNotify, notifyOffice } = require('../notifications');

const ALERT_KIND = 'whatsapp_alert';
const MAX_ALERT_LENGTH = 480;

const TEMPLATE_PROBLEM_EVENTS = Object.freeze({
  REJECTED: 'was rejected by Meta',
  PAUSED: 'was paused by Meta after poor customer feedback',
  DISABLED: 'was disabled by Meta after poor customer feedback',
  FLAGGED: 'is getting poor customer feedback and may be disabled',
  ARCHIVED: 'was archived for inactivity and will be deleted in 28 days unless it is restored',
  PENDING_DELETION: 'is being deleted',
  DELETED: 'was deleted',
});

const RESTRICTION_LABELS = Object.freeze({
  RESTRICTED_BIZ_INITIATED_MESSAGING: 'the business cannot start conversations (quotes, invoices and follow-ups will not send)',
  RESTRICTED_CUSTOMER_INITIATED_MESSAGING: 'the business cannot reply to customers',
  RESTRICTED_ADD_PHONE_NUMBER_ACTION: 'no new phone numbers can be added',
  RESTRICTED_UTILITY_TEMPLATES: 'no new utility templates can be created',
});

function text(value) {
  return value == null ? '' : String(value).trim();
}

function upper(value) {
  return text(value).toUpperCase();
}

function templateName(value) {
  const name = text(value.message_template_name);
  return name ? `WhatsApp template "${name}"` : 'A WhatsApp template';
}

function unixDate(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n * 1000).toISOString().slice(0, 10);
}

const MANAGER_HINT = 'Open WhatsApp Manager to review it.';

function accountUpdateAlert(value) {
  const event = upper(value.event);
  if (event === 'ACCOUNT_VIOLATION') {
    const type = text(value.violation_info && value.violation_info.violation_type);
    return `Meta reported a policy violation on the WhatsApp account${type ? ` (${type})` : ''}. Repeated violations lead to messaging blocks. ${MANAGER_HINT}`;
  }
  if (event === 'ACCOUNT_RESTRICTION') {
    const list = Array.isArray(value.restriction_info) ? value.restriction_info : [];
    const parts = list.map((item) => {
      const type = upper(item && item.restriction_type);
      const label = RESTRICTION_LABELS[type] || type.toLowerCase().replace(/_/g, ' ');
      const until = unixDate(item && item.expiration);
      return until ? `${label} until ${until}` : label;
    }).filter(Boolean);
    return `Meta restricted the WhatsApp account${parts.length ? `: ${parts.join('; ')}` : ''}. ${MANAGER_HINT}`;
  }
  if (event === 'DISABLED_UPDATE') {
    const state = upper(value.ban_info && value.ban_info.waba_ban_state);
    const date = text(value.ban_info && value.ban_info.waba_ban_date);
    if (state === 'REINSTATE') return 'Meta reinstated the WhatsApp account. Messages can be sent again.';
    if (state === 'SCHEDULE_FOR_DISABLE') {
      return `Meta has scheduled the WhatsApp account to be disabled${date ? ` on ${date}` : ''}. Appeal in WhatsApp Manager now.`;
    }
    return `Meta disabled the WhatsApp account${date ? ` on ${date}` : ''}. Customers cannot be messaged until an appeal succeeds.`;
  }
  if (event === 'ACCOUNT_DELETED') return 'The WhatsApp Business account was deleted in Meta. WhatsApp messages will no longer arrive or send.';
  if (event === 'ACCOUNT_OFFBOARDED' || event === 'PARTNER_REMOVED') {
    return 'The WhatsApp Business account was disconnected from this app in Meta. WhatsApp messages may no longer arrive or send.';
  }
  return null;
}

function templateStatusAlert(value) {
  const problem = TEMPLATE_PROBLEM_EVENTS[upper(value.event)];
  if (!problem) return null;
  const reason = upper(value.reason);
  const extra = reason && reason !== 'NONE' ? ` Reason: ${reason.toLowerCase().replace(/_/g, ' ')}.` : '';
  return `${templateName(value)} ${problem}.${extra} Messages that use it will fail until this is fixed in WhatsApp Manager.`;
}

function templateQualityAlert(value) {
  const score = upper(value.new_quality_score);
  if (score !== 'YELLOW' && score !== 'RED') return null;
  const level = score === 'RED' ? 'low' : 'medium';
  return `${templateName(value)} dropped to ${level} quality (${score}). Customers are blocking or reporting it. Pause automatic follow-ups and review who receives it.`;
}

function templateCategoryAlert(value) {
  const pending = upper(value.correct_category);
  if (pending) {
    return `${templateName(value)} will be moved to the ${pending} category by Meta within 24 hours. This can change its cost and delivery limits.`;
  }
  const next = upper(value.new_category);
  const previous = upper(value.previous_category);
  if (!next || next === previous) return null;
  return `${templateName(value)} was moved by Meta${previous ? ` from ${previous}` : ''} to the ${next} category. This can change its cost and delivery limits.`;
}

function phoneQualityAlert(value) {
  const event = upper(value.event);
  if (event !== 'FLAGGED' && !event.includes('DOWNGRADE')) return null;
  const number = text(value.display_phone_number);
  const limit = text(value.max_daily_conversations_per_business || value.current_limit);
  const what = event === 'FLAGGED'
    ? 'was flagged for low quality'
    : `had its messaging limit lowered${limit ? ` to ${limit}` : ''}`;
  return `The WhatsApp business number${number ? ` ${number}` : ''} ${what}. Customers are blocking or reporting messages. Pause automatic follow-ups until quality recovers.`;
}

function accountAlertsAlert(value) {
  const info = value.alert_info && typeof value.alert_info === 'object' ? value.alert_info : {};
  const severity = upper(info.alert_severity);
  if (severity !== 'CRITICAL' && severity !== 'WARNING') return null;
  const description = text(info.alert_description) || upper(info.alert_type).toLowerCase().replace(/_/g, ' ');
  return `Meta WhatsApp alert (${severity.toLowerCase()}): ${description || 'see WhatsApp Manager'}`;
}

function accountReviewAlert(value) {
  if (upper(value.decision) !== 'REJECTED') return null;
  return `Meta rejected the WhatsApp Business account review. ${MANAGER_HINT}`;
}

const ALERT_BUILDERS = Object.freeze({
  account_update: accountUpdateAlert,
  message_template_status_update: templateStatusAlert,
  message_template_quality_update: templateQualityAlert,
  template_category_update: templateCategoryAlert,
  phone_number_quality_update: phoneQualityAlert,
  account_alerts: accountAlertsAlert,
  account_review_update: accountReviewAlert,
});

/**
 * @param {string} field webhook `change.field`
 * @param {object} value webhook `change.value`
 * @returns {{ event: string, alert: string|null }}
 */
/** True for the Meta webhook fields this module understands (own keys only: the name comes from the request). */
function isKnownField(field) {
  return typeof field === 'string' && Object.prototype.hasOwnProperty.call(ALERT_BUILDERS, field);
}

function describeAccountEvent(field, value) {
  const safe = value && typeof value === 'object' ? value : {};
  const name = text(safe.event || safe.decision || (safe.alert_info && safe.alert_info.alert_type) || safe.new_quality_score || 'update');
  const builder = isKnownField(field) ? ALERT_BUILDERS[field] : null;
  let alert = null;
  if (builder) {
    const built = builder(safe);
    alert = built ? built.slice(0, MAX_ALERT_LENGTH) : null;
  }
  return { event: `${field}.${name.toLowerCase()}`, alert };
}

/**
 * Log a non-message WhatsApp webhook change and alert the office when Meta
 * is warning about the account, a template or the number.
 *
 * Fields this module does not know (history sync, app state sync and so on)
 * were ignored before it existed and still are: they are noted in the server
 * log only, never stored, because their payloads can be large.
 * @param {string} field
 * @param {object} value
 * @returns {Promise<{ event: string, alerted: boolean }>}
 */
async function handleAccountChange(field, value) {
  const { event, alert } = describeAccountEvent(field, value);
  console.info('[whatsapp]', { event: 'account_webhook', field, name: event, alert: !!alert });
  if (!isKnownField(field)) return { event, alerted: false };
  await logIntegrationEvent('whatsapp', 'in', event, value && typeof value === 'object' ? value : null, 'ok');
  if (!alert) return { event, alerted: false };
  await safeNotify(() => notifyOffice({ kind: ALERT_KIND, message: alert }));
  return { event, alerted: true };
}

module.exports = {
  ALERT_KIND,
  describeAccountEvent,
  handleAccountChange,
};
