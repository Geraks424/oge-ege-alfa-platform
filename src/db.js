const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const initSqlJs = require('sql.js');

const { demoSettings, names } = require('./demoConfig');

const PERSIST_DEBOUNCE_MS = 350;

function createWrapper(nativeDb, persist) {
  let txDepth = 0;

  const maybePersist = () => {
    if (txDepth === 0) persist();
  };

  return {
    exec(sql) {
      nativeDb.run(sql);
      maybePersist();
    },
    prepare(sql) {
      return {
        get(...params) {
          const stmt = nativeDb.prepare(sql);
          try {
            if (params.length) stmt.bind(params);
            if (stmt.step()) {
              return stmt.getAsObject();
            }
            return undefined;
          } finally {
            stmt.free();
          }
        },
        all(...params) {
          const stmt = nativeDb.prepare(sql);
          const rows = [];
          try {
            if (params.length) stmt.bind(params);
            while (stmt.step()) {
              rows.push(stmt.getAsObject());
            }
            return rows;
          } finally {
            stmt.free();
          }
        },
        run(...params) {
          nativeDb.run(sql, params);
          const idRow = nativeDb.exec('SELECT last_insert_rowid() AS id');
          const lastInsertRowid = idRow[0]?.values[0][0];
          maybePersist();
          return { lastInsertRowid };
        },
      };
    },
    transaction(fn) {
      return () => {
        nativeDb.run('BEGIN');
        txDepth += 1;
        let committed = false;
        try {
          const result = fn();
          nativeDb.run('COMMIT');
          committed = true;
          return result;
        } catch (e) {
          try {
            nativeDb.run('ROLLBACK');
          } catch (_) {
            /* transaction may already be closed */
          }
          throw e;
        } finally {
          txDepth -= 1;
          if (committed) persist();
        }
      };
    },
  };
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      login TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('teacher', 'student')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS topics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      exam_type TEXT NOT NULL DEFAULT 'both' CHECK(exam_type IN ('oge', 'ege', 'both')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS material_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(material_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS homeworks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      homework_id INTEGER NOT NULL REFERENCES homeworks(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      type TEXT NOT NULL CHECK(type IN ('short', 'choice')),
      prompt TEXT NOT NULL,
      correct_answer TEXT,
      options_json TEXT,
      correct_option_id TEXT
    );

    CREATE TABLE IF NOT EXISTS homework_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      homework_id INTEGER NOT NULL REFERENCES homeworks(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(homework_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      homework_id INTEGER NOT NULL REFERENCES homeworks(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
      score INTEGER NOT NULL,
      max_score INTEGER NOT NULL,
      UNIQUE(homework_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS submission_answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      answer_text TEXT,
      selected_option_id TEXT,
      is_correct INTEGER NOT NULL CHECK(is_correct IN (0, 1)),
      UNIQUE(submission_id, task_id)
    );

    CREATE TABLE IF NOT EXISTS submission_feedback (
      submission_id INTEGER PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_hints (
      task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      body TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS practice_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      is_correct INTEGER NOT NULL CHECK(is_correct IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS study_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS study_plan_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER NOT NULL REFERENCES study_plans(id) ON DELETE CASCADE,
      topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      teacher_passed INTEGER NOT NULL DEFAULT 0 CHECK(teacher_passed IN (0, 1)),
      teacher_passed_at TEXT,
      UNIQUE(plan_id, topic_id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      sid TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      expires INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_material_assignments_student
      ON material_assignments(student_id);
    CREATE INDEX IF NOT EXISTS idx_homework_assignments_student
      ON homework_assignments(student_id);
    CREATE INDEX IF NOT EXISTS idx_homework_assignments_homework
      ON homework_assignments(homework_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_student_homework
      ON submissions(student_id, homework_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_homework
      ON submissions(homework_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_homework
      ON tasks(homework_id);
    CREATE INDEX IF NOT EXISTS idx_study_plan_items_plan
      ON study_plan_items(plan_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires
      ON sessions(expires);
  `);
}

function ensureDemoPlan(db) {
  const student = db
    .prepare('SELECT id FROM users WHERE login = ? COLLATE NOCASE')
    .get(names.studentA);
  if (!student) return;

  const existing = db
    .prepare('SELECT id FROM study_plans WHERE student_id = ?')
    .get(student.id);
  if (existing) return;

  const topics = db.prepare('SELECT id FROM topics ORDER BY id LIMIT 3').all();
  if (topics.length === 0) return;

  const planId = db
    .prepare('INSERT INTO study_plans (student_id) VALUES (?)')
    .run(student.id).lastInsertRowid;

  const insertItem = db.prepare(
    'INSERT INTO study_plan_items (plan_id, topic_id, sort_order, note, teacher_passed) VALUES (?, ?, ?, ?, 0)'
  );
  topics.forEach((t, idx) => {
    insertItem.run(planId, t.id, idx + 1, '');
  });
}

function hashPassword(plain) {
  return bcrypt.hashSync(plain, 10);
}

function seedIfEmpty(db, passwords) {
  if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c > 0) return;

  const addUser = db.prepare('INSERT INTO users (login, password_hash, display_name, role) VALUES (?, ?, ?, ?)');
  addUser.run(names.teacher, hashPassword(passwords.teacher), 'Демо-учитель', 'teacher');
  const first = addUser.run(names.studentA, hashPassword(passwords.studentA), 'Демо-ученик А', 'student').lastInsertRowid;
  const second = addUser.run(names.studentB, hashPassword(passwords.studentB), 'Демо-ученик Б', 'student').lastInsertRowid;
  const topic = db.prepare('INSERT INTO topics (title, description, exam_type) VALUES (?, ?, ?)')
    .run('Демо-тема интерфейса', 'Вымышленные данные для проверки сайта.', 'both').lastInsertRowid;
  const material = db.prepare('INSERT INTO materials (topic_id, title, body) VALUES (?, ?, ?)')
    .run(topic, 'Демонстрационная карточка', 'Это вымышленная запись для проверки выдачи материалов.').lastInsertRowid;
  db.prepare('INSERT INTO material_assignments (material_id, student_id) VALUES (?, ?)').run(material, first);
  const work = db.prepare('INSERT INTO homeworks (topic_id, title, description) VALUES (?, ?, ?)')
    .run(topic, 'Учебный пример', 'Проверка отправки и разбора ответа.').lastInsertRowid;
  db.prepare('INSERT INTO tasks (homework_id, sort_order, type, prompt, correct_answer) VALUES (?, ?, ?, ?, ?)')
    .run(work, 1, 'short', 'Вымышленный пример для интерфейса: чему равно 40 + 2?', '42');
  const assign = db.prepare('INSERT INTO homework_assignments (homework_id, student_id) VALUES (?, ?)');
  for (const id of [first, second]) assign.run(work, id);
}

function createPersist(nativeDb, dbPath) {
  let persistTimer = null;
  let flushPending = false;

  const flushPersist = () => {
    flushPending = false;
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const data = nativeDb.export();
    const tmpPath = `${dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, dbPath);
  };

  const schedulePersist = () => {
    flushPending = true;
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (flushPending) flushPersist();
    }, PERSIST_DEBOUNCE_MS);
    if (typeof persistTimer.unref === 'function') persistTimer.unref();
  };

  const shutdown = () => {
    if (flushPending || persistTimer) flushPersist();
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  return { persist: schedulePersist, flushPersist };
}

async function getDb() {
  const { dbPath, passwords } = demoSettings();
  const SQL = await initSqlJs();
  const nativeDb = new SQL.Database();
  nativeDb.run('PRAGMA foreign_keys = ON');
  const { persist, flushPersist } = dbPath
    ? createPersist(nativeDb, dbPath)
    : { persist: () => {}, flushPersist: () => {} };
  const db = createWrapper(nativeDb, persist);
  initSchema(db);
  seedIfEmpty(db, passwords);
  ensureDemoPlan(db);
  flushPersist();
  return db;
}

module.exports = { getDb };
