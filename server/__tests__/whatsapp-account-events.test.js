jest.mock('../models', () => ({
  logIntegrationEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../notifications', () => ({
  safeNotify: jest.fn(async (work) => {
    try {
      return await work();
    } catch (err) {
      return [];
    }
  }),
  notifyOffice: jest.fn().mockResolvedValue([]),
}));

const { logIntegrationEvent } = require('../models');
const { notifyOffice } = require('../notifications');
const { describeAccountEvent, handleAccountChange, ALERT_KIND } = require('../services/whatsappAccountEvents');

describe('describeAccountEvent (Meta webhook reference payloads)', () => {
  test('account violation names the violation type', () => {
    const { event, alert } = describeAccountEvent('account_update', {
      event: 'ACCOUNT_VIOLATION',
      violation_info: { violation_type: 'ADULT' },
    });
    expect(event).toBe('account_update.account_violation');
    expect(alert).toMatch(/policy violation/i);
    expect(alert).toMatch(/ADULT/);
  });

  test('account restriction explains what is blocked and until when', () => {
    const { alert } = describeAccountEvent('account_update', {
      event: 'ACCOUNT_RESTRICTION',
      restriction_info: [
        { restriction_type: 'RESTRICTED_BIZ_INITIATED_MESSAGING', expiration: 1641330498 },
        { restriction_type: 'RESTRICTED_ADD_PHONE_NUMBER_ACTION' },
      ],
    });
    expect(alert).toMatch(/restricted the WhatsApp account/i);
    expect(alert).toMatch(/cannot start conversations/);
    expect(alert).toMatch(/until 2022-01-04/);
    expect(alert).toMatch(/no new phone numbers/);
  });

  test('disabled, scheduled-for-disable and reinstated are all reported', () => {
    expect(describeAccountEvent('account_update', {
      event: 'DISABLED_UPDATE', ban_info: { waba_ban_state: 'DISABLE', waba_ban_date: 'April 17, 2025' },
    }).alert).toMatch(/disabled the WhatsApp account on April 17, 2025/);
    expect(describeAccountEvent('account_update', {
      event: 'DISABLED_UPDATE', ban_info: { waba_ban_state: 'SCHEDULE_FOR_DISABLE', waba_ban_date: 'April 17, 2025' },
    }).alert).toMatch(/scheduled the WhatsApp account to be disabled on April 17, 2025/);
    expect(describeAccountEvent('account_update', {
      event: 'DISABLED_UPDATE', ban_info: { waba_ban_state: 'REINSTATE' },
    }).alert).toMatch(/reinstated/);
  });

  test('routine account events do not alert', () => {
    for (const event of ['PARTNER_ADDED', 'AD_ACCOUNT_LINKED', 'VOLUME_BASED_PRICING_TIER_UPDATE', 'BUSINESS_PRIMARY_LOCATION_COUNTRY_UPDATE', 'ACCOUNT_RECONNECTED']) {
      expect(describeAccountEvent('account_update', { event }).alert).toBeNull();
    }
  });

  test('template problems alert; approvals and reinstatements do not', () => {
    const base = { message_template_name: 'quote_followup', message_template_language: 'en', reason: 'NONE' };
    for (const event of ['REJECTED', 'PAUSED', 'DISABLED', 'FLAGGED', 'ARCHIVED', 'PENDING_DELETION', 'DELETED']) {
      const { alert } = describeAccountEvent('message_template_status_update', { ...base, event });
      expect(alert).toMatch(/"quote_followup"/);
    }
    for (const event of ['APPROVED', 'REINSTATED', 'PENDING', 'UNARCHIVED', 'IN_APPEAL']) {
      expect(describeAccountEvent('message_template_status_update', { ...base, event }).alert).toBeNull();
    }
  });

  test('a rejected template includes Meta\'s reason', () => {
    const { event, alert } = describeAccountEvent('message_template_status_update', {
      event: 'REJECTED', message_template_name: 'quote_followup', reason: 'INCORRECT_CATEGORY',
    });
    expect(event).toBe('message_template_status_update.rejected');
    expect(alert).toMatch(/was rejected by Meta/);
    expect(alert).toMatch(/incorrect category/);
  });

  test('template quality alerts only when it drops to yellow or red', () => {
    const base = { message_template_name: 'quote_followup', previous_quality_score: 'GREEN' };
    expect(describeAccountEvent('message_template_quality_update', { ...base, new_quality_score: 'YELLOW' }).alert)
      .toMatch(/medium quality \(YELLOW\)/);
    expect(describeAccountEvent('message_template_quality_update', { ...base, new_quality_score: 'RED' }).alert)
      .toMatch(/low quality \(RED\)/);
    expect(describeAccountEvent('message_template_quality_update', { ...base, new_quality_score: 'GREEN' }).alert).toBeNull();
    expect(describeAccountEvent('message_template_quality_update', { ...base, new_quality_score: 'UNKNOWN' }).alert).toBeNull();
  });

  test('template category changes are reported, both announced and completed', () => {
    expect(describeAccountEvent('template_category_update', {
      message_template_name: 'quote_followup', new_category: 'UTILITY', correct_category: 'MARKETING',
    }).alert).toMatch(/will be moved to the MARKETING category/);
    expect(describeAccountEvent('template_category_update', {
      message_template_name: 'quote_followup', previous_category: 'UTILITY', new_category: 'MARKETING',
    }).alert).toMatch(/from UTILITY to the MARKETING category/);
  });

  test('phone number events alert on a flag or downgrade, not on an upgrade', () => {
    expect(describeAccountEvent('phone_number_quality_update', {
      display_phone_number: '15550783881', event: 'FLAGGED', current_limit: 'TIER_1K',
    }).alert).toMatch(/15550783881 was flagged for low quality/);
    expect(describeAccountEvent('phone_number_quality_update', {
      display_phone_number: '15550783881', event: 'DOWNGRADE', max_daily_conversations_per_business: 'TIER_250',
    }).alert).toMatch(/limit lowered to TIER_250/);
    expect(describeAccountEvent('phone_number_quality_update', {
      display_phone_number: '15550783881', event: 'THROUGHPUT_UPGRADE', current_limit: 'TIER_UNLIMITED',
    }).alert).toBeNull();
    expect(describeAccountEvent('phone_number_quality_update', { event: 'ONBOARDING' }).alert).toBeNull();
  });

  test('account alerts pass on warnings and critical notices only', () => {
    const info = {
      alert_status: 'ACTIVE',
      alert_type: 'INCREASED_CAPABILITIES_ELIGIBILITY_DEFERRED',
      alert_description: 'Limits cannot be increased for your business.',
    };
    expect(describeAccountEvent('account_alerts', { entity_type: 'BUSINESS', alert_info: { ...info, alert_severity: 'WARNING' } }).alert)
      .toBe('Meta WhatsApp alert (warning): Limits cannot be increased for your business.');
    expect(describeAccountEvent('account_alerts', { alert_info: { ...info, alert_severity: 'CRITICAL' } }).alert)
      .toMatch(/\(critical\)/);
    expect(describeAccountEvent('account_alerts', { alert_info: { ...info, alert_severity: 'INFORMATIONAL' } }).alert).toBeNull();
  });

  test('unknown fields and malformed values never alert or throw', () => {
    expect(describeAccountEvent('security', { event: 'PIN_CHANGED' })).toEqual({ event: 'security.pin_changed', alert: null });
    expect(describeAccountEvent('account_update', null)).toEqual({ event: 'account_update.update', alert: null });
    expect(describeAccountEvent('account_update', { event: 'ACCOUNT_RESTRICTION', restriction_info: 'oops' }).alert)
      .toMatch(/restricted the WhatsApp account/);
    expect(describeAccountEvent('message_template_status_update', { event: 'PAUSED' }).alert)
      .toMatch(/^A WhatsApp template was paused/);
  });

  test('alerts are capped so a long Meta description cannot overflow a notification', () => {
    const { alert } = describeAccountEvent('account_alerts', {
      alert_info: { alert_severity: 'CRITICAL', alert_description: 'x'.repeat(2000) },
    });
    expect(alert.length).toBeLessThanOrEqual(480);
  });
});

