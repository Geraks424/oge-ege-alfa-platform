'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { createDemoEnvironment, names } = require('../src/demoConfig');

const args = new Set(process.argv.slice(2));
if ([...args].some((arg) => arg !== '--keep-synthetic-db')) {
  console.error('Поддерживается только --keep-synthetic-db для сохранения вымышленной сессии.');
  process.exitCode = 2;
} else {
  const { env, passwords } = createDemoEnvironment({ keep: args.has('--keep-synthetic-db') });
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_OPTIONS;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...cleanEnv, ...env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  let buffer = '';
  let announced = false;
  child.stdout.on('data', (data) => {
    if (announced) return;
    buffer += data.toString('utf8');
    const match = buffer.match(/DEMO_READY (http:\/\/127\.0\.0\.1:\d+)/);
    if (!match) return;
    announced = true;
    console.log('Демо платформы: ' + match[1]);
    console.log('Учитель: ' + names.teacher + ' / ' + passwords.teacher);
    console.log('Ученик:  ' + names.studentA + ' / ' + passwords.studentA);
    if (env.OGE_DEMO_DIRECTORY) {
      console.log('Отдельная временная демо-база: ' + env.OGE_DEMO_DIRECTORY);
    } else {
      console.log('Данные находятся только в памяти до остановки.');
    }
  });
  child.once('error', () => { console.error('Не удалось запустить локальное демо.'); process.exitCode = 1; });
  child.once('exit', (code) => { process.exitCode = code || 0; });
  const stop = () => child.kill();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
