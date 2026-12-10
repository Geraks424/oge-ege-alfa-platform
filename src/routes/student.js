const express = require('express');
const { validateCsrf } = require('../middleware/csrf');
const { requireAuth, requireStudent } = require('../middleware/auth');
const { renderSafeMarkdown } = require('../lib/markdown');
const { answersMatch } = require('../lib/normalize');
const { getPlanProgress, planProgressToJson } = require('../lib/planProgress');

function createStudentRouter(db) {
  const router = express.Router();
  router.use(requireAuth, requireStudent);

  router.get('/', (req, res) => {
    const studentId = req.session.userId;

    const materials = db
      .prepare(
        `
      SELECT m.id, m.title, t.title AS topic_title, ma.assigned_at
      FROM material_assignments ma
      JOIN materials m ON m.id = ma.material_id
      JOIN topics t ON t.id = m.topic_id
      WHERE ma.student_id = ?
      ORDER BY ma.assigned_at DESC
    `
      )
      .all(studentId);

    const homeworks = db
      .prepare(
        `
      SELECT h.id, h.title, t.title AS topic_title, ha.assigned_at,
        s.id AS submission_id, s.score, s.max_score
      FROM homework_assignments ha
      JOIN homeworks h ON h.id = ha.homework_id
      JOIN topics t ON t.id = h.topic_id
      LEFT JOIN submissions s ON s.homework_id = h.id AND s.student_id = ?
      WHERE ha.student_id = ?
      ORDER BY ha.assigned_at DESC
    `
      )
      .all(studentId, studentId);

    const planProgress = getPlanProgress(db, studentId);

    res.render('student/dashboard', {
      title: 'Личный кабинет',
      materials,
      homeworks,
      planProgress,
    });
  });

  router.get('/plan', (req, res) => {
    const studentId = req.session.userId;
    const planProgress = getPlanProgress(db, studentId);
    res.render('student/plan', {
      title: 'План обучения',
      planProgress,
    });
  });

  router.get('/plan.json', (req, res) => {
    const studentId = req.session.userId;
    const progress = getPlanProgress(db, studentId);
    res.set('Cache-Control', 'no-store');
    res.json(planProgressToJson(progress));
  });

  router.get('/materials/:id', (req, res) => {
    const materialId = parseInt(req.params.id, 10);
    if (!Number.isFinite(materialId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Материал не найден или не назначен вам.',
        user: req.session.user,
      });
    }
    const studentId = req.session.userId;
    const row = db
      .prepare(
        `
      SELECT m.*, t.title AS topic_title
      FROM materials m
      JOIN topics t ON t.id = m.topic_id
      JOIN material_assignments ma ON ma.material_id = m.id AND ma.student_id = ?
      WHERE m.id = ?
    `
      )
      .get(studentId, materialId);
    if (!row) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Материал не найден или не назначен вам.',
        user: req.session.user,
      });
    }
    res.render('student/material', {
      title: row.title,
      material: row,
      bodyHtml: renderSafeMarkdown(row.body),
    });
  });

  router.get('/homework/:id', (req, res) => {
    const homeworkId = parseInt(req.params.id, 10);
    if (!Number.isFinite(homeworkId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Домашняя работа не найдена или не назначена вам.',
        user: req.session.user,
      });
    }
    const studentId = req.session.userId;
    const hw = db
      .prepare(
        `
      SELECT h.*, t.title AS topic_title
      FROM homeworks h
      JOIN topics t ON t.id = h.topic_id
      JOIN homework_assignments ha ON ha.homework_id = h.id AND ha.student_id = ?
      WHERE h.id = ?
    `
      )
      .get(studentId, homeworkId);
    if (!hw) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Домашняя работа не найдена или не назначена вам.',
        user: req.session.user,
      });
    }

    const submission = db
      .prepare('SELECT * FROM submissions WHERE homework_id = ? AND student_id = ?')
      .get(homeworkId, studentId);

    if (submission) {
      return res.redirect(`/student/homework/${homeworkId}/result`);
    }

    const tasks = db
      .prepare(
        'SELECT id, sort_order, type, prompt, options_json FROM tasks WHERE homework_id = ? ORDER BY sort_order'
      )
      .all(homeworkId)
      .map((t) => ({
        id: t.id,
        sort_order: t.sort_order,
        type: t.type,
        prompt: t.prompt,
        options: t.options_json ? JSON.parse(t.options_json) : null,
      }));

    res.render('student/homework', {
      title: hw.title,
      homework: hw,
      tasks,
    });
  });

  router.post('/homework/:id/submit', validateCsrf, (req, res) => {
    const homeworkId = parseInt(req.params.id, 10);
    if (!Number.isFinite(homeworkId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Домашняя работа не найдена или не назначена вам.',
        user: req.session.user,
      });
    }
    const studentId = req.session.userId;

    const assigned = db
      .prepare(
        'SELECT 1 FROM homework_assignments WHERE homework_id = ? AND student_id = ?'
      )
      .get(homeworkId, studentId);
    if (!assigned) {
      return res.status(403).render('error', {
        title: 'Доступ запрещён',
        message: 'Эта работа вам не назначена.',
        user: req.session.user,
      });
    }

    const existing = db
      .prepare('SELECT id FROM submissions WHERE homework_id = ? AND student_id = ?')
      .get(homeworkId, studentId);
    if (existing) {
      return res.status(400).render('error', {
        title: 'Уже сдано',
        message: 'Домашнюю работу можно сдать только один раз.',
        user: req.session.user,
      });
    }

    const tasks = db
      .prepare('SELECT * FROM tasks WHERE homework_id = ? ORDER BY sort_order')
      .all(homeworkId);

    if (tasks.length === 0) {
      return res.status(400).render('error', {
        title: 'Ошибка',
        message: 'В работе нет заданий.',
        user: req.session.user,
      });
    }

    let score = 0;
    const results = [];

    const insertSubmission = db.prepare(`
      INSERT INTO submissions (homework_id, student_id, score, max_score)
      VALUES (?, ?, ?, ?)
    `);
    const insertAnswer = db.prepare(`
      INSERT INTO submission_answers (submission_id, task_id, answer_text, selected_option_id, is_correct)
      VALUES (?, ?, ?, ?, ?)
    `);

    const tx = db.transaction(() => {
      const subId = insertSubmission.run(homeworkId, studentId, 0, tasks.length).lastInsertRowid;

      for (const task of tasks) {
        let isCorrect = 0;
        let answerText = null;
        let selectedOptionId = null;

        if (task.type === 'short') {
          const raw = String(req.body[`task_${task.id}`] || '').slice(0, 500);
          answerText = raw;
          isCorrect = answersMatch(raw, task.correct_answer) ? 1 : 0;
        } else if (task.type === 'choice') {
          selectedOptionId = String(req.body[`task_${task.id}`] || '').slice(0, 16);
          isCorrect = selectedOptionId === task.correct_option_id ? 1 : 0;
        }

        if (isCorrect) score += 1;
        insertAnswer.run(subId, task.id, answerText, selectedOptionId, isCorrect);
        results.push({ task_id: task.id, is_correct: isCorrect });
      }

      db.prepare('UPDATE submissions SET score = ? WHERE id = ?').run(score, subId);
      return subId;
    });

    tx();
    res.redirect(`/student/homework/${homeworkId}/result`);
  });

  function practiceTask(req) {
    return db.prepare(`SELECT t.id, t.type, t.prompt, t.options_json, t.correct_answer, t.correct_option_id,
      h.id AS homework_id, h.title AS homework_title, th.body AS hint
      FROM tasks t JOIN homeworks h ON h.id = t.homework_id
      JOIN homework_assignments ha ON ha.homework_id = h.id AND ha.student_id = ?
      JOIN submissions s ON s.homework_id = h.id AND s.student_id = ?
      LEFT JOIN task_hints th ON th.task_id = t.id WHERE t.id = ?`).get(req.session.userId, req.session.userId, Number(req.params.id));
  }

  function renderPractice(req, res, task, result = null) {
    const attempts = db.prepare('SELECT is_correct, created_at FROM practice_attempts WHERE student_id = ? AND task_id = ? ORDER BY id DESC LIMIT 20').all(req.session.userId, task.id);
    return res.render('student/practice', { title: 'Тренировка', task, options: task.options_json ? JSON.parse(task.options_json) : [], attempts, result });
  }

  router.get('/practice/:id', (req, res) => {
    const task = practiceTask(req);
    if (!task) return res.status(404).render('error', { title: 'Не найдено', message: 'Задание недоступно.', user: req.session.user });
    return renderPractice(req, res, task);
  });

  router.post('/practice/:id', validateCsrf, (req, res) => {
    const task = practiceTask(req);
    if (!task) return res.status(404).render('error', { title: 'Не найдено', message: 'Задание недоступно.', user: req.session.user });
    const answer = String(req.body.answer || '').slice(0, 500);
    const correct = task.type === 'short' ? answersMatch(answer, task.correct_answer) : answer === task.correct_option_id;
    db.prepare('INSERT INTO practice_attempts (student_id, task_id, is_correct) VALUES (?, ?, ?)').run(req.session.userId, task.id, correct ? 1 : 0);
    return renderPractice(req, res, task, correct);
  });

  router.get('/homework/:id/result', (req, res) => {
    const homeworkId = parseInt(req.params.id, 10);
    if (!Number.isFinite(homeworkId)) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Домашняя работа не найдена.',
        user: req.session.user,
      });
    }
    const studentId = req.session.userId;

    const hw = db
      .prepare(
        `
      SELECT h.*, t.title AS topic_title
      FROM homeworks h
      JOIN topics t ON t.id = h.topic_id
      JOIN homework_assignments ha ON ha.homework_id = h.id AND ha.student_id = ?
      WHERE h.id = ?
    `
      )
      .get(studentId, homeworkId);
    if (!hw) {
      return res.status(404).render('error', {
        title: 'Не найдено',
        message: 'Домашняя работа не найдена.',
        user: req.session.user,
      });
    }

    const submission = db
      .prepare('SELECT * FROM submissions WHERE homework_id = ? AND student_id = ?')
      .get(homeworkId, studentId);
    if (!submission) {
      return res.redirect(`/student/homework/${homeworkId}`);
    }

    const rows = db
      .prepare(
        `
      SELECT t.id, t.sort_order, t.prompt, sa.is_correct
      FROM submission_answers sa
      JOIN tasks t ON t.id = sa.task_id
      WHERE sa.submission_id = ?
      ORDER BY t.sort_order
    `
      )
      .all(submission.id);

    const planProgress = getPlanProgress(db, studentId);

    res.render('student/homework-result', {
      title: 'Результат',
      homework: hw,
      submission,
      rows,
      planProgress,
      feedback: db.prepare('SELECT body FROM submission_feedback WHERE submission_id = ?').get(submission.id),
    });
  });

  return router;
}

module.exports = { createStudentRouter };
