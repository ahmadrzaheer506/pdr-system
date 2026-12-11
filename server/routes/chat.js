const express = require('express');
const { Op } = require('sequelize');
const { TeamMessage, User } = require('../models');
const { requireAuth, asyncHandler } = require('../auth');
const { ROLES } = require('../roles');
const { plain } = require('../db');
const { safeNotify, notifyUsers } = require('../notifications');
const { stripStaffFinancialText } = require('../staffView');

const router = express.Router();
router.use(requireAuth);

router.get('/', asyncHandler(async (req, res) => {
  const rows = await TeamMessage.findAll({
    include: [{ model: User, attributes: ['name', 'color', 'role'] }],
    order: [['created_at', 'DESC']],
    limit: 100,
  });
  const messages = rows.reverse().map((tm) => {
    const o = plain(tm);
    o.user_name = o.User?.name;
    o.color = o.User?.color;
    o.role = o.User?.role;
    delete o.User;
    if (req.user.role === ROLES.STAFF && typeof o.body === 'string') {
      o.body = stripStaffFinancialText(o.body);
    }
    return o;
  });
  res.json({ messages });
}));

router.post('/', asyncHandler(async (req, res) => {
  const { body } = req.body || {};
  if (!body || !body.trim()) return res.status(400).json({ error: 'body required' });
  const created = await TeamMessage.create({ user_id: req.user.id, body: body.trim() });
  const preview = body.trim().length > 140 ? `${body.trim().slice(0, 137)}...` : body.trim();
  const sender = String(req.user.name || 'Someone').split(' ')[0];
  const others = await User.findAll({
    where: { active: true, id: { [Op.ne]: req.user.id } },
    attributes: ['id'],
  });
  await safeNotify(() => notifyUsers(
    others.map((u) => u.id),
    {
      kind: 'team_chat',
      message: `${sender}: ${preview}`,
      entity_type: 'team_message',
      entity_id: created.id,
    },
  ));
  res.json({ id: created.id });
}));

module.exports = router;
