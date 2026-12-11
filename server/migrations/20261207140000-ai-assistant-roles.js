'use strict';

/**
 * Phase 0 bootstrap for the AI assistant (plan §3.4, §10, §11).
 * Creates pgvector, schemas `ai_views` (CRM-owned views, Phase 2) and `ai`
 * (assistant-owned tables), plus the read-only role `ai_ro` and write role
 * `ai_rw` for schema `ai` only. No CRM table grants.
 *
 * Passwords: AI_RO_PASSWORD and AI_RW_PASSWORD in env. If unset, local-dev
 * passwords are used and a warning is logged. Do not use those in production.
 */

const RO_NAME = 'ai_ro';
const RW_NAME = 'ai_rw';
const DEV_RO = 'ai_ro_dev_only';
const DEV_RW = 'ai_rw_dev_only';

function ident(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Refusing to use role name ${name}`);
  }
  return `"${name}"`;
}

async function roleExists(sequelize, name) {
  const [rows] = await sequelize.query(
    'SELECT 1 AS ok FROM pg_roles WHERE rolname = :name',
    { replacements: { name } },
  );
  return rows.length > 0;
}

async function ensureRole(sequelize, name, password) {
  const id = ident(name);
  const pwd = sequelize.escape(password);
  if (await roleExists(sequelize, name)) {
    await sequelize.query(`ALTER ROLE ${id} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${pwd}`);
    return;
  }
  await sequelize.query(
    `CREATE ROLE ${id} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${pwd}`,
  );
}

module.exports = {
  async up(queryInterface) {
    const sequelize = queryInterface.sequelize;
    const roPassword = process.env.AI_RO_PASSWORD || DEV_RO;
    const rwPassword = process.env.AI_RW_PASSWORD || DEV_RW;
    if (!process.env.AI_RO_PASSWORD || !process.env.AI_RW_PASSWORD) {
      console.warn('[ai-roles] AI_RO_PASSWORD / AI_RW_PASSWORD not set; using local-dev passwords. Set them before production.');
    }

    try {
      await sequelize.query('CREATE EXTENSION IF NOT EXISTS vector');
    } catch (err) {
      // Local Postgres often has no pgvector package. The assistant schemas and
      // roles below do not use the vector type yet, so startup can continue.
      console.warn(`[ai-roles] pgvector is not installed (${err.message}). Skipping CREATE EXTENSION vector.`);
    }
    await ensureRole(sequelize, RO_NAME, roPassword);
    await ensureRole(sequelize, RW_NAME, rwPassword);

    await sequelize.query('CREATE SCHEMA IF NOT EXISTS ai_views');
    await sequelize.query('CREATE SCHEMA IF NOT EXISTS ai');
    await sequelize.query(`ALTER SCHEMA ai OWNER TO ${ident(RW_NAME)}`);
    await sequelize.query(`GRANT USAGE ON SCHEMA ai TO ${ident(RW_NAME)}`);
    await sequelize.query(`GRANT CREATE ON SCHEMA ai TO ${ident(RW_NAME)}`);
    await sequelize.query(`GRANT USAGE ON SCHEMA public TO ${ident(RO_NAME)}`);
    await sequelize.query(`GRANT USAGE ON SCHEMA ai_views TO ${ident(RO_NAME)}`);
    await sequelize.query(`ALTER ROLE ${ident(RO_NAME)} SET statement_timeout = '5s'`);
    await sequelize.query(`ALTER ROLE ${ident(RO_NAME)} SET default_transaction_read_only = on`);
    await sequelize.query(`ALTER ROLE ${ident(RO_NAME)} SET TimeZone = 'Europe/London'`);
    await sequelize.query(`ALTER ROLE ${ident(RW_NAME)} SET TimeZone = 'Europe/London'`);

    const [dbRows] = await sequelize.query('SELECT current_database() AS name');
    const dbName = dbRows[0] && dbRows[0].name;
    if (dbName && /^[a-zA-Z0-9_]+$/.test(dbName)) {
      await sequelize.query(`GRANT CONNECT ON DATABASE ${ident(dbName)} TO ${ident(RO_NAME)}`);
      await sequelize.query(`GRANT CONNECT ON DATABASE ${ident(dbName)} TO ${ident(RW_NAME)}`);
    }
  },

  async down(queryInterface) {
    const sequelize = queryInterface.sequelize;
    await sequelize.query(`REASSIGN OWNED BY ${ident(RW_NAME)} TO CURRENT_USER`).catch(() => {});
    await sequelize.query(`DROP SCHEMA IF EXISTS ai CASCADE`);
    await sequelize.query(`DROP SCHEMA IF EXISTS ai_views CASCADE`);
    await sequelize.query(`DROP ROLE IF EXISTS ${ident(RO_NAME)}`);
    await sequelize.query(`DROP ROLE IF EXISTS ${ident(RW_NAME)}`);
  },
};
