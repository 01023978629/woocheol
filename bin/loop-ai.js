#!/usr/bin/env node
// Starts 루프 AI on this computer and opens its screen in the browser.
//   node bin/loop-ai.js            start the program
//   node bin/loop-ai.js --no-open  start without opening the browser
//   node bin/loop-ai.js --port N   use another port (default 4310)
//   node bin/loop-ai.js doctor     check that T3 Code can be reached, then exit

import { spawn } from 'node:child_process';
import { createManager } from '../src/manager.js';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

function openBrowser(url) {
  const [cmd, cmdArgs] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // The address is printed below either way.
  }
}

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) {
  console.error(`Node.js 22 이상이 필요합니다. 지금은 ${process.versions.node}입니다.`);
  process.exit(1);
}

const store = createStore();
const manager = createManager({ store });

if (args[0] === 'doctor') {
  const settings = store.getSettings();
  const result = await manager.check(value('--project'));
  console.log(`기록 폴더: ${store.dir}`);
  if (result.practice) {
    console.log('연습 모드라 T3 Code는 확인하지 않았습니다. 화면의 연결 설정에서 연습 모드를 끄면 확인합니다.');
    process.exit(0);
  }
  console.log(`T3 명령: ${settings.t3Command} ${result.command ? `(있음${result.version ? `, ${result.version}` : ''})` : '(찾지 못함)'}`);
  console.log(`프로젝트 폴더: ${result.folder || '(정하지 않음)'}${result.folder ? (result.folderExists ? ' (있음)' : ' (찾지 못함)') : ''}`);
  console.log(`T3 Code 연결: ${result.server ? '됨' : '안 됨'}`);
  if (result.error) console.log(`이유: ${result.error.message}`);
  for (const key of ['claude', 'codex']) {
    const agent = settings.agents[key];
    console.log(`${key === 'claude' ? 'Claude' : 'Codex'}: ${agent.provider} / ${agent.model || '(모델을 정하지 않음)'}${result.found[key].length ? ` · 이 프로젝트에서 쓰인 모델: ${result.found[key].join(', ')}` : ''}`);
  }
  process.exit(result.server && result.command ? 0 : 1);
}

manager.init();
const app = createApp({ manager });
const port = await app.listen(Number(value('--port')) || Number(process.env.LOOP_AI_PORT) || 4310);
manager.scheduler.startTimer();
const url = `http://127.0.0.1:${port}/`;

console.log('루프 AI가 켜졌습니다.');
console.log(`화면: ${url}`);
console.log(`기록 폴더: ${store.dir}`);
console.log('끄려면 이 창에서 Ctrl+C를 누르세요. 예약한 루프는 이 프로그램이 켜져 있는 동안에만 돕니다.');
if (!flag('--no-open')) openBrowser(url);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  console.log('\n끄는 중입니다. 돌던 루프는 멈춘 곳이 기록되어 다음에 이어서 돌릴 수 있습니다.');
  await manager.close();
  await app.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
