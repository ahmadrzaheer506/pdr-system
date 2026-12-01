'use strict';

/**
 * WhatsApp chats land in a dedicated inbox. Office converts a thread to a
 * lead when it is a real enquiry — staff and supplier numbers stay off Lead Inbox.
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
];

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('whatsapp_threads', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      phone: { type: Sequelize.TEXT, allowNull: false, unique: true },
      display_phone: { type: Sequelize.TEXT, allowNull: false },
      display_name: { type: Sequelize.TEXT, allowNull: false },
      status: { type: Sequelize.TEXT, allowNull: false, defaultValue: 'pending' },
      matched_customer_id: { type: Sequelize.INTEGER, allowNull: true },
      customer_id: { type: Sequelize.INTEGER, allowNull: true },
      lead_id: { type: Sequelize.INTEGER, allowNull: true },
      last_message_at: { type: Sequelize.DATE, allowNull: true },
      last_preview: { type: Sequelize.TEXT, allowNull: true },
      unread_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.sequelize.query(
      `ALTER TABLE whatsapp_threads ADD CONSTRAINT whatsapp_threads_status_check
       CHECK (status IN ('pending', 'converted', 'ignored'))`,
    );

    await queryInterface.createTable('whatsapp_messages', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      thread_id: { type: Sequelize.INTEGER, allowNull: false },
      direction: { type: Sequelize.TEXT, allowNull: false },
      body: { type: Sequelize.TEXT, allowNull: false },
      meta: { type: Sequelize.JSONB, allowNull: false, defaultValue: {} },
      status: { type: Sequelize.TEXT, allowNull: false, defaultValue: 'received' },
      user_id: { type: Sequelize.INTEGER, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('whatsapp_messages', ['thread_id', 'created_at'], {
      name: 'whatsapp_messages_thread_created',
    });

    await queryInterface.sequelize.query(
      'ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check',
    );
    const list = NOTIFICATION_KINDS.map((k) => `'${k}'`).join(', ');
    await queryInterface.sequelize.query(
      `ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${list}))`,
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `DELETE FROM notifications WHERE kind = 'whatsapp_message'`,
    );
    await queryInterface.sequelize.query(
      'ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check',
    );
    const previous = NOTIFICATION_KINDS.filter((k) => k !== 'whatsapp_message').map((k) => `'${k}'`).join(', ');
    await queryInterface.sequelize.query(
      `ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${previous}))`,
    );
    await queryInterface.dropTable('whatsapp_messages');
    await queryInterface.dropTable('whatsapp_threads');
  },
};