describe('handleAccountChange', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    console.info.mockRestore();
  });

  test('logs the event and tells the office about a violation', async () => {
    const value = { event: 'ACCOUNT_VIOLATION', violation_info: { violation_type: 'SPAM' } };
    const result = await handleAccountChange('account_update', value);
    expect(result).toEqual({ event: 'account_update.account_violation', alerted: true });
    expect(logIntegrationEvent).toHaveBeenCalledWith('whatsapp', 'in', 'account_update.account_violation', value, 'ok');
    expect(notifyOffice).toHaveBeenCalledWith({
      kind: ALERT_KIND,
      message: expect.stringMatching(/policy violation.*SPAM/),
    });
  });

  test('logs a routine event without notifying anyone', async () => {
    const value = { event: 'APPROVED', message_template_name: 'quote_sent' };
    const result = await handleAccountChange('message_template_status_update', value);
    expect(result).toEqual({ event: 'message_template_status_update.approved', alerted: false });
    expect(logIntegrationEvent).toHaveBeenCalledTimes(1);
    expect(notifyOffice).not.toHaveBeenCalled();
  });

  test('fields this module does not know are noted in the server log only, never stored or alerted', async () => {
    const big = { history: [{ threads: new Array(500).fill({ id: 'x' }) }] };
    await expect(handleAccountChange('history', big)).resolves.toEqual({ event: 'history.update', alerted: false });
    await expect(handleAccountChange('smb_app_state_sync', { state_sync: [] }))
      .resolves.toEqual({ event: 'smb_app_state_sync.update', alerted: false });
    expect(logIntegrationEvent).not.toHaveBeenCalled();
    expect(notifyOffice).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledTimes(2);
  });

  test('a field named after a JavaScript built-in is treated as unknown, not looked up', async () => {
    for (const field of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      expect(describeAccountEvent(field, { event: 'DISABLED_UPDATE' })).toEqual({
        event: `${field}.disabled_update`,
        alert: null,
      });
      await expect(handleAccountChange(field, { event: 'DISABLED_UPDATE' })).resolves.toMatchObject({ alerted: false });
    }
    expect(logIntegrationEvent).not.toHaveBeenCalled();
    expect(notifyOffice).not.toHaveBeenCalled();
  });

  test('a notification failure does not fail the webhook', async () => {
    notifyOffice.mockRejectedValueOnce(new Error('db down'));
    await expect(handleAccountChange('account_update', { event: 'ACCOUNT_DELETED' }))
      .resolves.toEqual({ event: 'account_update.account_deleted', alerted: true });
  });
});
