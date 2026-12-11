'use strict';

/**
 * Job Chat in-app notifications for office and assigned crew.
 */
const KINDS = [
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
];

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      'ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check',
    );
    const list = KINDS.map((k) => `'${k}'`).join(', ');
    await queryInterface.sequelize.query(
      `ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${list}))`,
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `DELETE FROM notifications WHERE kind = 'job_chat'`,
    );
    await queryInterface.sequelize.query(
      'ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check',
    );
    const previous = KINDS.filter((k) => k !== 'job_chat').map((k) => `'${k}'`).join(', ');
    await queryInterface.sequelize.query(
      `ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${previous}))`,
    );
  },
};
