'use strict';

const {
  parsePreferences, wantsInApp, wantsEmail, kindsForRole, emptyPrefs, catalog,
} = require('../notificationPrefs');

describe('notificationPrefs (requirement 13.2)', () => {
  test('missing keys are off except assigned site visits for staff', () => {
    expect(wantsInApp({}, 'new_enquiry')).toBe(false);
    expect(wantsInApp({ in_app: { new_enquiry: false } }, 'new_enquiry')).toBe(false);
    expect(wantsInApp({}, 'visit_booked', 'STAFF')).toBe(true);
    expect(wantsInApp({ in_app: { visit_booked: false } }, 'visit_booked', 'STAFF')).toBe(false);
    expect(wantsInApp({}, 'visit_booked', 'OFFICE')).toBe(false);
    expect(wantsInApp({}, 'team_chat', 'STAFF')).toBe(true);
    expect(wantsInApp({}, 'team_chat', 'OFFICE')).toBe(true);
    expect(wantsInApp({}, 'job_chat', 'STAFF')).toBe(true);
    expect(wantsInApp({}, 'job_chat', 'OFFICE')).toBe(true);
    expect(wantsInApp({}, 'job_update', 'STAFF')).toBe(true);
    expect(wantsInApp({}, 'job_update', 'OFFICE')).toBe(true);
    expect(wantsInApp({ in_app: { job_update: false } }, 'job_update', 'STAFF')).toBe(false);
    expect(wantsInApp({}, 'whatsapp_message', 'OFFICE')).toBe(true);
    expect(wantsInApp({}, 'whatsapp_message', 'STAFF')).toBe(false);
    expect(wantsInApp({ in_app: { team_chat: false } }, 'team_chat', 'STAFF')).toBe(false);
    expect(wantsEmail({ email: { crew_added: true } }, 'crew_added', 'OFFICE')).toBe(false);
    expect(wantsEmail({ email: { crew_added: true } }, 'crew_added', 'STAFF')).toBe(true);
  });

  test('WhatsApp account warnings are on by default for office and never offered to staff', () => {
    expect(wantsInApp({}, 'whatsapp_alert', 'OFFICE')).toBe(true);
    expect(wantsInApp({}, 'whatsapp_alert', 'ADMIN')).toBe(true);
    expect(wantsInApp(null, 'whatsapp_alert', 'ADMIN')).toBe(true);
    expect(wantsInApp({ in_app: { whatsapp_alert: false } }, 'whatsapp_alert', 'ADMIN')).toBe(false);
    expect(wantsInApp({}, 'whatsapp_alert', 'STAFF')).toBe(false);
    expect(kindsForRole('OFFICE')).toContain('whatsapp_alert');
    expect(kindsForRole('STAFF')).not.toContain('whatsapp_alert');
    expect(emptyPrefs('OFFICE').in_app.whatsapp_alert).toBe(true);
    expect(parsePreferences({ in_app: { whatsapp_alert: false } }, 'OFFICE').value.in_app.whatsapp_alert).toBe(false);
    expect(parsePreferences({ in_app: { new_enquiry: true } }, 'OFFICE').value.in_app.whatsapp_alert).toBe(true);
    expect(parsePreferences({ in_app: { whatsapp_alert: true } }, 'STAFF').error).toMatch(/Unknown in-app/);
  });

  test('office cannot store email flags', () => {
    const bad = parsePreferences({ email: { crew_added: true } }, 'OFFICE');
    expect(bad.error).toMatch(/field staff/i);
    const ok = parsePreferences({ in_app: { new_enquiry: true } }, 'ADMIN');
    expect(ok.value.in_app.new_enquiry).toBe(true);
    expect(ok.value.email).toEqual({});
  });

  test('rejects unknown kinds', () => {
    expect(parsePreferences({ in_app: { banana: true } }, 'STAFF').error).toMatch(/Unknown in-app/);
    expect(parsePreferences({ email: { new_enquiry: true } }, 'STAFF').error).toMatch(/Unknown email/);
  });

  test('staff kinds include crew email; office kinds do not', () => {
    expect(kindsForRole('STAFF')).toEqual(expect.arrayContaining(['crew_added', 'holiday_approved', 'visit_booked', 'team_chat', 'job_chat', 'job_update']));
    expect(kindsForRole('OFFICE')).toEqual(expect.arrayContaining(['new_enquiry', 'holiday_submitted', 'team_chat', 'whatsapp_message', 'job_chat', 'job_update']));
    expect(emptyPrefs('STAFF').email).toEqual({ crew_added: false, crew_removed: false });
    expect(emptyPrefs('STAFF').in_app.visit_booked).toBe(true);
    expect(emptyPrefs('STAFF').in_app.team_chat).toBe(true);
    expect(emptyPrefs('STAFF').in_app.crew_added).toBe(false);
    expect(catalog('OFFICE', { new_enquiry: 'New enquiry' }).find((k) => k.id === 'new_enquiry').email).toBe(false);
    expect(catalog('STAFF', { crew_added: 'Assigned' }).find((k) => k.id === 'crew_added').email).toBe(true);
  });
});
