/**
 * Local Messages samples for live channels only (WhatsApp / Mailgun).
 *
 *   npm run seed:inbox
 */
require('../loadEnv');
const { initDb, sequelize } = require('../db');
const { seedConnectedInboxDemos } = require('../services/messageInboxDemo');

async function main() {
  await initDb();
  const { created, skipped } = await seedConnectedInboxDemos();
  if (created.length) {
    console.log(`Inserted ${created.length} sample chat(s):`);
    for (const row of created) {
      console.log(`  ${row.channel} #${row.id} ${row.name}`);
    }
  } else {
    console.log('No new sample chats (already present, or those channels are not live).');
  }
  console.log(`Skipped disconnected / simulated: ${skipped.join(', ')}`);
  await sequelize.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
