#!/usr/bin/env node
/**
 * Local verification (no HTTP server, no outbound network).
 * Creates a synthetic in-memory database; never opens an existing database.
 */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('fs');
const path = require('path');
const { createDemoEnvironment, names } = require('../src/demoConfig');

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src');

function walkJsFiles(dir, out) {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, name.name);
    if (name.isDirectory()) walkJsFiles(full, out);
    else if (name.name.endsWith('.js')) out.push(full);
  }
}

function syntaxCheck() {
  const files = [];
  walkJsFiles(SRC_DIR, files);
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
}

function assertNoRemoteCdn() {
  const dirs = [
    path.join(ROOT, 'src'),
    path.join(ROOT, 'views'),
    path.join(ROOT, 'public'),
  ];
  const needle = 'cdn.jsdelivr';
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    const stack = [dir];
    while (stack.length) {
      const current = stack.pop();
      for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, ent.name);
        if (ent.isDirectory()) stack.push(full);
        else if (/\.(js|ejs|css|html|md)$/i.test(ent.name)) {
          const text = fs.readFileSync(full, 'utf8');
          assert.ok(
            !text.includes(needle),
            `Forbidden CDN reference in ${full}`
          );
        }
      }
    }
  }
}

async function main() {
  syntaxCheck();
  assertNoRemoteCdn();

  const { csrfTokensEqual } = require(path.join(ROOT, 'src', 'middleware', 'csrf'));
  assert.equal(csrfTokensEqual('token-a', 'token-a'), true);
  assert.equal(csrfTokensEqual('token-a', 'token-b'), false);
  assert.equal(csrfTokensEqual('short', 'longer'), false);

  const { answersMatch } = require(path.join(ROOT, 'src', 'lib', 'normalize'));
  assert.equal(answersMatch('11001', '11001'), true);
  assert.equal(answersMatch('4', '4'), true);
  assert.equal(answersMatch('hello', 'HELLO'), true);

  Object.assign(process.env, createDemoEnvironment().env);
  const { getDb } = require(path.join(ROOT, 'src', 'db'));
  const db = await getDb();
  const { getPlanProgress, computeItemCompletion } = require(path.join(ROOT, 'src', 'lib', 'planProgress'));
  const anna = db
    .prepare('SELECT id FROM users WHERE login = ? COLLATE NOCASE')
    .get(names.studentA);
  assert.ok(anna, 'synthetic student expected in test DB');
  const progress = getPlanProgress(db, anna.id);
  assert.ok(progress.totalCount >= 1);
  assert.equal(
    progress.percent,
    progress.totalCount === 0
      ? 0
      : Math.round((100 * progress.completedCount) / progress.totalCount)
  );
  const topic = db.prepare("INSERT INTO topics (title) VALUES (?)").run('Проверка освоения').lastInsertRowid;
  const hw = db.prepare('INSERT INTO homeworks (topic_id, title) VALUES (?, ?)').run(topic, 'Проверка').lastInsertRowid;
  db.prepare('INSERT INTO homework_assignments (homework_id, student_id) VALUES (?, ?)').run(hw, anna.id);
  db.prepare('INSERT INTO submissions (homework_id, student_id, score, max_score) VALUES (?, ?, ?, ?)').run(hw, anna.id, 0, 1);
  const item = { id: 1, topic_id: topic, topic_title: 'Проверка', teacher_passed: 0 };
  const submitted = computeItemCompletion(db, anna.id, item);
  assert.equal(submitted.homeworksComplete, true);
  assert.equal(submitted.completed, false, 'сдача с ошибками не подтверждает освоение');
  assert.equal(computeItemCompletion(db, anna.id, { ...item, teacher_passed: 1 }).completed, true);

  console.log('verify-local: all checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
