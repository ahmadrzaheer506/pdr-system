'use strict';

/**
 * Phase 3: get_enquiry needs stage history, and ai_ro may only read ai_views.
 */
module.exports = {
  async up(queryInterface) {
    const sequelize = queryInterface.sequelize;
    await sequelize.query(`
      CREATE OR REPLACE VIEW ai_views.ai_v_stage_history AS
      SELECT
        sh.id,
        sh.lead_id,
        l.ref AS lead_ref,
        sh.customer_id,
        c.name AS customer_name,
        sh.from_stage,
        sh.to_stage,
        sh.created_at
      FROM stage_history sh
      LEFT JOIN leads l ON l.id = sh.lead_id
      LEFT JOIN customers c ON c.id = sh.customer_id
    `);
    await sequelize.query('GRANT SELECT ON ai_views.ai_v_stage_history TO ai_ro');
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP VIEW IF EXISTS ai_views.ai_v_stage_history');
  },
};
