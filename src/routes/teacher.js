const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { validateCsrf } = require('../middleware/csrf');
const { requireAuth, requireTeacher } = require('../middleware/auth');
const { renderSafeMarkdown } = require('../lib/markdown');
const {
  MAX_NOTE,
  ensurePlanForStudent,
  getPlanProgress,
  planProgressToJson,
  getStudentOrNull,
  getPlanItemForStudent,
} = require('../lib/planProgress');

const MAX_NAME = 120;
const MAX_TITLE = 200;
const MAX_BODY = 50000;
const MAX_PROMPT = 2000;
const MAX_ANSWER = 500;
const SAFE_STUDENT_LOGIN = /^[A-Za-z0-9_.-]{1,64}$/;

function createTeacherRouter(db) {
  const router = express.Router();
  router.use(requireAuth, requireTeacher);

  router.get('/', (req, res) => {
    const students = db
      .prepare("SELECT id, login, display_name, created_at FROM users WHERE role = 'student' ORDER BY display_name")
      .all();
    const topics = db.prepare('SELECT id, title, exam_type FROM topics ORDER BY title').all();
    const homeworks = db
      .prepare(
        `
      SELECT h.id, h.title, t.title AS topic_title,
        (SELECT COUNT(*) FROM homework_assignments ha WHERE ha.homework_id = h.id) AS assigned_count,
        (SELECT COUNT(*) FROM submissions s WHERE s.homework_id = h.id) AS submission_count
      FROM homeworks h
      JOIN topics t ON t.id = h.topic_id
      ORDER BY h.created_at DESC
    `
      )
      .all();

    res.render('teacher/dashboard', {
      title: 'Кабинет учителя',
      students,
      topics,
      homeworks,
    });
  });

  router.get('/topics', (req, res) => {
    const topics = db
      .prepare('SELECT * FROM topics ORDER BY created_at DESC')
      .all();
    res.render('teacher/topics', { title: 'Темы', topics, error: null });
  });

  router.post('/topics', validateCsrf, (req, res) => {
    const title = String(req.body.title || '').trim().slice(0, MAX_TITLE);
    const description = String(req.body.description || '').trim().slice(0, 2000);
    const exam_type = ['oge', 'ege', 'both'].includes(req.body.exam_type)
      ? req.body.exam_type
      : 'both';
    if (!title) {
      const topics = db.prepare('SELECT * FROM topics ORDER BY created_at DESC').all();
      return res.render('teacher/topics', {
        title: 'Темы',
        topics,
        error: 'Укажите название темы.',
      });
    }
    db.prepare('INSERT INTO topics (title, description, exam_type) VALUES (?, ?, ?)').run(
      title,
      description,
      exam_type
    );
    res.redirect('/teacher/topics');
  });

  router.get('/materials', (req, res) => {
    const materials = db
      .prepare(
        `
      SELECT m.id, m.title, t.title AS topic_title,
        (SELECT COUNT(*) FROM material_assignments ma WHERE ma.material_id = m.id) AS assigned_count
      FROM materials m
      JOIN topics t ON t.id = m.topic_id
      ORDER BY m.created_at DESC
    `
      )
      .all();
    res.render('teacher/materials', { title: 'Материалы', materials });
  });

  router.get('/materials/new', (req, res) => {
    const topics = db.prepare('SELECT id, title FROM topics ORDER BY title').all();
    res.render('teacher/material-new', { title: 'Новый материал', topics, error: null });
  });

  router.post('/materials/new', validateCsrf, (req, res) => {
    const topic_id = parseInt(req.body.topic_id, 10);
    const title = String(req.body.title || '').trim().slice(0, MAX_TITLE);
    const body = String(req.body.body || '').slice(0, MAX_BODY);
    const topic = db.prepare('SELECT id FROM topics WHERE id = ?').get(topic_id);
    if (!topic || !title || !body.trim()) {
      const topics = db.prepare('SELECT id, title FROM topics ORDER BY title').all();
      return res.render('teacher/material-new', {
        title: 'Новый материал',
        topics,
        error: 'Заполните все поля и выберите тему.',
      });
    }
    const id = db
      .prepare('INSERT INTO materials (topic_id, title, body) VALUES (?, ?, ?)')
      .run(topic_id, title, body).lastInsertRowid;
    res.redirect(`/teacher/materials/${id}/assign`);
  });

  router.get('/materials/:id/assign', (req, res) => {
    const materialId = parseInt(req.params.id, 10);
    const material = db
      .prepare(
        `
      SELECT m.*, t.title AS topic_title FROM materials m
      JOIN topics t ON t.id = m.topic_id WHERE m.id = ?
    `
      )
      .get(materialId);
    if (!material) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Материал не найден.',
        user: req.session.user,
      });
    }
    const students = db
      .prepare("SELECT id, display_name FROM users WHERE role = 'student' ORDER BY display_name")
      .all();
    const assigned = new Set(
      db
        .prepare('SELECT student_id FROM material_assignments WHERE material_id = ?')
        .all(materialId)
        .map((r) => r.student_id)
    );
    res.render('teacher/material-assign', {
      title: 'Назначить материал',
      material,
      students,
      assigned,
      success: null,
    });
  });

  router.post('/materials/:id/assign', validateCsrf, (req, res) => {
    const materialId = parseInt(req.params.id, 10);
    const material = db.prepare('SELECT id FROM materials WHERE id = ?').get(materialId);
    if (!material) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Материал не найден.',
        user: req.session.user,
      });
    }
    const rawIds = Array.isArray(req.body.student_ids)
      ? req.body.student_ids
      : req.body.student_ids
        ? [req.body.student_ids]
        : [];
    const studentIds = rawIds.map((id) => parseInt(id, 10)).filter(Boolean);

    const insert = db.prepare(
      'INSERT OR IGNORE INTO material_assignments (material_id, student_id) VALUES (?, ?)'
    );
    const tx = db.transaction(() => {
      for (const sid of studentIds) {
        const st = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'student'").get(sid);
        if (st) insert.run(materialId, sid);
      }
    });
    tx();
    res.redirect('/teacher/materials');
  });

  router.get('/students', (req, res) => {
    const students = db
      .prepare("SELECT id, login, display_name, created_at FROM users WHERE role = 'student' ORDER BY display_name")
      .all();
    res.render('teacher/students', { title: 'Ученики', students });
  });

  router.get('/plans', (req, res) => {
    const students = db
      .prepare("SELECT id, login, display_name FROM users WHERE role = 'student' ORDER BY display_name")
      .all()
      .map((s) => {
        const progress = getPlanProgress(db, s.id);
        return { ...s, planProgress: progress };
      });
    res.render('teacher/plans', { title: 'Планы обучения', students });
  });

  function renderStudentPlan(req, res, studentId, extra) {
    const student = getStudentOrNull(db, studentId);
    if (!student) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Ученик не найден.',
        user: req.session.user,
      });
    }
    ensurePlanForStudent(db, studentId);
    const progress = getPlanProgress(db, studentId);
    const topicsInPlan = new Set(progress.items.map((i) => i.topicId));
    const availableTopics = db
      .prepare('SELECT id, title, exam_type FROM topics ORDER BY title')
      .all()
      .filter((t) => !topicsInPlan.has(t.id));

    return res.render('teacher/plan', {
      title: `План: ${student.display_name}`,
      student,
      progress,
      availableTopics,
      error: null,
      ...extra,
    });
  }

  router.get('/students/:id/plan', (req, res) => {
    const studentId = parseInt(req.params.id, 10);
    if (!Number.isFinite(studentId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Ученик не найден.',
        user: req.session.user,
      });
    }
    renderStudentPlan(req, res, studentId, {});
  });

  router.post('/students/:id/plan/items', validateCsrf, (req, res) => {
    const studentId = parseInt(req.params.id, 10);
    if (!Number.isFinite(studentId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Ученик не найден.',
        user: req.session.user,
      });
    }
    const student = getStudentOrNull(db, studentId);
    if (!student) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Ученик не найден.',
        user: req.session.user,
      });
    }
    const topicId = parseInt(req.body.topic_id, 10);
    const topic = db.prepare('SELECT id FROM topics WHERE id = ?').get(topicId);
    if (!topic) {
      return renderStudentPlan(req, res, studentId, { error: 'Выберите существующую тему.' });
    }
    const planId = ensurePlanForStudent(db, studentId);
    const dup = db
      .prepare('SELECT id FROM study_plan_items WHERE plan_id = ? AND topic_id = ?')
      .get(planId, topicId);
    if (dup) {
      return renderStudentPlan(req, res, studentId, { error: 'Эта тема уже в плане.' });
    }
    const maxOrder = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM study_plan_items WHERE plan_id = ?')
      .get(planId).m;
    db.prepare(
      'INSERT INTO study_plan_items (plan_id, topic_id, sort_order, note, teacher_passed) VALUES (?, ?, ?, ?, 0)'
    ).run(planId, topicId, maxOrder + 1, '');
    res.redirect(`/teacher/students/${studentId}/plan`);
  });

  router.post('/students/:id/plan/items/:itemId/remove', validateCsrf, (req, res) => {
    const studentId = parseInt(req.params.id, 10);
    const itemId = parseInt(req.params.itemId, 10);
    if (!Number.isFinite(studentId) || !Number.isFinite(itemId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Пункт плана не найден.',
        user: req.session.user,
      });
    }
    const student = getStudentOrNull(db, studentId);
    if (!student) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Ученик не найден.',
        user: req.session.user,
      });
    }
    const item = getPlanItemForStudent(db, itemId, studentId);
    if (!item) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Пункт плана не найден.',
        user: req.session.user,
      });
    }
    db.prepare('DELETE FROM study_plan_items WHERE id = ?').run(itemId);
    res.redirect(`/teacher/students/${studentId}/plan`);
  });

  router.post('/students/:id/plan/items/:itemId/move', validateCsrf, (req, res) => {
    const studentId = parseInt(req.params.id, 10);
    const itemId = parseInt(req.params.itemId, 10);
    if (!Number.isFinite(studentId) || !Number.isFinite(itemId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Пункт плана не найден.',
        user: req.session.user,
      });
    }
    const direction = req.body.direction === 'up' ? 'up' : 'down';
    const student = getStudentOrNull(db, studentId);
    if (!student) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Ученик не найден.',
        user: req.session.user,
      });
    }
    const item = getPlanItemForStudent(db, itemId, studentId);
    if (!item) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Пункт плана не найден.',
        user: req.session.user,
      });
    }
    const neighbor = db
      .prepare(
        `
      SELECT id, sort_order FROM study_plan_items
      WHERE plan_id = ? AND sort_order ${direction === 'up' ? '<' : '>'} ?
      ORDER BY sort_order ${direction === 'up' ? 'DESC' : 'ASC'}
      LIMIT 1
    `
      )
      .get(item.plan_id, item.sort_order);
    if (neighbor) {
      const tx = db.transaction(() => {
        db.prepare('UPDATE study_plan_items SET sort_order = ? WHERE id = ?').run(
          neighbor.sort_order,
          item.id
        );
        db.prepare('UPDATE study_plan_items SET sort_order = ? WHERE id = ?').run(
          item.sort_order,
          neighbor.id
        );
      });
      tx();
    }
    res.redirect(`/teacher/students/${studentId}/plan`);
  });

  router.post('/students/:id/plan/items/:itemId/note', validateCsrf, (req, res) => {
    const studentId = parseInt(req.params.id, 10);
    const itemId = parseInt(req.params.itemId, 10);
    if (!Number.isFinite(studentId) || !Number.isFinite(itemId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Пункт плана не найден.',
        user: req.session.user,
      });
    }
    const student = getStudentOrNull(db, studentId);
    if (!student) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Ученик не найден.',
        user: req.session.user,
      });
    }
    const item = getPlanItemForStudent(db, itemId, studentId);
    if (!item) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Пункт плана не найден.',
        user: req.session.user,
      });
    }
    const note = String(req.body.note || '').trim().slice(0, MAX_NOTE);
    db.prepare('UPDATE study_plan_items SET note = ? WHERE id = ?').run(note, itemId);
    res.redirect(`/teacher/students/${studentId}/plan`);
  });

  router.post('/students/:id/plan/items/:itemId/toggle-passed', validateCsrf, (req, res) => {
    const studentId = parseInt(req.params.id, 10);
    const itemId = parseInt(req.params.itemId, 10);
    if (!Number.isFinite(studentId) || !Number.isFinite(itemId)) {
      res.set('Cache-Control', 'no-store');
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    const student = getStudentOrNull(db, studentId);
    if (!student) {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    const item = getPlanItemForStudent(db, itemId, studentId);
    if (!item) {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    const newPassed = item.teacher_passed === 1 ? 0 : 1;
    const passedAt =
      newPassed === 1
        ? new Date().toISOString().replace('T', ' ').slice(0, 19)
        : null;
    db.prepare(
      'UPDATE study_plan_items SET teacher_passed = ?, teacher_passed_at = ? WHERE id = ?'
    ).run(newPassed, passedAt, itemId);

    const progress = getPlanProgress(db, studentId);
    const updatedItem = progress.items.find((i) => i.id === itemId);
    res.set('Cache-Control', 'no-store');
    res.json({
      ok: true,
      percent: progress.percent,
      completedCount: progress.completedCount,
      totalCount: progress.totalCount,
      itemId,
      teacherPassed: updatedItem ? updatedItem.teacherPassed : Boolean(newPassed),
      completed: updatedItem ? updatedItem.completed : false,
      reasons: updatedItem ? updatedItem.reasons : [],
    });
  });

  router.get('/students/new', (req, res) => {
    res.render('teacher/student-new', { title: 'Новый ученик', error: null });
  });

  router.post('/students/new', validateCsrf, (req, res) => {
    const login = String(req.body.login || '').trim().slice(0, 64);
    const display_name = String(req.body.display_name || '').trim().slice(0, MAX_NAME);
    if (!login || !display_name) {
      return res.render('teacher/student-new', {
        title: 'Новый ученик',
        error: 'Укажите логин и имя ученика.',
      });
    }
    if (!SAFE_STUDENT_LOGIN.test(login)) {
      return res.render('teacher/student-new', {
        title: 'Новый ученик',
        error: 'Логин: только латиница, цифры и символы _ . - (до 64 символов).',
      });
    }
    const exists = db.prepare('SELECT id FROM users WHERE login = ? COLLATE NOCASE').get(login);
    if (exists) {
      return res.render('teacher/student-new', {
        title: 'Новый ученик',
        error: 'Такой логин уже занят.',
      });
    }
    const tempPassword = crypto.randomBytes(4).toString('hex') + 'A1';
    const hash = bcrypt.hashSync(tempPassword, 10);
    db.prepare(
      'INSERT INTO users (login, password_hash, display_name, role) VALUES (?, ?, ?, ?)'
    ).run(login, hash, display_name, 'student');
    res.render('teacher/student-created', {
      title: 'Ученик создан',
      login,
      display_name,
      tempPassword,
    });
  });

  router.get('/homeworks', (req, res) => {
    const homeworks = db
      .prepare(
        `
      SELECT h.id, h.title, t.title AS topic_title,
        (SELECT COUNT(*) FROM tasks tk WHERE tk.homework_id = h.id) AS task_count
      FROM homeworks h
      JOIN topics t ON t.id = h.topic_id
      ORDER BY h.created_at DESC
    `
      )
      .all();
    res.render('teacher/homeworks', { title: 'Домашние работы', homeworks });
  });

  router.get('/homeworks/new', (req, res) => {
    const topics = db.prepare('SELECT id, title FROM topics ORDER BY title').all();
    res.render('teacher/homework-new', { title: 'Новая домашняя работа', topics, error: null });
  });

  router.post('/homeworks/new', validateCsrf, (req, res) => {
    const topic_id = parseInt(req.body.topic_id, 10);
    const title = String(req.body.title || '').trim().slice(0, MAX_TITLE);
    const description = String(req.body.description || '').trim().slice(0, 2000);
    const topic = db.prepare('SELECT id FROM topics WHERE id = ?').get(topic_id);
    if (!topic || !title) {
      const topics = db.prepare('SELECT id, title FROM topics ORDER BY title').all();
      return res.render('teacher/homework-new', {
        title: 'Новая домашняя работа',
        topics,
        error: 'Укажите тему и название.',
      });
    }
    const id = db
      .prepare('INSERT INTO homeworks (topic_id, title, description) VALUES (?, ?, ?)')
      .run(topic_id, title, description).lastInsertRowid;
    res.redirect(`/teacher/homeworks/${id}/tasks`);
  });

  router.get('/homeworks/:id/tasks', (req, res) => {
    const homeworkId = parseInt(req.params.id, 10);
    const homework = db
      .prepare(
        `
      SELECT h.*, t.title AS topic_title FROM homeworks h
      JOIN topics t ON t.id = h.topic_id WHERE h.id = ?
    `
      )
      .get(homeworkId);
    if (!homework) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Работа не найдена.',
        user: req.session.user,
      });
    }
    const tasks = db
      .prepare('SELECT t.*, th.body AS hint FROM tasks t LEFT JOIN task_hints th ON th.task_id = t.id WHERE t.homework_id = ? ORDER BY t.sort_order')
      .all(homeworkId);
    res.render('teacher/homework-tasks', {
      title: 'Задания',
      homework,
      tasks,
      error: null,
    });
  });

  router.post('/homeworks/:id/tasks', validateCsrf, (req, res) => {
    const homeworkId = parseInt(req.params.id, 10);
    const homework = db.prepare('SELECT id FROM homeworks WHERE id = ?').get(homeworkId);
    if (!homework) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Работа не найдена.',
        user: req.session.user,
      });
    }

    const type = req.body.type === 'choice' ? 'choice' : 'short';
    const prompt = String(req.body.prompt || '').trim().slice(0, MAX_PROMPT);
    if (!prompt) {
      const homeworkRow = db
        .prepare(
          `SELECT h.*, t.title AS topic_title FROM homeworks h JOIN topics t ON t.id = h.topic_id WHERE h.id = ?`
        )
        .get(homeworkId);
      const tasks = db
        .prepare('SELECT * FROM tasks WHERE homework_id = ? ORDER BY sort_order')
        .all(homeworkId);
      return res.render('teacher/homework-tasks', {
        title: 'Задания',
        homework: homeworkRow,
        tasks,
        error: 'Введите текст задания.',
      });
    }

    const maxOrder = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM tasks WHERE homework_id = ?')
      .get(homeworkId).m;

    if (type === 'short') {
      const correct_answer = String(req.body.correct_answer || '').trim().slice(0, MAX_ANSWER);
      if (!correct_answer) {
        return res.redirect(`/teacher/homeworks/${homeworkId}/tasks`);
      }
      db.prepare(
        `
        INSERT INTO tasks (homework_id, sort_order, type, prompt, correct_answer)
        VALUES (?, ?, 'short', ?, ?)
      `
      ).run(homeworkId, maxOrder + 1, prompt, correct_answer);
    } else {
      const optA = String(req.body.opt_a || '').trim().slice(0, 300);
      const optB = String(req.body.opt_b || '').trim().slice(0, 300);
      const optC = String(req.body.opt_c || '').trim().slice(0, 300);
      const correct = ['a', 'b', 'c'].includes(req.body.correct_option)
        ? req.body.correct_option
        : 'a';
      const options = [
        { id: 'a', text: optA || 'Вариант A' },
        { id: 'b', text: optB || 'Вариант B' },
        { id: 'c', text: optC || 'Вариант C' },
      ];
      db.prepare(
        `
        INSERT INTO tasks (homework_id, sort_order, type, prompt, options_json, correct_option_id)
        VALUES (?, ?, 'choice', ?, ?, ?)
      `
      ).run(homeworkId, maxOrder + 1, prompt, JSON.stringify(options), correct);
    }
    res.redirect(`/teacher/homeworks/${homeworkId}/tasks`);
  });

  router.post('/tasks/:id/hint', validateCsrf, (req, res) => {
    const task = db.prepare('SELECT id, homework_id FROM tasks WHERE id = ?').get(Number(req.params.id));
    if (!task) return res.status(404).render('error', { title: 'Не найдено', message: 'Задание не найдено.', user: req.session.user });
    const hint = String(req.body.hint || '').trim().slice(0, 1000);
    db.prepare('INSERT INTO task_hints (task_id, body) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET body = excluded.body').run(task.id, hint);
    return res.redirect(`/teacher/homeworks/${task.homework_id}/tasks`);
  });

  router.get('/homeworks/:id/assign', (req, res) => {
    const homeworkId = parseInt(req.params.id, 10);
    const homework = db
      .prepare(
        `
      SELECT h.*, t.title AS topic_title FROM homeworks h
      JOIN topics t ON t.id = h.topic_id WHERE h.id = ?
    `
      )
      .get(homeworkId);
    if (!homework) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Работа не найдена.',
        user: req.session.user,
      });
    }
    const students = db
      .prepare("SELECT id, display_name FROM users WHERE role = 'student' ORDER BY display_name")
      .all();
    const assigned = new Set(
      db
        .prepare('SELECT student_id FROM homework_assignments WHERE homework_id = ?')
        .all(homeworkId)
        .map((r) => r.student_id)
    );
    res.render('teacher/homework-assign', {
      title: 'Назначить работу',
      homework,
      students,
      assigned,
    });
  });

  router.post('/homeworks/:id/assign', validateCsrf, (req, res) => {
    const homeworkId = parseInt(req.params.id, 10);
    const homework = db.prepare('SELECT id FROM homeworks WHERE id = ?').get(homeworkId);
    if (!homework) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Работа не найдена.',
        user: req.session.user,
      });
    }
    const rawIds = Array.isArray(req.body.student_ids)
      ? req.body.student_ids
      : req.body.student_ids
        ? [req.body.student_ids]
        : [];
    const studentIds = rawIds.map((id) => parseInt(id, 10)).filter(Boolean);
    const insert = db.prepare(
      'INSERT OR IGNORE INTO homework_assignments (homework_id, student_id) VALUES (?, ?)'
    );
    const tx = db.transaction(() => {
      for (const sid of studentIds) {
        const st = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'student'").get(sid);
        if (st) insert.run(homeworkId, sid);
      }
    });
    tx();
    res.redirect('/teacher/homeworks');
  });

  router.get('/submissions', (req, res) => {
    const rows = db
      .prepare(
        `
      SELECT s.id, s.submitted_at, s.score, s.max_score,
        u.display_name AS student_name, h.title AS homework_title
      FROM submissions s
      JOIN users u ON u.id = s.student_id
      JOIN homeworks h ON h.id = s.homework_id
      ORDER BY s.submitted_at DESC
    `
      )
      .all();
    res.render('teacher/submissions', { title: 'Сданные работы', submissions: rows });
  });

  router.get('/submissions/:id', (req, res) => {
    const submissionId = parseInt(req.params.id, 10);
    const sub = db
      .prepare(
        `
      SELECT s.*, u.display_name AS student_name, h.title AS homework_title
      FROM submissions s
      JOIN users u ON u.id = s.student_id
      JOIN homeworks h ON h.id = s.homework_id
      WHERE s.id = ?
    `
      )
      .get(submissionId);
    if (!sub) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Отправка не найдена.',
        user: req.session.user,
      });
    }

    const answers = db
      .prepare(
        `
      SELECT t.sort_order, t.type, t.prompt, t.correct_answer, t.options_json, t.correct_option_id,
        sa.answer_text, sa.selected_option_id, sa.is_correct
      FROM submission_answers sa
      JOIN tasks t ON t.id = sa.task_id
      WHERE sa.submission_id = ?
      ORDER BY t.sort_order
    `
      )
      .all(submissionId)
      .map((a) => ({
        ...a,
        options: a.options_json ? JSON.parse(a.options_json) : null,
      }));

    res.render('teacher/submission-detail', {
      title: 'Проверка работы',
      submission: sub,
      answers,
      feedback: db.prepare('SELECT body FROM submission_feedback WHERE submission_id = ?').get(submissionId),
      practice: db.prepare(`SELECT t.sort_order, t.prompt, p.is_correct, p.created_at
        FROM practice_attempts p JOIN tasks t ON t.id = p.task_id
        WHERE p.student_id = ? AND t.homework_id = ? ORDER BY p.id DESC LIMIT 100`).all(sub.student_id, sub.homework_id),
    });
  });

  router.post('/submissions/:id/feedback', validateCsrf, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || !db.prepare('SELECT id FROM submissions WHERE id = ?').get(id)) {
      return res.status(404).render('error', { title: 'Не найдено', message: 'Работа не найдена.', user: req.session.user });
    }
    const body = String(req.body.body || '').trim().slice(0, 4000);
    db.prepare(`INSERT INTO submission_feedback (submission_id, body) VALUES (?, ?)
      ON CONFLICT(submission_id) DO UPDATE SET body = excluded.body, updated_at = datetime('now')`).run(id, body);
    return res.redirect(`/teacher/submissions/${id}`);
  });

  router.get('/materials/:id/preview', (req, res) => {
    const materialId = parseInt(req.params.id, 10);
    const row = db
      .prepare(
        `
      SELECT m.*, t.title AS topic_title FROM materials m
      JOIN topics t ON t.id = m.topic_id WHERE m.id = ?
    `
      )
      .get(materialId);
    if (!row) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Материал не найден.',
        user: req.session.user,
      });
    }
    res.render('teacher/material-preview', {
      title: row.title,
      material: row,
      bodyHtml: renderSafeMarkdown(row.body),
    });
  });

  return router;
}

module.exports = { createTeacherRouter };
