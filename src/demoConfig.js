'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const names = { teacher: 'demo-teacher', studentA: 'demo-student-a', studentB: 'demo-student-b' };

function createDemoEnvironment({ keep = false } = {}) {
  const passwords = {
    teacher: crypto.randomBytes(18).toString('base64url'),
    studentA: crypto.randomBytes(18).toString('base64url'),
    studentB: crypto.randomBytes(18).toString('base64url'),
  };
  const env = {
    OGE_DEMO_MODE: '1',
    OGE_DEMO_DIRECTORY: keep ? fs.mkdtempSync(path.join(os.tmpdir(), 'oge-demo-')) : '',
    OGE_DEMO_TEACHER_PASSWORD: passwords.teacher,
    OGE_DEMO_STUDENT_A_PASSWORD: passwords.studentA,
    OGE_DEMO_STUDENT_B_PASSWORD: passwords.studentB,
  };
  return { env, passwords };
}

function demoSettings() {
  if (process.env.OGE_DEMO_MODE !== '1') {
    throw new Error('Включён только демонстрационный режим. Используй npm start.');
  }
  const passwords = {
    teacher: process.env.OGE_DEMO_TEACHER_PASSWORD,
    studentA: process.env.OGE_DEMO_STUDENT_A_PASSWORD,
    studentB: process.env.OGE_DEMO_STUDENT_B_PASSWORD,
  };
  if (Object.values(passwords).some((value) => !/^[A-Za-z0-9_-]{20,60}$/.test(value || ''))) {
    throw new Error('Нужны случайные демонстрационные пароли. Используй npm start.');
  }

  let dbPath = null;
  const dir = process.env.OGE_DEMO_DIRECTORY;
  if (dir) {
    const real = fs.realpathSync(dir);
    const tmp = fs.realpathSync(os.tmpdir());
    if (path.relative(tmp, path.dirname(real)) !== '' || !/^oge-demo-[A-Za-z0-9]+$/.test(path.basename(real))) {
      throw new Error('Для демо допустима только отдельная новая временная папка.');
    }
    const candidate = path.join(real, 'app.db');
    if (fs.existsSync(candidate) || fs.existsSync(candidate + '.tmp')) {
      throw new Error('Демо не открывает ранее созданные базы.');
    }
    dbPath = candidate;
  }
  return { passwords, dbPath };
}

module.exports = { createDemoEnvironment, demoSettings, names };
