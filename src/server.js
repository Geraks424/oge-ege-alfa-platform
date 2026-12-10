const path = require('path');
const crypto = require('node:crypto');

const express = require('express');

const session = require('express-session');

const { getDb } = require('./db');

const { createSessionStore } = require('./sessionStore');

const { loadUser } = require('./middleware/auth');

const { csrfProtection, validateCsrf } = require('./middleware/csrf');

const { createAuthRouter } = require('./routes/auth');

const { createStudentRouter } = require('./routes/student');

const { createTeacherRouter } = require('./routes/teacher');




const PORT = Number(process.env.PORT || 0);
const HOST = '127.0.0.1';
const SESSION_SECRET = crypto.randomBytes(32).toString('base64url');
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function securityHeaders(_req, res, next) {

  res.setHeader('X-Content-Type-Options', 'nosniff');

  res.setHeader('Referrer-Policy', 'no-referrer');

  res.setHeader('X-Frame-Options', 'DENY');

  res.setHeader(

    'Permissions-Policy',

    'camera=(), microphone=(), geolocation=()'

  );

  res.setHeader(

    'Content-Security-Policy',

    "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'"

  );

  next();

}



async function main() {

  if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) throw new Error('Invalid local port');



  const db = await getDb();

  const app = express();

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const expected = HOST + ':' + req.socket.localPort;
    if (req.headers.host !== expected || (req.headers.origin && req.headers.origin !== 'http://' + expected)) {
      return res.status(403).type('text').send('Только локальный адрес демо');
    }
    return next();
  });



  app.set('view engine', 'ejs');

  app.set('views', path.join(__dirname, '..', 'views'));

  app.locals.examLabel = (code) => {

    if (code === 'oge') return 'ОГЭ';

    if (code === 'ege') return 'ЕГЭ';

    return 'ОГЭ и ЕГЭ';

  };



  app.use(securityHeaders);

  app.use(express.urlencoded({ extended: false, limit: '100kb' }));



  const publicDir = path.join(__dirname, '..', 'public');

  app.use(

    express.static(publicDir, {

      maxAge: '1h',

      etag: true,

      fallthrough: true,

    })

  );



  app.use(

    session({

      store: createSessionStore(db),

      secret: SESSION_SECRET,

      resave: false,

      saveUninitialized: false,

      name: 'oge.sid',

      cookie: {

        httpOnly: true,

        secure: false, // HTTP over numeric loopback only

        sameSite: 'lax',

        path: '/',

        maxAge: 7 * 24 * 60 * 60 * 1000,

      },

    })

  );



  app.use(csrfProtection);

  app.use((req, res, next) => {

    if (!MUTATING_METHODS.has(req.method)) return next();

    return validateCsrf(req, res, next);

  });

  app.use(loadUser(db));



  app.get('/', (req, res) => {

    if (!req.session.userId) return res.redirect('/login');

    return res.redirect(req.session.role === 'teacher' ? '/teacher' : '/student');

  });



  app.use(createAuthRouter(db));

  app.use('/student', createStudentRouter(db));

  app.use('/teacher', createTeacherRouter(db));




  app.use((req, res) => {

    res.status(404).render('error', {

      title: 'Страница не найдена',

      message: 'Запрошенная страница не существует.',

      user: req.session?.user || null,

    });

  });



  app.use((err, req, res, next) => {

    console.error(err);

    if (res.headersSent) {

      return next(err);

    }

    res.status(500).render('error', {

      title: 'Ошибка сервера',

      message:

        'Произошла внутренняя ошибка. Обновите страницу или попробуйте позже.',

      user: req.session?.user || null,

    });

  });



  const server = app.listen(PORT, HOST, () => {
    console.log('DEMO_READY http://' + HOST + ':' + server.address().port);
  });
}



main().catch((err) => {

  console.error(err);

  process.exit(1);

});

