// The local web server behind the screens. It listens on this computer only (127.0.0.1).
// Every API call must carry the token that was written into the page when it was served, and the Host
// header must be this server's own, so another site open in the browser cannot drive the loops.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from './manager.js';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const STATIC = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const MAX_BODY = 1024 * 1024;

function sameToken(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    let chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY) {
        chunks.push(chunk);
        return;
      }
      // Too much: keep nothing, but let the sender finish so it can read the answer.
      tooBig = true;
      chunks = [];
      if (size > MAX_BODY * 8) req.destroy();
    });
    req.on('end', () => {
      if (tooBig) return reject(new UserError('too_large', '보낸 내용이 너무 큽니다.', 413));
      if (chunks.length === 0) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' ? value : {});
      } catch {
        reject(new UserError('bad_json', '보낸 내용을 읽지 못했습니다.'));
      }
    });
    req.on('error', reject);
    req.on('close', () => {
      if (tooBig) reject(new UserError('too_large', '보낸 내용이 너무 큽니다.', 413));
    });
  });
}

export function createApp({ manager, token = randomBytes(24).toString('hex') }) {
  const streams = new Set();
  let pending = null;

  // Changes arrive in bursts while a loop runs; the page is told at most a few times a second.
  manager.events.on('change', () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      for (const res of streams) res.write('event: change\ndata: {}\n\n');
    }, 120);
    pending.unref?.();
  });

  function send(res, status, body, headers = {}) {
    const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    });
    res.end(data);
  }

  async function api(req, res, url) {
    const path = url.pathname;
    const method = req.method;
    const parts = path.split('/').filter(Boolean); // ['api', ...]

    if (method === 'GET' && path === '/api/state') return send(res, 200, manager.state());
    if (method === 'GET' && path === '/api/summary') return send(res, 200, manager.summary(url.searchParams.get('loop')));

    if (method === 'GET' && path === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      res.write('retry: 2000\n\n');
      streams.add(res);
      const beat = setInterval(() => res.write(': beat\n\n'), 25_000);
      beat.unref?.();
      req.on('close', () => {
        clearInterval(beat);
        streams.delete(res);
      });
      return undefined;
    }

    if (parts[1] === 'runs' && parts[2]) {
      const id = parts[2];
      if (method === 'GET' && parts.length === 3) return send(res, 200, manager.getRun(id));
      if (method === 'GET' && parts.length === 5 && parts[3] === 'changes') return send(res, 200, manager.getChanges(id, parts[4]));
      if (method === 'POST' && parts.length === 4) {
        if (parts[3] === 'pause') return send(res, 200, manager.pauseRun(id));
        if (parts[3] === 'resume') return send(res, 200, manager.resumeRun(id));
        if (parts[3] === 'stop') return send(res, 200, await manager.stopRun(id));
        if (parts[3] === 'continue') return send(res, 200, manager.continueRun(id));
      }
    }

    if (parts[1] === 'loops') {
      if (method === 'POST' && parts.length === 2) return send(res, 201, manager.createLoop(await readBody(req)));
      const id = parts[2];
      if (id && method === 'PUT' && parts.length === 3) return send(res, 200, manager.updateLoop(id, await readBody(req)));
      if (id && method === 'DELETE' && parts.length === 3) {
        manager.deleteLoop(id);
        return send(res, 200, { ok: true });
      }
      if (id && method === 'POST' && parts[3] === 'start') return send(res, 201, manager.startLoop(id));
    }

    if (method === 'PUT' && path === '/api/schedule') {
      const body = await readBody(req);
      return send(res, 200, { slots: manager.setSchedule(body.slots) });
    }
    if (method === 'POST' && path === '/api/alerts/seen') return send(res, 200, manager.alertsSeen());
    if (method === 'POST' && path === '/api/alerts/test') return send(res, 201, manager.testAlert());
    if (method === 'DELETE' && path === '/api/alerts') return send(res, 200, manager.clearAlerts());
    if (method === 'PUT' && path === '/api/settings') return send(res, 200, manager.saveSettings(await readBody(req)));
    if (method === 'POST' && path === '/api/check') {
      const body = await readBody(req);
      return send(res, 200, await manager.check(body.projectPath));
    }

    return send(res, 404, { error: { code: 'not_found', message: '없는 주소입니다.' } });
  }

  const server = createServer(async (req, res) => {
    try {
      const port = server.address()?.port;
      const host = String(req.headers.host || '');
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        return send(res, 403, { error: { code: 'bad_host', message: '이 컴퓨터에서만 열 수 있습니다.' } });
      }
      const url = new URL(req.url, `http://${host}`);

      if (url.pathname.startsWith('/api/')) {
        const origin = req.headers.origin;
        if (origin && origin !== `http://${host}`) {
          return send(res, 403, { error: { code: 'bad_origin', message: '다른 사이트에서는 부를 수 없습니다.' } });
        }
        const given = req.headers['x-loop-token'] || url.searchParams.get('token');
        if (!sameToken(given, token)) {
          return send(res, 401, { error: { code: 'bad_token', message: '화면을 새로 고쳐 주세요.' } });
        }
        return await api(req, res, url);
      }

      if (req.method !== 'GET') return send(res, 405, { error: { code: 'method', message: '쓸 수 없는 방식입니다.' } });
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const html = readFileSync(join(WEB, 'index.html'), 'utf8').replace('__LOOP_TOKEN__', token);
        return send(res, 200, html, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          'Referrer-Policy': 'no-referrer',
        });
      }
      const file = STATIC[url.pathname];
      if (file) return send(res, 200, readFileSync(join(WEB, file[0])), { 'Content-Type': file[1] });
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    } catch (error) {
      if (error instanceof UserError) {
        return send(res, error.status, { error: { code: error.code, message: error.message } });
      }
      return send(res, 500, { error: { code: 'internal', message: '프로그램 안에서 오류가 났습니다.', detail: String(error?.message || error) } });
    }
  });

  return {
    token,
    server,
    /** Starts listening. When the port is taken, the next few are tried. Resolves with the port in use. */
    listen(port = 4310, tries = 20) {
      return new Promise((resolve, reject) => {
        let attempt = 0;
        const tryPort = (p) => {
          server.once('error', (error) => {
            if (error.code === 'EADDRINUSE' && port !== 0 && attempt < tries) {
              attempt += 1;
              tryPort(p + 1);
            } else reject(error);
          });
          server.listen(p, '127.0.0.1', () => {
            server.removeAllListeners('error');
            resolve(server.address().port);
          });
        };
        tryPort(port);
      });
    },
    close() {
      for (const res of streams) res.end();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
