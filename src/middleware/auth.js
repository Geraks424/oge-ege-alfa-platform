function requireAuth(req, res, next) {
  if (!req.session?.userId) {
    return res.redirect('/login');
  }
  next();
}

function requireTeacher(req, res, next) {
  if (!req.session?.userId || req.session.role !== 'teacher') {
    return res.status(403).render('error', {
      title: 'Доступ запрещён',
      message: 'Эта страница доступна только учителю.',
      user: req.session.user || null,
    });
  }
  next();
}

function requireStudent(req, res, next) {
  if (!req.session?.userId || req.session.role !== 'student') {
    return res.status(403).render('error', {
      title: 'Доступ запрещён',
      message: 'Эта страница доступна только ученику.',
      user: req.session.user || null,
    });
  }
  next();
}

function loadUser(db) {
  return (req, res, next) => {
    res.locals.csrfToken = req.session?.csrfToken || '';
    if (!req.session?.userId) {
      res.locals.user = null;
      return next();
    }
    const row = db
      .prepare('SELECT id, login, display_name, role FROM users WHERE id = ?')
      .get(req.session.userId);
    if (!row) {
      return req.session.destroy(() => {
        res.redirect('/login');
      });
    }
    req.user = row;
    req.session.user = {
      id: row.id,
      login: row.login,
      display_name: row.display_name,
      role: row.role,
    };
    if (req.session.role !== row.role) req.session.role = row.role;
    res.locals.user = row;
    next();
  };
}

module.exports = { requireAuth, requireTeacher, requireStudent, loadUser };
