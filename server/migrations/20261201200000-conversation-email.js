'use strict';

/**
 * Messages inbox also holds inbound Mailgun email (same convert-to-lead flow).
 */
const CHANNELS = ['whatsapp', 'facebook', 'sms', 'email'];

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      'ALTER TABLE whatsapp_threads DROP CONSTRAINT IF EXISTS whatsapp_threads_channel_check',
    );
    const list = CHANNELS.map((k) => `'${k}'`).join(', ');
    await queryInterface.sequelize.query(
      `ALTER TABLE whatsapp_threads ADD CONSTRAINT whatsapp_threads_channel_check CHECK (channel IN (${list}))`,
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      'ALTER TABLE whatsapp_threads DROP CONSTRAINT IF EXISTS whatsapp_threads_channel_check',
    );
    await queryInterface.sequelize.query(
      "ALTER TABLE whatsapp_threads ADD CONSTRAINT whatsapp_threads_channel_check CHECK (channel IN ('whatsapp', 'facebook', 'sms'))",
    );
  },
};
