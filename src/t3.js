// Talks to T3 Code through its own `t3 thread` command (see T3 Code's docs, "Host scripts").
// Every call starts the command, hands the message in on stdin and reads the one JSON object it prints.
//
// What `t3 thread start|send --wait --json` tells us:
//   exit 0  the agent finished, stdout holds {threadId, runId, status, reply, output?}
//   exit 1  the run failed or was stopped, or the command could not run at all (stderr says why)
//   exit 2  the agent asked a question and waits for an answer in T3 Code

import { spawn } from 'node:child_process';
import { cut } from './util.js';

const KNOWN = [
  [/No running T3 Code server/i, 'server_down', 'T3 Code가 꺼져 있습니다. T3 Code를 켠 뒤 다시 시도해 주세요.'],
  [/Could not reach the T3 Code server/i, 'server_unreachable', 'T3 Code에 연결하지 못했습니다. T3 Code가 켜져 있는지 확인해 주세요.'],
  [
    /No T3 Code project matches/i,
    'project_not_found',
    '이 폴더가 T3 Code에 프로젝트로 등록되어 있지 않습니다. T3 Code에서 폴더를 프로젝트로 추가해 주세요.',
  ],
  [/--provider and --model go together/i, 'bad_model', '에이전트와 모델을 함께 정해야 합니다. 연결 설정에서 모델을 확인해 주세요.'],
  [
    /usage limit|rate limit|quota|limit reached|out of credits|credit balance|too many requests|\b429\b/i,
    'usage_limit',
    '에이전트의 사용 한도에 닿은 것으로 보입니다. 한도가 다시 채워진 뒤 이어서 돌릴 수 있습니다.',
  ],
];

export function classify(text, fallbackCode = 'unknown') {
  const raw = String(text || '').trim();
  for (const [pattern, code, message] of KNOWN) {
    if (pattern.test(raw)) return { code, message, detail: cut(raw, 600) };
  }
  return { code: fallbackCode, message: cut(raw, 300) || 'T3 명령이 이유를 알려 주지 않고 끝났습니다.', detail: cut(raw, 600) };
}

