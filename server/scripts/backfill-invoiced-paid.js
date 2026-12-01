/**
 * One-off: Invoiced / Paid leads that never got an invoice (or payment).
 *
 *   node server/scripts/backfill-invoiced-paid.js --dry-run
 *   node server/scripts/backfill-invoiced-paid.js
 */
require('../loadEnv');
const { initDb, sequelize } = require('../db');
const { backfillAll } = require('../backfillInvoicedPaid');

const DRY = process.argv.includes('--dry-run');

function summarise(results) {
  const counts = { create_job: 0, create_invoice: 0, record_payment: 0, job_status: 0, skipped: 0, error: 0 };
  for (const row of results) {
    if (row.skipped) counts.skipped += 1;
    for (const action of row.actions || []) {
      if (counts[action.kind] != null) counts[action.kind] += 1;
    }
  }
  return counts;
}

async function main() {
  await initDb();
  const { count, results } = await backfillAll({ dryRun: DRY });
  const counts = summarise(results);
  const label = DRY ? 'Dry run (no writes)' : 'Applied';
  console.log(`${label}: ${count} Invoiced/Paid lead(s)`);
  console.log(JSON.stringify(counts, null, 2));
  for (const row of results) {
    if (row.skipped) {
      console.log(`  ${row.ref || row.leadId} ${row.stage}: skipped (${row.skipped})`);
      continue;
    }
    if (!row.actions?.length) {
      console.log(`  ${row.ref || row.leadId} ${row.stage}: already complete`);
      continue;
    }
    console.log(`  ${row.ref || row.leadId} ${row.stage}: ${row.actions.map((a) => a.kind).join(', ')}`);
  }
  await sequelize.close();
}

main().catch(async (err) => {
  console.error(err);
  try { await sequelize.close(); } catch { /* ignore */ }
  process.exit(1);
});
