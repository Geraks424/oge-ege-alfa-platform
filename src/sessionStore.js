const session = require('express-session');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_MS = 10 * 60 * 1000;

function expiresAt(sess) {
  const raw = sess && sess.cookie && sess.cookie.expires;
  if (raw) {
    const time = new Date(raw).getTime();
    if (!Number.isNaN(time)) return time;
  }
  return Date.now() + WEEK_MS;
}

function createSessionStore(db) {
  class SqlSessionStore extends session.Store {
    get(sid, cb) {
      try {
        const row = db.prepare('SELECT data, expires FROM sessions WHERE sid = ?').get(sid);
        if (!row) return cb(null, null);
        if (row.expires < Date.now()) {
          db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
          return cb(null, null);
        }
        return cb(null, JSON.parse(row.data));
      } catch (err) {
        return cb(err);
      }
    }

    set(sid, sess, cb) {
      try {
        db.prepare(
          'INSERT OR REPLACE INTO sessions (sid, data, expires) VALUES (?, ?, ?)'
        ).run(sid, JSON.stringify(sess), expiresAt(sess));
        cb(null);
      } catch (err) {
        cb(err);
      }
    }

    destroy(sid, cb) {
      try {
        db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
        cb(null);
      } catch (err) {
        cb(err);
      }
    }

    touch(sid, sess, cb) {
      try {
        db.prepare('UPDATE sessions SET expires = ?, data = ? WHERE sid = ?').run(
          expiresAt(sess),
          JSON.stringify(sess),
          sid
        );
        cb(null);
      } catch (err) {
        cb(err);
      }
    }
  }

  const store = new SqlSessionStore();

  const prune = () => {
    try {
      db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
    } catch (err) {
      console.error('session prune failed:', err);
    }
  };

  const timer = setInterval(prune, PRUNE_MS);
  if (typeof timer.unref === 'function') timer.unref();

  return store;
}

module.exports = { createSessionStore };