/** cmd.exe quoting for the Windows shim (`t3.cmd`), which can only be started through a shell. */
export function quoteForCmd(arg) {
  const s = String(arg);
  if (/["%\r\n]/.test(s)) return null;
  return /^[A-Za-z0-9_\-.:\\/=]+$/.test(s) ? s : `"${s}"`;
}

function readJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Some shells print a banner first; the JSON object is then the last line.
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('{') || line.startsWith('[')) {
      try {
        return JSON.parse(line);
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

export function createT3Driver(config = {}) {
  const command = config.command || 't3';
  const prefix = config.prefixArgs || [];
  const platform = config.platform || process.platform;
  const viaShell = platform === 'win32' && !/\.exe$/i.test(command);

  function exec(args, { input, signal, timeoutMs } = {}) {
    return new Promise((resolve) => {
      let argv = [...prefix, ...args];
      let cmd = command;
      if (viaShell) {
        const quoted = argv.map(quoteForCmd);
        if (quoted.includes(null)) {
          resolve({ badArgument: true, code: null, stdout: '', stderr: '' });
          return;
        }
        argv = quoted;
        cmd = /\s/.test(command) ? `"${command}"` : command;
      }
      let child;
      try {
        child = spawn(cmd, argv, { shell: viaShell, windowsHide: true, env: { ...process.env, ...(config.env || {}) } });
      } catch (error) {
        resolve({ spawnError: error, code: null, stdout: '', stderr: '' });
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timedOut = false;
      let aborted = false;
      const done = (extra) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ stdout, stderr, timedOut, aborted, ...extra });
      };
      const onAbort = () => {
        aborted = true;
        child.kill();
      };
      const timer = timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            child.kill();
          }, timeoutMs)
        : null;
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', (error) => done({ spawnError: error, code: null }));
      child.on('close', (code) => done({ code }));
      child.stdin.on('error', () => {});
      child.stdin.end(input ?? '');
    });
  }

  function failure(res) {
    if (res.badArgument) {
      return { code: 'bad_argument', message: '폴더 경로나 이름에 따옴표(")나 % 기호가 있어 T3 명령을 부를 수 없습니다.' };
    }
    if (res.spawnError) {
      if (res.spawnError.code === 'ENOENT') {
        return {
          code: 't3_missing',
          message: `'${command}' 명령을 찾지 못했습니다. T3 Code의 설정 > About에서 t3 명령을 PATH에 추가하거나, 연결 설정에 명령의 전체 경로를 적어 주세요.`,
        };
      }
      return { code: 'unknown', message: String(res.spawnError.message || res.spawnError) };
    }
    if (res.aborted) return { code: 'aborted', message: '멈췄습니다.' };
    if (res.timedOut) return { code: 'timeout', message: '에이전트가 정해 둔 시간 안에 끝나지 않았습니다. T3 Code에서 스레드를 확인해 주세요.' };
    // On Windows a missing command is reported by the shell, not by spawn.
    if (viaShell && /is not recognized|not found/i.test(res.stderr) && !res.stdout.trim()) {
      return {
        code: 't3_missing',
        message: `'${command}' 명령을 찾지 못했습니다. T3 Code의 설정 > About에서 t3 명령을 PATH에 추가하거나, 연결 설정에 명령의 전체 경로를 적어 주세요.`,
      };
    }
    return null;
  }

  async function turn(args, { prompt, schemaPath, signal, timeoutMs }) {
    const full = [...args, '--wait', '--json'];
    if (schemaPath) full.push('--output-schema', schemaPath);
    const res = await exec(full, { input: prompt, signal, timeoutMs });
    const early = failure(res);
    if (early) return { ok: false, delivered: early.code === 'timeout', error: early };
    const data = readJson(res.stdout);
    const ids = data && typeof data === 'object' ? { threadId: data.threadId || null, runId: data.runId || null } : {};
    if (res.code === 0 && data?.status === 'completed') {
      return { ok: true, status: 'completed', ...ids, reply: data.reply || '', output: data.output, delivered: true };
    }
    if (res.code === 2 || data?.status === 'waiting') {
      return {
        ok: false,
        status: 'waiting',
        ...ids,
        delivered: true,
        error: { code: 'needs_input', message: '에이전트가 답을 기다립니다. T3 Code에서 답해 주세요.' },
      };
    }
    if (data?.threadId) {
      const text = data.error || res.stderr || `에이전트의 실행이 ${data.status || '알 수 없는'} 상태로 끝났습니다.`;
      return { ok: false, status: data.status, ...ids, delivered: true, error: classify(text, 'run_failed') };
    }
    return { ok: false, delivered: false, error: classify(res.stderr || res.stdout) };
  }

  return {
    kind: 't3',

    /** Starts a new thread in the project with the first message and waits for the agent to finish. */
    startTurn({ projectPath, title, provider, model, prompt, schemaPath, signal, timeoutMs }) {
      const args = ['thread', 'start', projectPath, '-', '--title', title];
      if (provider && model) args.push('--provider', provider, '--model', model);
      return turn(args, { prompt, schemaPath, signal, timeoutMs });
    },

    /** Sends the next message to a thread the loop already started and waits for the agent to finish. */
    sendTurn({ threadId, prompt, schemaPath, signal, timeoutMs }) {
      return turn(['thread', 'send', threadId, '-'], { prompt, schemaPath, signal, timeoutMs });
    },

    async showThread({ threadId, messages = 6 }) {
      const res = await exec(['thread', 'show', threadId, '--messages', String(messages), '--json'], { timeoutMs: 60_000 });
      const early = failure(res);
      if (early) return { ok: false, error: early };
      const data = readJson(res.stdout);
      if (res.code !== 0 || !data?.thread) return { ok: false, error: classify(res.stderr || res.stdout) };
      return {
        ok: true,
        threadId: data.thread.threadId,
        title: data.thread.title,
        status: data.thread.status,
        pending: Number(data.thread.pendingRequestCount) || 0,
        updatedAt: data.thread.updatedAt || null,
        provider: data.thread.providerInstanceId,
        model: data.thread.model,
        messages: Array.isArray(data.messages) ? data.messages.map((m) => ({ role: m.role, text: m.text || '' })) : [],
        error: data.error || null,
      };
    },

    async listThreads({ projectPath } = {}) {
      const args = ['thread', 'list', '--json'];
      if (projectPath) args.push('--project', projectPath);
      const res = await exec(args, { timeoutMs: 60_000 });
      const early = failure(res);
      if (early) return { ok: false, error: early };
      const data = readJson(res.stdout);
      if (res.code !== 0 || !Array.isArray(data)) return { ok: false, error: classify(res.stderr || res.stdout) };
      return {
        ok: true,
        threads: data.map((t) => ({
          threadId: t.threadId,
          title: t.title || '',
          status: t.status,
          provider: t.providerInstanceId || '',
          model: t.model || '',
          updatedAt: t.updatedAt || null,
        })),
      };
    },

    /** Is the command there, and does a T3 Code server answer for this folder? */
    async check({ projectPath } = {}) {
      const version = await exec(['--version'], { timeoutMs: 30_000 });
      const missing = failure(version);
      if (missing) return { ok: false, command: false, error: missing };
      // The command answered, so it is there. A build without --version simply leaves the version blank.
      const found = { command: true, version: version.code === 0 ? cut(version.stdout.trim().split(/\r?\n/)[0] || '', 60) : '' };
      const listed = await this.listThreads({ projectPath });
      if (!listed.ok) return { ok: false, ...found, error: listed.error };
      return { ok: true, ...found, threads: listed.threads };
    },
  };
}
