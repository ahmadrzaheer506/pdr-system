'use strict';

/**
 * Service-to-CRM checks for the MCP OAuth bridge (plan §9.1).
 * The assistant never sees password hashes. It presents ASSISTANT_SERVICE_SECRET.
 * STAFF is refused. token_version is returned only to that service, never to a tool.
 */
const crypto = require('crypto');
const express = require('express');
const { Op } = require('sequelize');
const { User } = require('../models');
const { plain } = require('../db');
const { verifyPassword, passwordError, asyncHandler } = require('../auth');
const { logSecurityEvent, SECURITY_ACTIONS } = require('../securityAudit');

const router = express.Router();

function secretOk(got) {
  const expected = process.env.ASSISTANT_SERVICE_SECRET || '';
  if (!expected || expected === 'change-me') return false;
  const a = Buffer.from(String(got || ''));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireService(req, res, next) {
  if (!secretOk(req.get('X-Assistant-Secret'))) {
    return res.status(503).json({ error: 'assistant sign-in is not configured' });
  }
  return next();
}

function identity(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    financials_restricted: !!row.financials_restricted,
    token_version: Number(row.token_version) || 0,
    active: !!row.active,
  };
}

router.post('/verify-login', requireService, asyncHandler(async (req, res) => {
  const email = String((req.body || {}).email || '').trim();
  const password = (req.body || {}).password;
  if (!email || password == null || password === '') {
    return res.status(400).json({ error: 'Email and password required' });
  }
  const pwdErr = passwordError(password);
  if (pwdErr) return res.status(400).json({ error: pwdErr });

  const user = await User.findOne({ where: { email: { [Op.iLike]: email } } });
  const row = plain(user);
  if (!row || !verifyPassword(row, password) || !row.active) {
    await logSecurityEvent({
      actorUserId: null,
      targetUserId: row ? row.id : null,
      action: SECURITY_ACTIONS.ASSISTANT_LOGIN_FAILURE,
      detail: email,
    });
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  if (row.role === 'STAFF') {
    await logSecurityEvent({
      actorUserId: row.id,
      targetUserId: row.id,
      action: SECURITY_ACTIONS.ASSISTANT_LOGIN_FAILURE,
      detail: 'staff refused',
    });
    return res.status(403).json({ error: 'this role cannot use the assistant' });
  }
  await logSecurityEvent({
    actorUserId: row.id,
    targetUserId: row.id,
    action: SECURITY_ACTIONS.ASSISTANT_LOGIN_SUCCESS,
  });
  res.json(identity(row));
}));

router.get('/users/:id', requireService, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ error: 'not found' });
  const user = await User.findByPk(id);
  const row = plain(user);
  if (!row) return res.status(404).json({ error: 'not found' });
  res.json(identity(row));
}));

module.exports = router;
