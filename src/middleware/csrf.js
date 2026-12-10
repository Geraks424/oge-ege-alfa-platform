const crypto = require('crypto');

function ensureCsrfToken(req) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

function csrfTokensEqual(expected, provided) {
  if (typeof expected !== 'string' || typeof provided !== 'string') {
    return false;
  }
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function csrfProtection(req, res, next) {
  ensureCsrfToken(req);
  next();
}

function validateCsrf(req, res, next) {
  const token = req.body._csrf || req.headers['x-csrf-token'];
  if (!csrfTokensEqual(req.session.csrfToken, token)) {
    return res.status(403).render('error', {
      title: 'Ошибка безопасности',
      message: 'Недействительный CSRF-токен. Обновите страницу и попробуйте снова.',
      user: req.session.user || null,
    });
  }
  next();
}

module.exports = { csrfProtection, validateCsrf, ensureCsrfToken, csrfTokensEqual };
