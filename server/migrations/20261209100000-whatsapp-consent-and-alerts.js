'use strict';

/**
 * WhatsApp account safety (Meta Business Messaging Policy):
 *  - `whatsapp_consents` remembers, per WhatsApp number, whether the person
 *    agreed to WhatsApp messages or asked us to stop.
 *  - `whatsapp_alert` lets the office be told in-app when Meta warns about
 *    the account, a template or the number.
 *
 * The notification kind list is a superset of the previous one, so every row
 * that passes the current constraint also passes the new one.
 */
const NOTIFICATION_KINDS = [
  'crew_added',
  'crew_removed',
  'new_enquiry',
  'quote_accepted',
  'visit_booked',
  'invoice_overdue',
  'task_reminder',
  'holiday_submitted',
  'holiday_approved',
  'holiday_declined',
  'team_chat',
  'whatsapp_message',
  'job_chat',
  'whatsapp_alert',
];

function kindList(kinds) {
  return kinds.map((k) => `'${k}'`).join(', ');
}

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('whatsapp_consents', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      phone: { type: Sequelize.TEXT, allowNull: false, unique: true },
      status: { type: Sequelize.TEXT, allowNull: false },
      source: { type: Sequelize.TEXT, allowNull: false, defaultValue: 'office' },
      user_id: { type: Sequelize.INTEGER, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.sequelize.query(
      `ALTER TABLE whatsapp_consents ADD CONSTRAINT whatsapp_consents_status_check
       CHECK (status IN ('opted_in', 'opted_out'))`,
    );
    await queryInterface.sequelize.query(
      `ALTER TABLE whatsapp_consents ADD CONSTRAINT whatsapp_consents_source_check
       CHECK (source IN ('keyword', 'office', 'website'))`,
    );

    await queryInterface.sequelize.query(
      'ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check',
    );
    await queryInterface.sequelize.query(
      `ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${kindList(NOTIFICATION_KINDS)}))`,
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `DELETE FROM notifications WHERE kind = 'whatsapp_alert'`,
    );
    await queryInterface.sequelize.query(
      'ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check',
    );
    const previous = NOTIFICATION_KINDS.filter((k) => k !== 'whatsapp_alert');
    await queryInterface.sequelize.query(
      `ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${kindList(previous)}))`,
    );
    await queryInterface.dropTable('whatsapp_consents');
  },
};
