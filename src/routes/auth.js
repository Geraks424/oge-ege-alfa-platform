const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { validateCsrf, ensureCsrfToken } = require('../middleware/csrf');
const { requireAuth } = require('../middleware/auth');

const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const DUMMY_HASH = bcrypt.hashSync('__timing_dummy_password__', 10);

/** @type {Map<string, { count: number, resetAt: number }>} */
const loginFailures = new Map();

function clientKey(req, login) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return `${ip}\0${String(login).toLowerCase()}`;
}

function isLoginRateLimited(key) {
  const entry = loginFailures.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    loginFailures.delete(key);
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILURES;
}

function recordLoginFailure(key) {
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now > entry.resetAt) {
    loginFailures.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

function clearLoginFailures(key) {
  loginFailures.delete(key);
}

function createAuthRouter(db) {
  const router = express.Router();

  router.get('/login', (req, res) => {
    if (req.session.userId) {
      return res.redirect(req.session.role === 'teacher' ? '/teacher' : '/student');
    }
    res.render('login', { title: 'Вход', error: null });
  });

  router.post('/login', (req, res, next) => {
    const login = String(req.body.login || '').trim().slice(0, 64);
    const password = String(req.body.password || '').slice(0, 128);
    if (!login || !password) {
      return res.render('login', { title: 'Вход', error: 'Введите логин и пароль.' });
    }

    const rateKey = clientKey(req, login);
    if (isLoginRateLimited(rateKey)) {
      return res.status(429).render('login', {
        title: 'Вход',
        error: 'Слишком много неудачных попыток. Подождите и попробуйте снова.',
      });
    }

    const user = db.prepare('SELECT * FROM users WHERE login = ? COLLATE NOCASE').get(login);
    const hashToCheck = user ? user.password_hash : DUMMY_HASH;
    const valid = bcrypt.compareSync(password, hashToCheck);
    if (!user || !valid) {
      recordLoginFailure(rateKey);
      return res.render('login', { title: 'Вход', error: 'Неверный логин или пароль.' });
    }

    clearLoginFailures(rateKey);
    const target = user.role === 'teacher' ? '/teacher' : '/student';
    const sessionUser = {
      id: user.id,
      login: user.login,
      display_name: user.display_name,
      role: user.role,
    };

    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.userId = user.id;
      req.session.role = user.role;
      req.session.user = sessionUser;
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      return req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        return res.redirect(target);
      });
    });
  });

  router.post('/logout', requireAuth, (req, res) => {
    req.session.destroy(() => {
      res.clearCookie('oge.sid', { path: '/', httpOnly: true, sameSite: 'lax' });
      res.redirect('/login');
    });
  });

  return router;
}

module.exports = { createAuthRouter };
