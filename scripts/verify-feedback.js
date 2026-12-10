#!/usr/bin/env node
// HTTP integration on a disposable database; no user data is modified.
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const root = path.join(__dirname, '..');
const { createDemoEnvironment, names } = require('../src/demoConfig');
Object.assign(process.env, createDemoEnvironment().env);

async function main() {
  const db = await require('../src/db').getDb();
  const anna = db.prepare('SELECT id FROM users WHERE login = ?').get(names.studentA).id;
  const boris = db.prepare('SELECT id FROM users WHERE login = ?').get(names.studentB).id;
  const hw = db.prepare('SELECT homework_id FROM homework_assignments WHERE student_id = ? LIMIT 1').get(anna).homework_id;
  const sub = db.prepare('INSERT INTO submissions (homework_id, student_id, score, max_score) VALUES (?, ?, 0, 1)').run(hw, anna).lastInsertRowid;
  const task = db.prepare('INSERT INTO tasks (homework_id, type, prompt, correct_answer) VALUES (?, ?, ?, ?)').run(hw, 'short', 'Тест тренировки', '42').lastInsertRowid;
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    const role = req.headers['x-test-role'];
    const id = role === 'anna' ? anna : role === 'boris' ? boris : 1;
    req.session = { userId: id, role: role === 'teacher' ? 'teacher' : 'student', csrfToken: 'test-token', user: { role } };
    res.locals.user = req.session.user;
    res.locals.csrfToken = 'test-token';
    next();
  });
  app.use('/teacher', require('../src/routes/teacher').createTeacherRouter(db));
  app.use('/student', require('../src/routes/student').createStudentRouter(db));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const post = (role, token) => fetch(`${url}/teacher/submissions/${sub}/feedback`, {
      method: 'POST', redirect: 'manual', headers: { 'x-test-role': role, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: token, body: '<script>bad</script> Повтори задачу' })
    });
    assert.equal((await post('anna', 'test-token')).status, 403);
    assert.equal((await post('teacher', 'bad')).status, 403);
    assert.equal((await post('teacher', 'test-token')).status, 302);
    const own = await fetch(`${url}/student/homework/${hw}/result`, { headers: { 'x-test-role': 'anna' } });
    const html = await own.text();
    assert.equal(own.status, 200);
    assert.ok(html.includes('&lt;script&gt;bad&lt;/script&gt;'));
    assert.ok(!html.includes('<script>bad</script>'));
    const other = await fetch(`${url}/student/homework/${hw}/result`, { headers: { 'x-test-role': 'boris' }, redirect: 'manual' });
    assert.notEqual(other.status, 200);
    const practice = `${url}/student/practice/${task}`;
    assert.equal((await fetch(practice, { headers: { 'x-test-role': 'boris' }, redirect: 'manual' })).status, 404);
    const hint = await fetch(`${url}/teacher/tasks/${task}/hint`, { method: 'POST', redirect: 'manual', headers: { 'x-test-role': 'teacher', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: 'test-token', hint: 'Проверь вычисления' }) });
    assert.equal(hint.status, 302);
    assert.ok((await (await fetch(practice, { headers: { 'x-test-role': 'anna' } })).text()).includes('Проверь вычисления'));
    const attempt = answer => fetch(practice, { method: 'POST', headers: { 'x-test-role': 'anna', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: 'test-token', answer }) });
    assert.ok((await (await attempt('0')).text()).includes('Пока неверно'));
    assert.ok((await (await attempt('42')).text()).includes('Верно'));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_attempts WHERE task_id = ? AND student_id = ?').get(task, anna).n, 2);
    const teacherView = await fetch(`${url}/teacher/submissions/${sub}`, { headers: { 'x-test-role': 'teacher' } });
    assert.equal(teacherView.status, 200);
    assert.ok((await teacherView.text()).includes('Повторения по работе'));
    console.log('verify-feedback: access, CSRF and output escaping passed');
  } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
