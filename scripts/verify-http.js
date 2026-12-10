'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createDemoEnvironment, names } = require('../src/demoConfig');

async function appUrl(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Local demo did not start in time')), 12000);
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('Demo unexpectedly exited: ' + code)); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.stdout.on('data', (data) => {
      output += data.toString('utf8');
      const match = output.match(/DEMO_READY (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
}

function updateCookie(response, old = '') {
  return response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0])
    .find((cookie) => cookie.startsWith('oge.sid=')) || old;
}

function readToken(html) {
  const match = html.match(/name="_csrf"\s+value="([^"]+)"/);
  assert.ok(match, 'CSRF field present');
  return match[1];
}

async function login(base, loginName, testPassword, role) {
  const page = await fetch(base + '/login');
  const token = readToken(await page.text());
  let cookie = updateCookie(page);
  const response = await fetch(base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: token, login: loginName, password: testPassword }),
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/' + role);
  cookie = updateCookie(response, cookie);
  assert.ok(cookie);
  return cookie;
}

async function run() {
  const { env, passwords } = createDemoEnvironment();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, ...env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  try {
    const base = await appUrl(child);
    assert.equal((await fetch(base + '/teacher', { redirect: 'manual' })).status, 302);
    const teacher = await login(base, names.teacher, passwords.teacher, 'teacher');
    const student = await login(base, names.studentA, passwords.studentA, 'student');
    assert.equal((await fetch(base + '/teacher', { headers: { cookie: teacher } })).status, 200);
    assert.equal((await fetch(base + '/teacher', { headers: { cookie: student }, redirect: 'manual' })).status, 403);
    const dashboard = await fetch(base + '/student', { headers: { cookie: student } });
    assert.equal(dashboard.status, 200);
    assert.ok((await dashboard.text()).includes('Учебный пример'));
    const work = await fetch(base + '/student/homework/1', { headers: { cookie: student } });
    assert.equal(work.status, 200);
    const html = await work.text();
    const token = readToken(html);
    const q = html.match(/name="(task_\d+)"/);
    assert.ok(q);
    const submit = await fetch(base + '/student/homework/1/submit', {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: student, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: token, [q[1]]: '42' }),
    });
    assert.equal(submit.status, 302);
    const result = await fetch(base + '/student/homework/1/result', { headers: { cookie: student } });
    assert.equal(result.status, 200);
    const resultHtml = await result.text();
    assert.match(resultHtml, /class="score-banner"[^>]*>[\s\S]*?<strong>1<\/strong>[\s\S]*?<strong>1<\/strong>/);
    assert.ok(resultHtml.includes('class="result-item correct"'));
    const plan = await fetch(base + '/student/plan.json', { headers: { cookie: student } });
    assert.equal(plan.status, 200);
    assert.ok(typeof (await plan.json()) === 'object');
    assert.equal((await fetch(base + '/guides', { headers: { cookie: student } })).status, 404);
    console.log('verify-http: teacher + student login, role boundary, assignment, answer, result, plan and no guides passed');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
  }
}

run().catch((err) => { console.error(err); process.exitCode = 1; });
