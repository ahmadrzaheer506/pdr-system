'use strict';

/**
 * Shared conversation inbox for WhatsApp, Facebook Messenger, and SMS (Twilio).
 */
const CHANNELS = ['whatsapp', 'facebook', 'sms'];

module.exports = {
  async up(queryInterface, Sequelize) {
    const cols = await queryInterface.describeTable('whatsapp_threads');
    if (!cols.channel) {
      await queryInterface.addColumn('whatsapp_threads', 'channel', {
        type: Sequelize.TEXT,
        allowNull: false,
        defaultValue: 'whatsapp',
      });
    }
    await queryInterface.sequelize.query(
      'ALTER TABLE whatsapp_threads DROP CONSTRAINT IF EXISTS whatsapp_threads_phone_key',
    );
    await queryInterface.sequelize.query(
      'DROP INDEX IF EXISTS whatsapp_threads_phone_key',
    );
    await queryInterface.sequelize.query(
      'ALTER TABLE whatsapp_threads DROP CONSTRAINT IF EXISTS whatsapp_threads_channel_check',
    );
    const list = CHANNELS.map((k) => `'${k}'`).join(', ');
    await queryInterface.sequelize.query(
      `ALTER TABLE whatsapp_threads ADD CONSTRAINT whatsapp_threads_channel_check CHECK (channel IN (${list}))`,
    );
    await queryInterface.sequelize.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_threads_channel_phone ON whatsapp_threads (channel, phone)',
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      'DROP INDEX IF EXISTS whatsapp_threads_channel_phone',
    );
    await queryInterface.sequelize.query(
      'ALTER TABLE whatsapp_threads DROP CONSTRAINT IF EXISTS whatsapp_threads_channel_check',
    );
    const cols = await queryInterface.describeTable('whatsapp_threads');
    if (cols.channel) await queryInterface.removeColumn('whatsapp_threads', 'channel');
    await queryInterface.sequelize.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_threads_phone_key ON whatsapp_threads (phone)',
    );
  },
};
