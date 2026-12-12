// 루프 AI 화면. 한 장의 페이지가 서버(/api)에서 상태를 받아 그리고, 누른 것을 서버로 보냅니다.
// 에이전트가 돌려준 글은 남이 쓴 글이므로, 화면에 넣는 모든 값은 html`` 을 거치며 글자 그대로만 들어갑니다.
(() => {
  'use strict';

  const TOKEN = document.querySelector('meta[name="loop-token"]').content;
  const ORIGIN = location.origin;
  const root = document.getElementById('app');
  const DAYS = ['월', '화', '수', '목', '금', '토', '일'];
  const SUN_FIRST = ['일', '월', '화', '수', '목', '금', '토'];
  const ACTIVE = ['running', 'paused', 'waiting_input'];
  const LABEL = { claude: 'Claude', codex: 'Codex' };

  // ---------- html ----------

  class Raw {
    constructor(text) {
      this.text = text;
    }
  }
  const raw = (text) => new Raw(text);
  const esc = (value) =>
    String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function put(value) {
    if (value === null || value === undefined || value === false) return '';
    if (value instanceof Raw) return value.text;
    if (Array.isArray(value)) return value.map(put).join('');
    return esc(value);
  }
  function html(strings, ...values) {
    let out = '';
    strings.forEach((part, i) => {
      out += part;
      if (i < values.length) out += put(values[i]);
    });
    return new Raw(out);
  }
  const flag = (name, on) => raw(on ? ` ${name}` : '');

  const PATHS = {
    logo: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    dot: '<path d="M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10z" fill="currentColor"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    ring: '<path d="M12 5.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13z"/>',
    back: '<path d="M9 14l-4-4 4-4"/><path d="M5 10h10a4 4 0 0 1 0 8h-3"/>',
    square: '<path d="M7 7h10v10H7z"/>',
    warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4"/><path d="M12 17v.5"/>',
    pause: '<path d="M9 6v12M15 6v12"/>',
    play: '<path d="M7 5l11 7-11 7z"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4"/><path d="M16 3v4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    swap: '<path d="M7 4L3 8l4 4"/><path d="M3 8h14"/><path d="M17 12l4 4-4 4"/><path d="M21 16H7"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
    chart: '<path d="M3 20h18"/><path d="M6 20v-8"/><path d="M12 20V5"/><path d="M18 20v-5"/>',
    bell: '<path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  };
  function icon(name, size = 16, cls = '') {
    return raw(
      `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${cls ? ` class="${cls}"` : ''}>${PATHS[name]}</svg>`,
    );
  }

  // ---------- state ----------

  const S = {
    data: null,
    run: null,
    round: null,
    roundRun: null,
    loadError: null,
    toast: null,
    busy: false,
    confirm: null,
    check: null,
    checking: false,
    changes: null,
    stats: null,
    statsTable: false,
    alertMark: null,
    alertsNewSince: null,
    drafts: {
      newLoop: null,
      sched: { loopId: null, days: [0, 1, 2, 3, 4], hour: 9 },
      settings: null,
    },
  };

  function blankLoop() {
    return {
      name: '',
      goal: '',
      projectPath: S.data ? S.data.settings.defaultProject : '',
      first: 'claude',
      maxRounds: 3,
      capPercent: 60,
      stallStop: true,
      needTests: true,
      needZero: true,
      startNow: true,
    };
  }

  function route() {
    const [name, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
    const [arg, arg2, arg3] = rest.map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
    return { name: name || 'run', arg: arg || null, arg2: arg2 || null, arg3: arg3 || null };
  }

  function currentLoop() {
    const loops = S.data ? S.data.loops : [];
    const r = route();
    if (r.name === 'run' && r.arg) {
      const found = loops.find((l) => l.id === r.arg);
      if (found) return found;
    }
    return loops.find((l) => l.latest && ACTIVE.includes(l.latest.status)) || loops[0] || null;
  }

  function wantedRunId() {
    const r = route();
    if (r.name === 'record') return r.arg;
    if (r.name === 'run') {
      const loop = currentLoop();
      return loop && loop.latest ? loop.latest.id : null;
    }
    return null;
  }

  // ---------- server ----------

  async function api(method, path, body) {
    const res = await fetch(ORIGIN + path, {
      method,
      headers: { 'X-Loop-Token': TOKEN, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      // an empty or non-JSON answer
    }
    if (!res.ok) {
      const error = new Error((json && json.error && json.error.message) || '요청을 처리하지 못했습니다.');
      error.code = json && json.error && json.error.code;
      throw error;
    }
    return json;
  }

  /** What only one screen needs is fetched when that screen is open. */
  async function loadPage() {
    const r = route();
    if (r.name === 'changes' && r.arg && r.arg2) {
      const key = `${r.arg}/${r.arg2}`;
      try {
        const data = await api('GET', `/api/runs/${encodeURIComponent(r.arg)}/changes/${encodeURIComponent(r.arg2)}`);
        S.changes = { ...data, key };
      } catch (error) {
        S.changes = { key, error: error.message };
      }
    } else {
      S.changes = null;
    }
    if (r.name === 'stats') {
      const key = r.arg || '';
      try {
        const data = await api('GET', `/api/summary${key ? `?loop=${encodeURIComponent(key)}` : ''}`);
        S.stats = { ...data, key };
      } catch (error) {
        S.stats = { key, error: error.message };
      }
    } else {
      S.stats = null;
    }
  }

  /** Whether this browser lets a page raise the computer's own notifications: 'granted', 'denied', 'default' or 'unsupported'. */
  const noticeState = () => (typeof window.Notification === 'function' ? window.Notification.permission : 'unsupported');

  /**
   * Looks at the alerts that came with the state. Alerts that arrived since the last look are shown as a
   * message on the page and, when the person switched that on, handed to the computer's notifications.
   */
  function noteAlerts() {
    const box = S.data.alerts;
    if (S.alertMark === null) {
      // The first look: what is already there is old news.
      S.alertMark = S.data.now;
    } else {
      const fresh = box.items.filter((a) => a.showAt > S.alertMark);
      if (fresh.length) {
        S.alertMark = fresh[0].showAt;
        const text = fresh.length === 1 ? `${fresh[0].title}. ${fresh[0].text}` : `새 알림 ${fresh.length}개. 가장 최근: ${fresh[0].title}`;
        S.toast = { text, err: false };
        clearTimeout(toast.timer);
        toast.timer = setTimeout(() => {
          S.toast = null;
          render();
        }, 6000);
        if (S.data.settings.alerts.desktop && noticeState() === 'granted') {
          for (const a of fresh.slice(0, 3).reverse()) {
            try {
              new window.Notification(a.title, { body: a.text, tag: a.id });
            } catch {
              // the browser would not show it; the page still does
            }
          }
        }
      }
    }
    if (route().name === 'alerts') {
      // Opening the alerts screen counts as having seen them; what was new stays marked while the screen is open.
      if (S.alertsNewSince === null) S.alertsNewSince = box.seenAt || '';
      if (box.unread > 0) api('POST', '/api/alerts/seen').catch(() => {});
    } else {
      S.alertsNewSince = null;
    }
  }

  let loading = false;
  let again = false;
  async function refresh() {
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    try {
      S.data = await api('GET', '/api/state');
      S.loadError = null;
      noteAlerts();
      const id = wantedRunId();
      if (id) {
        try {
          S.run = await api('GET', `/api/runs/${encodeURIComponent(id)}`);
        } catch {
          S.run = null;
        }
      } else {
        S.run = null;
      }
      await loadPage();
    } catch (error) {
      S.loadError = error.message === 'Failed to fetch' || error.name === 'TypeError' ? '프로그램과 연결이 끊겼습니다. 루프 AI가 켜져 있는지 확인해 주세요.' : error.message;
    }
    loading = false;
    render();
    if (again) {
      again = false;
      refresh();
    }
  }

  function toast(text, isError) {
    S.toast = { text, err: Boolean(isError) };
    clearTimeout(toast.timer);
    toast.timer = setTimeout(
      () => {
        S.toast = null;
        render();
      },
      isError ? 8000 : 3500,
    );
    render();
  }

  /** Runs one server call from a button: one at a time, errors shown as a message. */
  async function act(work, doneText) {
    if (S.busy) return;
    S.busy = true;
    try {
      await work();
      if (doneText) toast(doneText);
    } catch (error) {
      toast(error.message, true);
    }
    S.busy = false;
    await refresh();
  }

  // ---------- words ----------

  const pad = (n) => String(n).padStart(2, '0');
  function when(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return `${d.getMonth() + 1}월 ${d.getDate()}일 ${SUN_FIRST[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function clock(iso) {
    const d = new Date(iso);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function folderName(path) {
    const parts = String(path || '').split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || '';
  }
  const roundsOf = (r) => (typeof r.round === 'number' ? r.round : r.rounds.length);

  const STOP_WORDS = {
    max_rounds: '최대 횟수에서 멈춤',
    stall: '고칠 점이 줄지 않아 멈춤',
    usage_cap: '사용량 상한에서 멈춤',
    manual: '직접 멈춤',
  };

  /** How a run reads at a glance: the mark, the long line for the header and the short one for lists. */
  function runWords(r) {
    if (!r) return { icon: 'ring', text: '아직 돌리지 않음', short: '아직 돌리지 않음' };
    const n = roundsOf(r) || 1;
    const of = `라운드 ${n} / ${Math.max(r.maxRounds, n)}`;
    switch (r.status) {
      case 'running':
        return { icon: 'dot', pulse: true, text: `${of} · 돌아가는 중`, short: `라운드 ${n} 진행 중`, result: '진행 중' };
      case 'paused':
        return { icon: 'pause', text: `${of} · 잠시 멈춤`, short: '잠시 멈춤', result: '잠시 멈춤' };
      case 'waiting_input':
        return { icon: 'dot', pulse: true, text: `${of} · 답을 기다리는 중`, short: '답을 기다리는 중', result: '답을 기다리는 중' };
      case 'passed':
        return { icon: 'check', text: `라운드 ${n}에서 통과`, short: `통과 · 라운드 ${n}`, result: '통과' };
      case 'error':
        return { icon: 'warn', err: true, text: `${of} · 오류로 멈춤`, short: '오류로 멈춤', result: '오류로 멈춤' };
      case 'interrupted':
        return { icon: 'square', text: `${of} · 프로그램이 꺼져 멈춤`, short: '꺼져서 멈춤', result: '꺼져서 멈춤' };
      default: {
        const why = STOP_WORDS[r.stopReason] || '멈춤';
        return { icon: 'square', text: `${of} · ${why}`, short: why, result: why };
      }
    }
  }

  function canContinue(r) {
    return Boolean(r) && (r.status === 'error' || r.status === 'interrupted' || (r.status === 'stopped' && ['manual', 'usage_cap'].includes(r.stopReason)));
  }

  function passSentence(l) {
    if (l.needTests && l.needZero) return '테스트 성공, 고칠 점 0건이면 통과합니다.';
    if (l.needTests) return '2번이 통과라고 판정하고 테스트가 성공하면 통과합니다.';
    if (l.needZero) return '2번이 통과라고 판정하고 고칠 점이 0건이면 통과합니다.';
    return '2번이 통과라고 판정하면 통과합니다.';
  }
  function stopSentence(l) {
    return l.stallStop
      ? `${l.maxRounds}번을 다 돌거나, 사용량이 상한 ${l.capPercent}%에 닿거나, 고칠 점이 줄지 않으면 멈춥니다.`
      : `${l.maxRounds}번을 다 돌거나, 사용량이 상한 ${l.capPercent}%에 닿으면 멈춥니다.`;
  }
  function agentsOf(first) {
    const second = first === 'codex' ? 'claude' : 'codex';
    return { builder: first === 'codex' ? 'codex' : 'claude', reviewer: second };
  }

  // ---------- frame ----------

  function frame(active, head, body) {
    const d = S.data;
    const loops = d.loops;
    const shown = currentLoop();
    const theme = d.settings.theme;
    const nav = [
      ['run', '#/run', 'play', '루프 실행'],
      ['schedule', '#/schedule', 'cal', '요일·시간 예약'],
      ['history', '#/history', 'clock', '실행 기록'],
      ['alerts', '#/alerts', 'bell', '알림 설정'],
      ['connect', '#/connect', 'link', '연결 설정'],
    ];
    const unread = d.alerts.unread;
    const project = (shown && shown.projectPath) || d.settings.defaultProject;
    const agentLine = (key, n) => html`<div class="agent-line">
      <b class="num ${key}">${n}</b><span>${LABEL[key]} · ${d.settings.practice ? '연습 모드' : d.settings.agents[key].model || '모델을 정하지 않음'}</span>
    </div>`;
    return html`<div class="frame">
        <nav class="side" aria-label="루프 AI 메뉴">
          <div class="brand">
            ${icon('logo', 24)}<b>루프 AI</b>
            <button class="icon-btn" type="button" data-act="theme" aria-label="${theme === 'dark' ? '밝게 보기' : '어둡게 보기'}" title="${theme === 'dark' ? '밝게 보기' : '어둡게 보기'}">
              ${icon(theme === 'dark' ? 'sun' : 'moon', 20)}
            </button>
          </div>
          <a class="new-loop" href="#/new"${flag('aria-current="page"', active === 'new')}>${icon('plus', 18)}<span>새 루프 만들기</span></a>
          <div class="nav">
            ${nav.map(
              ([key, href, ic, label]) => html`<a href="${href}"${flag('aria-current="page"', active === key)}>
                ${icon(ic, 18)}<span>${label}</span>${key === 'alerts' && unread > 0 ? html`<span class="count" aria-label="새 알림 ${unread}개">${unread > 99 ? '99+' : unread}</span>` : ''}
              </a>`,
            )}
          </div>
          ${loops.length
            ? html`<div class="nav loops">
                <div class="eyebrow">루프</div>
                ${loops.map((l) => {
                  const w = runWords(l.latest);
                  const on = active === 'run' && shown && shown.id === l.id;
                  return html`<a href="#/run/${l.id}"${flag('aria-current="true"', on)}>
                    ${icon(w.icon, 16, w.pulse ? 'pulse' : '')}
                    <span><span class="name">${l.name}</span> <span class="sub">${w.short}</span></span>
                  </a>`;
                })}
              </div>`
            : ''}
          <div class="side-foot">
            <div class="eyebrow">T3 CODE 프로젝트</div>
            <div class="folder">${project ? folderName(project) : '폴더를 정하지 않음'}</div>
            ${agentLine('claude', 1)}${agentLine('codex', 2)}
            <div>이번 주 사용량 ${d.usage.percent}% · ${d.usage.turns} / ${d.usage.budget}번</div>
          </div>
        </nav>
        <main class="main">${head}${body}</main>
      </div>
      ${S.toast ? html`<div class="toast${S.toast.err ? ' err' : ''}" role="status">${S.toast.text}</div>` : ''}`;
  }

  function header(eyebrow, title, tools) {
    return html`<header class="head">
      <div class="title">
        <div class="eyebrow">${eyebrow}</div>
        <h1>${title}</h1>
      </div>
      <div class="tools">${tools}</div>
    </header>`;
  }

  function projectEyebrow(path) {
    const name = folderName(path);
    return `T3 CODE${name ? ` · ${name}` : ''}${S.data.settings.practice ? ' · 연습 모드' : ''}`;
  }

  function stepper(label, value, down, up, text) {
    return html`<span class="stepper" role="group" aria-label="${label}">
      <button type="button" data-act="${down.act}" data-arg="${down.arg}" aria-label="${label} 줄이기"${flag('disabled', down.off)}>${icon('minus', 18)}</button>
      <output aria-live="polite">${text || value}</output>
      <button type="button" data-act="${up.act}" data-arg="${up.arg}" aria-label="${label} 늘리기"${flag('disabled', up.off)}>${icon('plus', 18)}</button>
    </span>`;
  }

  // ---------- 루프 실행 ----------

  function stepState(step, role, live) {
    const busy = role === 'builder' ? '만드는 중' : '검토 중';
    if (!step || step.state === 'pending') return { icon: 'ring', text: '대기' };
    if (step.state === 'done') return { icon: 'check', text: '끝남' };
    if (step.state === 'error') return { icon: 'warn', text: '오류', bad: true };
    if (step.state === 'running' && live) {
      if (step.retry) return { icon: 'dot', pulse: true, text: `다시 시도하는 중 (${step.retry.attempt} / ${step.retry.of})`, now: true };
      return { icon: 'dot', pulse: true, text: busy, now: true };
    }
    return { icon: 'square', text: '멈춤' };
  }

  function flowCards(run, round, agents) {
    const live = Boolean(run) && ACTIVE.includes(run.status);
    const isLast = Boolean(run) && round && round.n === run.rounds.length;
    const b = stepState(round && round.builder, 'builder', live && isLast);
    const r = stepState(round && round.reviewer, 'reviewer', live && isLast);
    const waiting = live && run.status === 'waiting_input' && run.waiting;
    if (waiting && isLast) {
      const target = run.waiting.role === 'builder' ? b : r;
      target.text = '답을 기다리는 중';
    }
    const verdict = !round || !round.result ? { icon: 'ring', text: '기다리는 중' } : round.result === 'pass' ? { icon: 'check', text: '통과' } : { icon: 'back', text: '되돌림' };
    const card = (n, key, what, st) => html`<div class="step ${key}${st.now ? ' now' : ''}${st.bad ? ' bad' : ''}">
      <div class="top"><span class="who">${n} · ${LABEL[key].toUpperCase()}</span> ${st.now ? html`<span class="now-tag">지금</span>` : ''}</div>
      <b>${what}</b>
      <div class="state">${icon(st.icon, 14, st.pulse ? 'pulse' : '')}<span>${st.text}</span></div>
    </div>`;
    return html`<div class="field">
      <div class="flow">
        ${card(1, agents.builder, '만들기', b)}
        <span class="chev">${icon('chev', 20)}</span>
        ${card(2, agents.reviewer, '검토하기', r)}
        <span class="chev">${icon('chev', 20)}</span>
        <div class="step">
          <div class="top"><span class="who">판정</span></div>
          <b>통과?</b>
          <div class="state">${icon(verdict.icon, 14)}<span>${verdict.text}</span></div>
        </div>
      </div>
      <div class="hint">${icon('back', 16)}<span>통과하지 못하면 고칠 점을 들고 1번으로 되돌아갑니다.</span></div>
    </div>`;
  }

  function roundPicker(run, selected) {
    const total = Math.max(run.maxRounds, run.rounds.length);
    const live = ACTIVE.includes(run.status);
    const buttons = [];
    for (let n = 1; n <= total; n += 1) {
      const round = run.rounds[n - 1];
      let mark = { icon: 'ring', text: '대기' };
      if (round) {
        if (round.result === 'pass') mark = { icon: 'check', text: '통과' };
        else if (round.result === 'back') mark = { icon: 'back', text: '되돌림' };
        else if (live) mark = { icon: 'dot', pulse: true, text: '진행 중' };
        else if (run.status === 'error') mark = { icon: 'warn', text: '오류' };
        else mark = { icon: 'square', text: '멈춤' };
      }
      buttons.push(html`<button class="round-btn" type="button" data-act="round" data-arg="${n}" aria-pressed="${selected === n}"${flag('disabled', !round)}>
        ${icon(mark.icon, 16, mark.pulse ? 'pulse' : '')}<b>라운드 ${n}</b> <span>${mark.text}</span>
      </button>`);
    }
    return html`<div class="rounds" role="group" aria-label="라운드 고르기">${buttons}</div>`;
  }

  function longText(text) {
    const value = String(text || '').trim();
    if (value.length <= 700) return html`<p class="reply">${value}</p>`;
    return html`<p class="reply">${value.slice(0, 600)}…</p>
      <details><summary>전체 보기</summary><p class="reply">${value}</p></details>`;
  }

  function panes(run, round, agents) {
    const live = ACTIVE.includes(run.status) && round.n === run.rounds.length;
    const b = round.builder;
    const r = round.reviewer;
    const files = b.files;
    const verdict = r.verdict;
    const builderBody =
      b.state === 'done'
        ? longText(b.reply || '요약 없이 끝났습니다.')
        : b.state === 'running' && live
          ? html`<p class="soft">${round.n === 1 ? '목표에 맞춰 만드는 중입니다.' : '되돌아온 고칠 점을 고치는 중입니다.'}</p>`
          : b.state === 'error'
            ? html`<p class="soft">오류로 끝나지 못했습니다.</p>`
            : html`<p class="soft">아직 시작하지 않았습니다.</p>`;
    const changesHref = `#/changes/${run.id}/${round.n}`;
    const fileCells = (f) => html`<span class="path">${f.path}</span>
      <span class="plus">${typeof f.added === 'number' ? `+${f.added}` : f.state === '??' || f.state === 'new' ? '새 파일' : ''}</span>
      <span class="minus">${f.removed ? `−${f.removed}` : f.state === 'deleted' && typeof f.removed !== 'number' ? '지움' : ''}</span>`;
    const fileRows = files
      ? html`<div class="rows">
          ${files.files.map((f) =>
            files.view
              ? html`<a class="file-row" href="${changesHref}/${encodeURIComponent(f.path)}" aria-label="${f.path} 변경 내용 보기">${fileCells(f)}</a>`
              : html`<div class="file-row">${fileCells(f)}</div>`,
          )}
          ${files.total > files.files.length ? html`<div class="placeholder">그 밖에 ${files.total - files.files.length}개가 더 있습니다.</div>` : ''}
          ${files.view && files.total === 0 ? html`<div class="placeholder">이 라운드에서 바뀐 파일이 없습니다.</div>` : ''}
          ${files.view && files.total > 0 ? html`<div class="acts"><a class="btn" href="${changesHref}">${icon('file', 18)}<span>변경 내용 보기</span></a></div>` : ''}
        </div>`
      : '';
    const prev = run.rounds[round.n - 2];
    const reviewBody = verdict
      ? html`<p class="reply">${verdict.summary || (round.result === 'pass' ? '고칠 점이 없습니다.' : '검토가 끝났습니다.')}</p>
          <div class="rows">
            ${round.carry && round.carry.length
              ? round.carry.map(
                  (f, i) => html`<div class="finding">
                    <span class="n">${i + 1}</span>
                    <span class="what">${f.text}${f.file ? html`<span class="where">${f.file}</span>` : ''}</span>
                  </div>`,
                )
              : html`<div class="placeholder">고칠 점이 없습니다.</div>`}
          </div>
          <div class="tests-line">
            ${icon(verdict.testsPassed === true ? 'check' : verdict.testsPassed === false ? 'warn' : 'ring', 14)}
            <span>${verdict.testsPassed === true ? '테스트 성공' : verdict.testsPassed === false ? '테스트 실패' : '테스트 결과 없음'}${verdict.testsSummary ? ` · ${verdict.testsSummary}` : ''}</span>
          </div>`
      : html`<p class="soft">
            ${r.state === 'running' && live
              ? '바뀐 내용을 읽고 테스트를 돌리는 중입니다.'
              : r.state === 'error'
                ? '오류로 검토를 끝내지 못했습니다.'
                : '1번이 끝나면 검토를 시작합니다.'}
          </p>
          <div class="rows"><div class="placeholder">검토가 끝나면 고칠 점이 여기에 적힙니다.</div></div>`;
    return html`<div class="grid-2">
      <section class="panel" aria-labelledby="pane-1">
        <div class="panel-head">
          <h2 id="pane-1" class="${agents.builder}">1 · ${LABEL[agents.builder].toUpperCase()}가 만든 것</h2>
          <span class="small dim">${files ? `바뀐 파일 ${files.total}개` : ''}</span>
        </div>
        ${prev && prev.carry && prev.carry.length ? html`<p class="small soft">되돌아온 고칠 점 ${prev.carry.length}건을 받았습니다.</p>` : ''}
        ${builderBody}${fileRows}
      </section>
      <section class="panel" aria-labelledby="pane-2">
        <div class="panel-head">
          <h2 id="pane-2" class="${agents.reviewer}">2 · ${LABEL[agents.reviewer].toUpperCase()}가 검토한 것</h2>
          <span class="small dim">${round.carry ? `고칠 점 ${round.carry.length}건` : ''}</span>
        </div>
        ${reviewBody}
      </section>
    </div>`;
  }

  function runBanner(loop, run, readOnly) {
    if (!run) return '';
    const who = (role) => `${role === 'builder' ? '1번' : '2번'} ${run.agents[role].label}`;
    const again = !readOnly && loop ? html`<button class="btn" type="button" data-act="start" data-arg="${loop.id}">처음부터 새로 돌리기</button>` : '';
    const go = !readOnly ? html`<button class="btn primary" type="button" data-act="continue" data-arg="${run.id}">${icon('play', 18)}<span>이어서 돌리기</span></button>` : '';
    if (run.status === 'waiting_input' && run.waiting) {
      return html`<div class="banner" role="status">
        <h2>${icon('dot', 18, 'pulse')}<span>${who(run.waiting.role)}가 답을 기다립니다</span></h2>
        <p>T3 Code에서 이 루프의 스레드를 열어 답해 주세요. 답하면 루프가 알아서 이어집니다.</p>
        <p class="small soft">스레드 이름은 "루프 AI ${run.loopName}"로 시작하고 ${run.tag}로 끝납니다.</p>
      </div>`;
    }
    if (run.status === 'paused') {
      return html`<div class="banner" role="status">
        <h2>${icon('pause', 18)}<span>잠시 멈췄습니다</span></h2>
        <p>이어서 하기를 누르면 멈춘 다음 차례부터 다시 돕니다.</p>
      </div>`;
    }
    if (run.status === 'running' && run.pauseAsked) {
      return html`<div class="banner" role="status">
        <h2>${icon('pause', 18)}<span>이번 차례가 끝나면 멈춥니다</span></h2>
        <p>에이전트가 하던 일은 끝까지 하고, 다음 차례로 넘어가지 않습니다.</p>
      </div>`;
    }
    if (run.status === 'passed') {
      return html`<div class="banner" role="status">
        <h2>${icon('check', 18)}<span>라운드 ${run.rounds.length}에서 통과했습니다</span></h2>
        <p>바뀐 내용은 프로젝트 폴더에 그대로 있습니다. 커밋과 PR은 하지 않았으니, 확인한 뒤 직접 해 주세요.</p>
      </div>`;
    }
    if (run.status === 'error' && run.error) {
      const where = run.error.role ? `${who(run.error.role)}에서 문제가 생겨 라운드 ${run.error.round}에서 멈췄습니다` : '프로그램 안에서 문제가 생겨 멈췄습니다';
      return html`<div class="banner err" role="alert">
        <h2>${icon('warn', 18)}<span>${where}</span></h2>
        <p>${run.error.message}</p>
        <p class="small soft">${when(run.error.at)} · 지금까지 바뀐 내용과 검토는 그대로 남아 있습니다.</p>
        <div class="acts">${go}${again}<a class="link-btn" href="#/connect">연결 설정 열기</a></div>
      </div>`;
    }
    if (run.status === 'interrupted') {
      return html`<div class="banner" role="status">
        <h2>${icon('square', 18)}<span>프로그램이 꺼져 라운드 ${run.rounds.length || 1}에서 멈췄습니다</span></h2>
        <p>이어서 돌리면 멈춘 곳부터 다시 합니다. 그사이 에이전트가 끝낸 일이 있으면 그대로 이어받습니다.</p>
        <div class="acts">${go}${again}</div>
      </div>`;
    }
    if (run.status === 'stopped') {
      const last = run.rounds[run.rounds.length - 1];
      const left = last && last.carry ? last.carry.length : null;
      const text = {
        max_rounds: [`최대 횟수 ${run.rounds.length}번을 다 돌아 멈췄습니다`, left ? `고칠 점 ${left}건이 남았습니다. 최대 횟수를 늘려 새로 돌리거나, 남은 것을 직접 확인해 주세요.` : '통과하지 못한 채 끝났습니다.'],
        stall: ['고칠 점이 줄지 않아 멈췄습니다', `라운드 ${run.rounds.length}에서도 고칠 점이 ${left}건으로 그대로입니다. 목표를 더 구체적으로 적거나 남은 것을 직접 확인해 주세요.`],
        usage_cap: [`사용량이 상한 ${run.capPercent}%에 닿아 멈췄습니다`, '상한을 올리거나 다음 주에 이어서 돌릴 수 있습니다.'],
        manual: ['직접 멈췄습니다', '이어서 돌리면 멈춘 곳부터 다시 합니다. 멈추기 전에 에이전트가 하던 일은 T3 Code에서 끝까지 진행됐을 수 있습니다.'],
      }[run.stopReason] || ['멈췄습니다', ''];
      return html`<div class="banner" role="status">
        <h2>${icon('square', 18)}<span>${text[0]}</span></h2>
        <p>${text[1]}</p>
        <div class="acts">${canContinue(run) ? go : ''}${again}</div>
      </div>`;
    }
    return '';
  }

  function loopSettings(loop) {
    const u = S.data.usage;
    const check = (field, label) => html`<label class="check">
      <input type="checkbox" data-commit="loopFlag" data-arg="${loop.id}:${field}"${flag('checked', loop[field])}><span>${label}</span>
    </label>`;
    return html`<section class="panel" aria-labelledby="loop-set">
      <h2 id="loop-set">루프 설정</h2>
      <div class="setting">
        <div><b>최대 횟수</b> <span class="small soft">다 돌면 멈춤</span></div>
        ${stepper(
          '최대 횟수',
          loop.maxRounds,
          { act: 'loopStep', arg: `${loop.id}:maxRounds:-1`, off: loop.maxRounds <= 2 },
          { act: 'loopStep', arg: `${loop.id}:maxRounds:1`, off: loop.maxRounds >= 9 },
        )}
      </div>
      <div class="setting">
        <div><b>사용량 상한</b> <span class="small soft">지금 ${u.percent}% 사용</span></div>
        ${stepper(
          '사용량 상한',
          loop.capPercent,
          { act: 'loopStep', arg: `${loop.id}:capPercent:-10`, off: loop.capPercent <= 10 },
          { act: 'loopStep', arg: `${loop.id}:capPercent:10`, off: loop.capPercent >= 100 },
          `${loop.capPercent}%`,
        )}
      </div>
      <progress max="100" value="${Math.min(100, u.percent)}" aria-label="이번 주 사용량 ${u.percent}%"></progress>
      <div>
        ${check('needTests', '테스트가 성공해야 통과')}${check('needZero', '고칠 점이 0건이어야 통과')}${check('stallStop', '고칠 점이 줄지 않으면 멈추기')}
      </div>
      <p class="small soft">${passSentence(loop)} ${stopSentence(loop)}</p>
      <p class="small soft">커밋과 PR은 하지 않습니다. 바뀐 내용은 프로젝트 폴더에 그대로 둡니다.</p>
      <p class="small dim">사용량은 이 프로그램이 이번 주에 에이전트를 부른 횟수(${u.turns}번)를 주간 예산(${u.budget}번)과 견준 값입니다.</p>
    </section>`;
  }

  function runLog(run) {
    if (!run || !run.log.length) return '';
    const items = run.log.slice(-14);
    return html`<section class="panel" aria-labelledby="run-log">
      <div class="panel-head"><h2 id="run-log">무슨 일이 있었나</h2><span class="small dim">${when(run.startedAt)} 시작</span></div>
      <ol class="log">
        ${items.map((entry) => html`<li><time datetime="${entry.at}">${clock(entry.at)}</time><span>${entry.text}</span></li>`)}
      </ol>
    </section>`;
  }

  function viewRun() {
    const loop = currentLoop();
    if (!loop) return viewEmpty();
    const run = S.run && S.run.loopId === loop.id ? S.run : null;
    const live = Boolean(run) && ACTIVE.includes(run.status);
    const words = runWords(run);
    const agents = run ? { builder: run.agents.builder.key, reviewer: run.agents.reviewer.key } : agentsOf(loop.first);

    if (run && S.roundRun !== run.id) {
      S.roundRun = run.id;
      S.round = null;
    }
    const lastN = run ? run.rounds.length : 0;
    const selected = run && S.round && S.round <= lastN ? S.round : lastN;
    const round = run ? run.rounds[selected - 1] : null;

    let tools;
    if (live) {
      const pausing = run.status === 'paused' || run.pauseAsked;
      tools = html`<span class="pill" aria-live="polite">${icon(words.icon, 14, words.pulse ? 'pulse' : '')}<span>${words.text}</span></span>
        ${pausing
          ? html`<button class="btn primary" type="button" data-act="resume" data-arg="${run.id}">${icon('play', 18)}<span>이어서 하기</span></button>`
          : html`<button class="btn primary" type="button" data-act="pause" data-arg="${run.id}">${icon('pause', 18)}<span>일시정지</span></button>`}
        <button class="btn danger" type="button" data-act="stop" data-arg="${run.id}">${icon('square', 18)}<span>멈추기</span></button>`;
    } else {
      tools = html`<span class="pill${words.err ? ' err' : ''}" aria-live="polite">${icon(words.icon, 14)}<span>${words.text}</span></span>
        ${canContinue(run)
          ? ''
          : html`<button class="btn primary" type="button" data-act="start" data-arg="${loop.id}"${flag('disabled', loop.blockers.length > 0)}>
              ${icon('play', 18)}<span>${run ? '다시 돌리기' : '시작'}</span>
            </button>`}`;
    }

    const blockers =
      !live && loop.blockers.length
        ? html`<div class="banner" role="status">
            <h2>${icon('link', 18)}<span>시작하려면 먼저 정해 주세요</span></h2>
            ${loop.blockers.map((b) => html`<p>${b.message}</p>`)}
            <div class="acts"><a class="btn" href="#/connect">연결 설정 열기</a></div>
          </div>`
        : '';

    const body = html`<div class="body">
      ${blockers}${runBanner(loop, run, false)}
      <div class="field">
        <label class="eyebrow" for="goal">목표</label>
        <input class="input" id="goal" type="text" value="${loop.goal}" data-commit="saveGoal" data-arg="${loop.id}" maxlength="4000"${flag('disabled', live)}>
        ${live ? html`<span class="help">돌아가는 동안에는 목표를 바꿀 수 없습니다.</span>` : ''}
      </div>
      ${flowCards(run, round, agents)}
      ${run && run.rounds.length ? roundPicker(run, selected) : ''}
      ${run && round ? panes(run, round, agents) : ''}
      <div class="grid-2">
        ${loopSettings(loop)}
        ${runLog(run) ||
        html`<section class="panel">
          <h2>이렇게 돌아갑니다</h2>
          <p>시작을 누르면 1번 ${LABEL[agents.builder]}가 목표대로 만들고, 2번 ${LABEL[agents.reviewer]}가 검토합니다. 통과할 때까지 둘이 번갈아 돕니다.</p>
          <p class="small soft">두 에이전트는 T3 Code의 이 프로젝트에 새 스레드를 하나씩 만들어 일합니다.</p>
        </section>`}
      </div>
      <div class="acts">
        ${S.confirm === `loop:${loop.id}`
          ? html`<span>이 루프와 예약을 지울까요? 실행 기록은 남습니다.</span>
              <button class="btn danger" type="button" data-act="deleteLoop" data-arg="${loop.id}">지우기</button>
              <button class="btn quiet" type="button" data-act="confirm" data-arg="">취소</button>`
          : html`<button class="link-btn" type="button" data-act="confirm" data-arg="loop:${loop.id}"${flag('disabled', live)}>이 루프 지우기</button>`}
      </div>
    </div>`;
    return frame('run', header(projectEyebrow(loop.projectPath), loop.name, tools), body);
  }

  function viewEmpty() {
    const samples = ['버그 하나 고치기', '테스트 더하기', '문구 정리하기'];
    const s = S.data.settings;
    const ready = s.practice || (s.agents.claude.model && s.agents.codex.model && s.defaultProject);
    const body = html`<div class="body">
      <div class="field">
        <div class="flow">
          <div class="step claude"><div class="top"><span class="who">1 · CLAUDE</span></div><b>만들기</b></div>
          <span class="chev">${icon('chev', 20)}</span>
          <div class="step codex"><div class="top"><span class="who">2 · CODEX</span></div><b>검토하기</b></div>
          <span class="chev">${icon('chev', 20)}</span>
          <div class="step"><div class="top"><span class="who">판정</span></div><b>통과?</b></div>
        </div>
        <div class="hint">${icon('back', 16)}<span>통과하지 못하면 고칠 점을 들고 1번으로 되돌아갑니다.</span></div>
      </div>
      <div class="grid-2">
        <section class="panel">
          <p class="big">아직 루프가 없습니다</p>
          <p>목표를 한 줄 적으면 1번 Claude가 만들고 2번 Codex가 검토합니다. 통과할 때까지 둘이 번갈아 돌립니다.</p>
          <div class="eyebrow">이런 목표로 시작해 보기</div>
          <div class="chips">${samples.map((text) => html`<button class="chip" type="button" data-act="sample" data-arg="${text}">${text}</button>`)}</div>
          <div class="acts"><a class="btn primary" href="#/new">${icon('plus', 18)}<span>첫 루프 만들기</span></a></div>
        </section>
        <section class="panel">
          <h2>시작 전 확인</h2>
          ${s.practice
            ? html`<p>지금은 연습 모드입니다. 에이전트를 부르지 않고, 꾸며 낸 답으로 화면과 흐름만 보여 줍니다.</p>`
            : html`<dl class="kv">
                <dt>프로젝트 폴더</dt><dd>${s.defaultProject || '정하지 않음'}</dd>
                <dt>1 Claude</dt><dd>${s.agents.claude.model || '모델을 정하지 않음'}</dd>
                <dt>2 Codex</dt><dd>${s.agents.codex.model || '모델을 정하지 않음'}</dd>
              </dl>`}
          <p class="small soft">${ready ? '준비됐습니다. 바로 첫 루프를 만들 수 있습니다.' : '연결 설정에서 폴더와 두 에이전트의 모델을 정하면 실제로 돌릴 수 있습니다.'}</p>
          <div class="acts"><a class="btn" href="#/connect">연결 설정 열기</a></div>
        </section>
      </div>
    </div>`;
    return frame('run', header(projectEyebrow(s.defaultProject), '루프 실행', html`<span class="pill">루프 0개</span>`), body);
  }

  // ---------- 실행 기록 한 건 ----------

  function viewRecord() {
    const run = S.run;
    if (!run) {
      return frame('history', header('실행 기록', '기록을 찾지 못했습니다', ''), html`<div class="body"><a class="btn" href="#/history">실행 기록으로 돌아가기</a></div>`);
    }
    const loop = S.data.loops.find((l) => l.id === run.loopId) || null;
    const words = runWords(run);
    const agents = { builder: run.agents.builder.key, reviewer: run.agents.reviewer.key };
    if (S.roundRun !== run.id) {
      S.roundRun = run.id;
      S.round = null;
    }
    const lastN = run.rounds.length;
    const selected = S.round && S.round <= lastN ? S.round : lastN;
    const round = run.rounds[selected - 1];
    const tools = html`<span class="pill${words.err ? ' err' : ''}">${icon(words.icon, 14, words.pulse ? 'pulse' : '')}<span>${words.text}</span></span>
      <a class="btn" href="#/history">실행 기록으로 돌아가기</a>`;
    const body = html`<div class="body">
      ${runBanner(loop, run, true)}
      <section class="panel">
        <h2>이 실행</h2>
        <dl class="kv">
          <dt>목표</dt><dd>${run.goal}</dd>
          <dt>시작</dt><dd>${when(run.startedAt)} · ${run.trigger === 'schedule' ? '예약으로 시작' : '직접 시작'}${run.practice ? ' · 연습 모드' : ''}</dd>
          <dt>끝</dt><dd>${run.endedAt ? when(run.endedAt) : '아직 돌아가는 중'}</dd>
          <dt>에이전트 호출</dt><dd>${run.turnsUsed}번</dd>
          <dt>폴더</dt><dd>${run.projectPath}</dd>
        </dl>
        ${loop ? html`<div class="acts"><a class="link-btn" href="#/run/${loop.id}">이 루프의 실행 화면 열기</a></div>` : ''}
      </section>
      ${flowCards(run, round, agents)}
      ${lastN ? roundPicker(run, selected) : ''}
      ${round ? panes(run, round, agents) : ''}
      ${runLog(run)}
    </div>`;
    return frame('history', header(`실행 기록 · ${when(run.startedAt)}`, run.loopName, tools), body);
  }

  // ---------- 새 루프 만들기 ----------

  function viewNew() {
    if (!S.drafts.newLoop) S.drafts.newLoop = blankLoop();
    const d = S.drafts.newLoop;
    const a = agentsOf(d.first);
    const name = d.name.trim() || d.goal.trim().split('\n')[0].slice(0, 24);
    const ok = d.goal.trim() && d.projectPath.trim();
    const check = (field, label) => html`<label class="check"><input type="checkbox" data-bind="newLoop.${field}"${flag('checked', d[field])}><span>${label}</span></label>`;
    const tools = html`<a class="btn quiet" href="#/run">취소</a>
      <button class="btn primary" type="button" data-act="createLoop"${flag('disabled', !ok || S.busy)}>루프 만들기</button>`;
    const body = html`<div class="body">
      <div class="grid-2">
        <div class="stack">
          <div class="field">
            <div class="row"><label class="eyebrow" for="nl-name">루프 이름</label><span class="small dim">${d.name.length}자</span></div>
            <input class="input" id="nl-name" type="text" maxlength="60" value="${d.name}" data-bind="newLoop.name" placeholder="비워 두면 목표의 앞부분을 씁니다">
          </div>
          <div class="field">
            <div class="row"><label class="eyebrow" for="nl-goal">목표</label><span class="small dim">${d.goal.length}자</span></div>
            <textarea class="textarea" id="nl-goal" maxlength="4000" data-bind="newLoop.goal" placeholder="예: 설정 화면에 회원 탈퇴 버튼과 확인 창을 추가해 줘">${d.goal}</textarea>
          </div>
          <div class="field">
            <label class="eyebrow" for="nl-path">프로젝트 폴더</label>
            <input class="input mono" id="nl-path" type="text" maxlength="600" value="${d.projectPath}" data-bind="newLoop.projectPath" placeholder="예: C:\\work\\my-app 또는 /Users/me/my-app" spellcheck="false">
            <span class="help">T3 Code에 프로젝트로 추가해 둔 폴더의 전체 경로입니다. 두 에이전트가 이 폴더에서 일합니다.</span>
          </div>
          <div class="field">
            <div class="row"><span class="eyebrow">역할</span>
              <button class="link-btn" type="button" data-act="swapRoles">${icon('swap', 16)}<span>1번과 2번 바꾸기</span></button>
            </div>
            <div class="roles">
              <div class="role ${a.builder}"><span class="eyebrow">1번 · 만들기</span> <b>${LABEL[a.builder]}</b> <span class="small soft">코드를 쓰고, 되돌아온 고칠 점을 고칩니다.</span></div>
              <div class="role ${a.reviewer}"><span class="eyebrow">2번 · 검토하기</span> <b>${LABEL[a.reviewer]}</b> <span class="small soft">바뀐 내용을 읽고, 테스트를 돌리고, 고칠 점을 적습니다.</span></div>
            </div>
          </div>
          <section class="panel">
            <h2>통과 조건</h2>
            <div>${check('needTests', '테스트가 성공해야 통과')}${check('needZero', '고칠 점이 0건이어야 통과')}</div>
          </section>
          <section class="panel">
            <h2>멈춤 조건</h2>
            <div class="setting">
              <div><b>최대 횟수</b> <span class="small soft">다 돌면 멈춤</span></div>
              ${stepper('최대 횟수', d.maxRounds, { act: 'draftStep', arg: 'maxRounds:-1', off: d.maxRounds <= 2 }, { act: 'draftStep', arg: 'maxRounds:1', off: d.maxRounds >= 9 })}
            </div>
            <div class="setting">
              <div><b>사용량 상한</b> <span class="small soft">주간 예산 대비 · 지금 ${S.data.usage.percent}% 사용</span></div>
              ${stepper('사용량 상한', d.capPercent, { act: 'draftStep', arg: 'capPercent:-10', off: d.capPercent <= 10 }, { act: 'draftStep', arg: 'capPercent:10', off: d.capPercent >= 100 }, `${d.capPercent}%`)}
            </div>
            <div>${check('stallStop', '고칠 점이 줄지 않으면 멈추기')}</div>
          </section>
          <div class="field">
            <span class="eyebrow">시작</span>
            <div class="radio-row" role="group" aria-label="시작">
              <button class="chip" type="button" data-act="startNow" data-arg="1" aria-pressed="${d.startNow}">지금 바로</button>
              <button class="chip" type="button" data-act="startNow" data-arg="" aria-pressed="${!d.startNow}">만들기만</button>
            </div>
            <span class="help">${d.startNow ? '만들자마자 라운드 1을 시작합니다.' : '만들어 두고, 실행 화면에서 시작하거나 요일·시간 예약에 넣습니다.'}</span>
          </div>
        </div>
        <section class="panel" aria-labelledby="nl-sum">
          <h2 id="nl-sum">이렇게 돌아갑니다</h2>
          <div class="flow">
            <span class="agent-line"><b class="num ${a.builder}">1</b><span>${LABEL[a.builder]}</span></span>
            <span class="chev">${icon('chev', 16)}</span>
            <span class="agent-line"><b class="num ${a.reviewer}">2</b><span>${LABEL[a.reviewer]}</span></span>
            <span class="chev">${icon('chev', 16)}</span><span>통과?</span>
          </div>
          <dl class="kv">
            <dt>이름</dt><dd>${name || '목표를 적으면 정해집니다'}</dd>
            <dt>역할</dt><dd>${LABEL[a.builder]}가 만들고 ${LABEL[a.reviewer]}가 검토합니다.</dd>
            <dt>통과</dt><dd>${passSentence(d)}</dd>
            <dt>멈춤</dt><dd>${stopSentence(d)}</dd>
            <dt>시작</dt><dd>${d.startNow ? '만들자마자 시작합니다.' : '만들어만 둡니다.'}</dd>
            <dt>마무리</dt><dd>커밋과 PR은 하지 않습니다. 바뀐 내용은 폴더에 그대로 둡니다.</dd>
          </dl>
          <p class="small soft">${ok ? '만들 준비가 됐습니다. 루프 만들기를 누르면 루프 실행 화면으로 넘어갑니다.' : '목표와 프로젝트 폴더를 적으면 만들 수 있습니다.'}</p>
        </section>
      </div>
    </div>`;
    return frame('new', header(projectEyebrow(d.projectPath), '새 루프 만들기', tools), body);
  }

  // ---------- 요일·시간 예약 ----------

  const letter = (i) => String.fromCharCode(65 + (i % 26));

  function viewSchedule() {
    // Oldest first, so a loop keeps its letter when a newer one is made.
    const loops = [...S.data.loops].reverse();
    const slots = S.data.schedule.slots;
    const sched = S.drafts.sched;
    if (!loops.some((l) => l.id === sched.loopId)) sched.loopId = loops[0] ? loops[0].id : null;
    const total = Object.keys(slots).length;
    const countOf = (id) => Object.values(slots).filter((v) => v === id).length;
    const indexOf = (id) => loops.findIndex((l) => l.id === id);
    const now = new Date(S.data.now);
    const today = (now.getDay() + 6) % 7;
    const next = S.data.schedule.next;
    const nextLoop = next ? loops.find((l) => l.id === next.loopId) : null;

    const tools = html`<span class="pill">주 ${total}회 예약됨</span>
      ${S.confirm === 'clear'
        ? html`<button class="btn danger" type="button" data-act="clearSlots">모두 지우기 확인</button><button class="btn quiet" type="button" data-act="confirm" data-arg="">취소</button>`
        : html`<button class="btn" type="button" data-act="confirm" data-arg="clear"${flag('disabled', total === 0)}>모두 지우기</button>`}`;

    if (!loops.length) {
      return frame(
        'schedule',
        header(projectEyebrow(S.data.settings.defaultProject), '요일·시간 예약', ''),
        html`<div class="body"><section class="panel">
          <p class="big">예약할 루프가 없습니다</p>
          <p>루프를 먼저 만들면 요일과 시간을 골라 넣을 수 있습니다.</p>
          <div class="acts"><a class="btn primary" href="#/new">${icon('plus', 18)}<span>새 루프 만들기</span></a></div>
        </section></div>`,
      );
    }

    const wouldAdd = sched.days.filter((d) => slots[`${d}-${sched.hour}`] !== sched.loopId).length;
    const hours = Array.from({ length: 24 }, (_, h) => h);
    const body = html`<div class="body">
      <div class="grid-2">
        <section class="panel" aria-labelledby="sc-pick">
          <h2 id="sc-pick">넣을 루프</h2>
          <div class="pick-loop">
            ${loops.map(
              (l, i) => html`<button class="pick" type="button" data-act="pickLoop" data-arg="${l.id}" aria-pressed="${sched.loopId === l.id}">
                <span class="letter">${letter(i)}</span> <span class="nm">${l.name}</span> <span class="small soft">주 ${countOf(l.id)}회</span>
              </button>`,
            )}
          </div>
        </section>
        <section class="panel" aria-labelledby="sc-quick">
          <h2 id="sc-quick">요일과 시간으로 넣기</h2>
          <div class="chips" role="group" aria-label="요일">
            ${DAYS.map((name, d) => html`<button class="chip" type="button" data-act="toggleDay" data-arg="${d}" aria-pressed="${sched.days.includes(d)}">${name}</button>`)}
          </div>
          <div class="acts">
            <label class="small soft" for="sc-hour">시간</label>
            <select class="select" id="sc-hour" data-bind="sched.hour" data-type="number">
              ${hours.map((h) => html`<option value="${h}"${flag('selected', sched.hour === h)}>${pad(h)}:00</option>`)}
            </select>
            <button class="btn primary" type="button" data-act="addDays"${flag('disabled', wouldAdd === 0)}>고른 요일에 넣기</button>
          </div>
          <p class="small soft">
            ${sched.days.length === 0
              ? '요일을 하나 이상 골라 주세요.'
              : `${sched.days.map((d) => DAYS[d]).join('·')} ${pad(sched.hour)}:00 · ${wouldAdd === 0 ? '이미 모두 들어 있습니다' : `${wouldAdd}칸에 넣습니다`}`}
          </p>
        </section>
      </div>
      <section class="field" aria-labelledby="sc-grid">
        <div class="row"><h2 class="eyebrow" id="sc-grid">주간 시간표 · 0시부터 23시</h2></div>
        <p class="small soft">칸을 누르면 고른 루프가 들어가고, 다시 누르면 빠집니다. 다른 루프가 있던 칸은 고른 루프로 바뀝니다.</p>
        <div class="grid-wrap">
          <table class="week">
            <thead>
              <tr><th></th>${hours.map((h) => html`<th scope="col">${h}</th>`)}<th scope="col">합계</th></tr>
            </thead>
            <tbody>
              ${DAYS.map((name, d) => {
                let sum = 0;
                const cells = hours.map((h) => {
                  const id = slots[`${d}-${h}`];
                  const idx = id ? indexOf(id) : -1;
                  if (idx >= 0) sum += 1;
                  const mine = id && id === sched.loopId;
                  const isNow = d === today && h === now.getHours();
                  const label = `${name}요일 ${h}시 · ${idx >= 0 ? `${letter(idx)} ${loops[idx].name}` : '빈 칸'}`;
                  return html`<td><button class="cell${idx >= 0 ? ' on' : ''}${mine ? ' mine' : ''}${isNow ? ' now' : ''}" type="button" data-act="cell" data-arg="${d}-${h}" aria-label="${label}" title="${label}">${idx >= 0 ? letter(idx) : ''}</button></td>`;
                });
                return html`<tr><th scope="row">${name}</th>${cells}<td class="sum">${sum}회</td></tr>`;
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section class="panel">
        <h2>알아 둘 점</h2>
        <p>${next && nextLoop ? `다음 예약은 ${when(next.at)}, ${nextLoop.name}입니다.` : '들어 있는 예약이 없습니다.'}</p>
        <p class="small soft">예약한 루프는 이 프로그램이 켜져 있는 동안에만 돕니다. 그 시간에 꺼져 있었다면 그 칸은 건너뜁니다. 같은 루프가 이미 돌고 있거나 사용량이 상한에 닿아 있으면 시작하지 않습니다.</p>
        ${S.data.schedule.log.length
          ? html`<ol class="log">
              ${S.data.schedule.log.map((e) => {
                const l = loops.find((x) => x.id === e.loopId);
                return html`<li><time datetime="${e.at}">${when(e.at)}</time><span>${l ? l.name : '지워진 루프'} · ${e.started ? '예약대로 시작했습니다.' : `시작하지 않았습니다. ${e.reason}`}</span></li>`;
              })}
            </ol>`
          : ''}
      </section>
    </div>`;
    return frame('schedule', header(projectEyebrow(S.data.settings.defaultProject), '요일·시간 예약', tools), body);
  }

  // ---------- 실행 기록 ----------

  function reasonOf(r) {
    switch (r.status) {
      case 'passed':
        return r.round > 1 ? `${r.round - 1}번 되돌린 뒤 통과` : '없음';
      case 'error':
        return r.error ? r.error.message : '오류';
      case 'interrupted':
        return '프로그램이 꺼짐';
      case 'stopped':
        if (r.stopReason === 'max_rounds') return r.lastCarry ? `고칠 점 ${r.lastCarry}건이 남음` : '통과하지 못함';
        if (r.stopReason === 'stall') return `고칠 점 ${r.lastCarry}건이 줄지 않음`;
        if (r.stopReason === 'usage_cap') return '사용량이 상한에 닿음';
        return '직접 멈춤';
      default:
        return r.lastCarry ? `지난 라운드에서 고칠 점 ${r.lastCarry}건` : '진행 중';
    }
  }

  function viewHistory() {
    const runs = S.data.runs;
    const count = (test) => runs.filter(test).length;
    const passed = count((r) => r.status === 'passed');
    const capped = count((r) => r.status === 'stopped');
    const failed = count((r) => r.status === 'error' || r.status === 'interrupted');
    const going = count((r) => ACTIVE.includes(r.status));
    const u = S.data.usage;
    const tools = html`<span class="pill">최근 ${runs.length}번 · 통과 ${passed}번</span>
      <a class="btn" href="#/stats">${icon('chart', 18)}<span>주간 요약</span></a>`;
    const body = html`<div class="body">
      <p class="soft">예약으로 돌았거나 직접 돌린 루프가 최근 순서로 쌓입니다.</p>
      <div class="stat-row">
        <span class="pill">${icon('check', 14)}<span>통과 ${passed}번</span></span>
        <span class="pill">${icon('square', 14)}<span>멈춤 ${capped}번</span></span>
        <span class="pill">${icon('warn', 14)}<span>오류로 멈춤 ${failed}번</span></span>
        <span class="pill">${icon('dot', 14)}<span>진행 중 ${going}번</span></span>
      </div>
      <p class="small soft">이번 주(${u.weekStart} 월요일부터) 에이전트를 ${u.turns}번 불렀고, 주간 예산 ${u.budget}번의 ${u.percent}%입니다.</p>
      ${runs.length
        ? html`<div class="table-wrap">
            <table class="table">
              <thead><tr><th scope="col">루프</th><th scope="col">시작</th><th scope="col">라운드</th><th scope="col">결과</th><th scope="col">되돌아가거나 멈춘 이유</th><th scope="col">보기</th></tr></thead>
              <tbody>
                ${runs.map((r) => {
                  const w = runWords(r);
                  return html`<tr>
                    <td><b>${r.loopName}</b>${r.practice ? html` <span class="tag">연습</span>` : ''}${r.trigger === 'schedule' ? html` <span class="tag">예약</span>` : ''}</td>
                    <td class="small">${when(r.startedAt)}</td>
                    <td class="mono">${r.round} / ${Math.max(r.maxRounds, r.round)}</td>
                    <td><span class="result${w.err ? ' err' : ''}">${icon(w.icon, 14, w.pulse ? 'pulse' : '')}${w.result}</span></td>
                    <td class="small">${reasonOf(r)}</td>
                    <td><a href="#/record/${r.id}" aria-label="${r.loopName} ${when(r.startedAt)} 실행 보기">자세히 보기</a></td>
                  </tr>`;
                })}
              </tbody>
            </table>
          </div>`
        : html`<section class="panel"><p class="big">아직 기록이 없습니다</p><p>루프를 한 번 돌리면 여기에 쌓입니다.</p></section>`}
      <p class="small dim">기록은 이 컴퓨터의 ${S.data.dataDir} 폴더에 저장됩니다.</p>
    </div>`;
    return frame('history', header(projectEyebrow(S.data.settings.defaultProject), '실행 기록', tools), body);
  }

  // ---------- 연결 설정 ----------

  /** The connection screen edits a copy of the settings. Alert settings have a screen of their own and save as they are pressed. */
  function settingsDraft(settings) {
    const copy = JSON.parse(JSON.stringify(settings));
    delete copy.alerts;
    return copy;
  }

  function viewConnect() {
    if (!S.drafts.settings) S.drafts.settings = settingsDraft(S.data.settings);
    const d = S.drafts.settings;
    const saved = S.data.settings;
    const dirty = JSON.stringify({ ...d, theme: 0 }) !== JSON.stringify({ ...settingsDraft(saved), theme: 0 });
    const c = S.check;
    const statusPill = d.practice
      ? html`<span class="pill">연습 모드</span>`
      : c
        ? c.server
          ? html`<span class="pill">${icon('check', 14)}<span>T3 Code 연결됨</span></span>`
          : html`<span class="pill err">${icon('warn', 14)}<span>연결 안 됨</span></span>`
        : html`<span class="pill">${icon('ring', 14)}<span>아직 확인하지 않음</span></span>`;
    const tools = html`${statusPill}
      <button class="btn" type="button" data-act="check"${flag('disabled', S.checking)}>${S.checking ? '확인하는 중' : '모두 다시 확인'}</button>
      <button class="btn primary" type="button" data-act="saveSettings"${flag('disabled', !dirty || S.busy)}>저장</button>`;

    const line = (ok, text) => html`<div class="tests-line">${icon(ok ? 'check' : 'warn', 14)}<span>${text}</span></div>`;
    const checkResult = c
      ? html`<div class="rows">
          ${c.practice
            ? line(true, '연습 모드라 T3 Code를 부르지 않습니다.')
            : html`${line(c.command, c.command ? `t3 명령을 찾았습니다${c.version ? ` (${c.version})` : ''}.` : 't3 명령을 찾지 못했습니다.')}
                ${c.folder ? line(c.folderExists, c.folderExists ? '프로젝트 폴더가 있습니다.' : '프로젝트 폴더를 찾지 못했습니다.') : line(false, '프로젝트 폴더를 적지 않았습니다.')}
                ${line(c.server, c.server ? `T3 Code가 응답합니다. 이 프로젝트의 스레드 ${c.threadCount || 0}개를 봤습니다.` : 'T3 Code가 응답하지 않습니다.')}
                ${c.error ? html`<p class="small soft">${c.error.message}</p>` : ''}`}
        </div>`
      : html`<p class="small soft">모두 다시 확인을 누르면 t3 명령, 폴더, T3 Code 연결을 확인합니다. 확인은 저장해 둔 값으로 합니다.</p>`;

    const agentPanel = (key, n, role, does) => {
      const found = c && c.found ? c.found[key] : [];
      return html`<section class="panel" aria-labelledby="cn-${key}">
        <div class="panel-head">
          <h2 id="cn-${key}" class="${key}">${n} · ${LABEL[key].toUpperCase()}</h2>
          <span class="tag">${d.agents[key].model ? '모델 정함' : '모델을 정하지 않음'}</span>
        </div>
        <p class="small soft">${does}</p>
        <div class="field">
          <label class="eyebrow" for="cn-${key}-model">모델</label>
          <input class="input mono" id="cn-${key}-model" type="text" maxlength="120" value="${d.agents[key].model}" data-bind="settings.agents.${key}.model" placeholder="T3 Code에서 쓰는 모델 이름" spellcheck="false">
          ${found.length
            ? html`<div class="chips">${found.map((m) => html`<button class="chip mono" type="button" data-act="useModel" data-arg="${key}:${m}" aria-pressed="${d.agents[key].model === m}">${m}</button>`)}</div>
                <span class="help">이 프로젝트의 ${LABEL[key]} 스레드에서 쓰인 모델입니다. 누르면 들어갑니다.</span>`
            : html`<span class="help">T3 Code의 이 프로젝트에 ${LABEL[key]} 스레드가 하나라도 있으면, 모두 다시 확인을 눌렀을 때 그 모델이 여기에 뜹니다.</span>`}
        </div>
        <div class="field">
          <label class="eyebrow" for="cn-${key}-provider">T3 Code의 에이전트 이름</label>
          <input class="input mono" id="cn-${key}-provider" type="text" maxlength="80" value="${d.agents[key].provider}" data-bind="settings.agents.${key}.provider" spellcheck="false">
          <span class="help">보통 그대로 둡니다. T3 Code에서 에이전트를 따로 추가해 이름을 바꿨을 때만 고칩니다.</span>
        </div>
      </section>`;
    };

    const num = (id, label, path, value, min, max, help) => html`<div class="field">
      <label class="eyebrow" for="${id}">${label}</label>
      <input class="input" id="${id}" type="number" inputmode="numeric" min="${min}" max="${max}" value="${value}" data-bind="${path}" data-type="number">
      <span class="help">${help}</span>
    </div>`;

    const body = html`<div class="body">
      <section class="panel" aria-labelledby="cn-t3">
        <h2 id="cn-t3">T3 CODE</h2>
        <div class="grid-2">
          <div class="field">
            <label class="eyebrow" for="cn-path">프로젝트 폴더</label>
            <input class="input mono" id="cn-path" type="text" maxlength="600" value="${d.defaultProject}" data-bind="settings.defaultProject" placeholder="예: C:\\work\\my-app 또는 /Users/me/my-app" spellcheck="false">
            <span class="help">새 루프를 만들 때 먼저 채워지는 폴더입니다. T3 Code에 프로젝트로 추가해 둔 폴더여야 합니다.</span>
          </div>
          <div class="field">
            <label class="eyebrow" for="cn-cmd">t3 명령</label>
            <input class="input mono" id="cn-cmd" type="text" maxlength="400" value="${d.t3Command}" data-bind="settings.t3Command" spellcheck="false">
            <span class="help">T3 Code의 설정 &gt; About에서 t3 명령을 PATH에 추가했다면 t3 그대로 둡니다. 아니면 명령의 전체 경로를 적습니다.</span>
          </div>
        </div>
        ${checkResult}
      </section>
      <div class="grid-2">
        ${agentPanel('claude', 1, '만들기', '기본으로 1번 · 만들기를 맡습니다. 목표를 받아 만들고, 되돌아오면 고칩니다.')}
        ${agentPanel('codex', 2, '검토하기', '기본으로 2번 · 검토하기를 맡습니다. 만든 것을 검토하고 통과인지 판정합니다.')}
      </div>
      <p class="small soft">누가 1번이고 2번인지는 <a href="#/new">새 루프 만들기</a>에서 루프마다 정합니다.</p>
      <div class="grid-2">
        <section class="panel" aria-labelledby="cn-use">
          <h2 id="cn-use">사용량</h2>
          ${num('cn-budget', '주간 예산 (에이전트 호출 횟수)', 'settings.weeklyTurnBudget', d.weeklyTurnBudget, 4, 5000, `이 프로그램이 한 주에 에이전트를 부를 수 있는 횟수입니다. 루프마다 정한 사용량 상한(%)은 이 숫자를 기준으로 셉니다. 이번 주에는 ${S.data.usage.turns}번 불렀습니다.`)}
          <p class="small dim">Claude나 Codex 구독의 실제 사용량은 T3 Code가 프로그램에 알려 주지 않아 읽지 못합니다. 실제 사용 한도에 닿으면 루프는 오류로 멈추고, 한도가 다시 채워진 뒤 이어서 돌릴 수 있습니다.</p>
        </section>
        <section class="panel" aria-labelledby="cn-err">
          <h2 id="cn-err">오류가 났을 때</h2>
          <div class="setting">
            <div><b>자동으로 다시 시도</b> <span class="small soft">그래도 안 되면 멈춥니다</span></div>
            ${stepper('자동으로 다시 시도', d.retries, { act: 'setStep', arg: 'retries:-1', off: d.retries <= 0 }, { act: 'setStep', arg: 'retries:1', off: d.retries >= 5 }, `${d.retries}번`)}
          </div>
          ${num('cn-wait', '다시 시도하기 전 기다림 (초)', 'settings.retryWaitSec', d.retryWaitSec, 0, 600, '')}
          ${num('cn-timeout', '한 차례에 기다리는 가장 긴 시간 (분)', 'settings.turnTimeoutMin', d.turnTimeoutMin, 1, 720, '에이전트 하나가 이 시간 안에 끝나지 않으면 오류로 멈춥니다.')}
          <p class="small soft">사용 한도는 다시 시도해도 풀리지 않아, 횟수와 상관없이 바로 멈춥니다.</p>
        </section>
      </div>
      <section class="panel" aria-labelledby="cn-practice">
        <h2 id="cn-practice">연습 모드</h2>
        <label class="check"><input type="checkbox" data-bind="settings.practice"${flag('checked', d.practice)}><span>에이전트를 부르지 않고 꾸며 낸 답으로 돌려 보기</span></label>
        <p class="small soft">T3 Code 없이 화면과 흐름을 미리 볼 수 있습니다. 목표에 "정체", "오류", "입력", "테스트", "바로" 같은 낱말을 넣으면 그 경우를 보여 줍니다. 연습 모드에서 돈 기록에는 연습 표시가 붙습니다.</p>
      </section>
      <div class="acts">
        <button class="btn primary" type="button" data-act="saveSettings"${flag('disabled', !dirty || S.busy)}>저장</button>
        ${dirty ? html`<button class="btn quiet" type="button" data-act="resetSettings">되돌리기</button><span class="small soft">저장하지 않은 바뀐 내용이 있습니다.</span>` : html`<span class="small soft">모두 저장되어 있습니다.</span>`}
      </div>
    </div>`;
    return frame('connect', header(projectEyebrow(saved.defaultProject), '연결 설정', tools), body);
  }

  // ---------- 변경 내용 보기 ----------

  const SKIP_WORDS = {
    binary: '글자로 된 파일이 아니라서 내용을 보여 주지 않습니다.',
    big: '파일이 커서 내용을 보여 주지 않습니다.',
    link: '다른 곳을 가리키는 링크 파일이라 내용을 읽지 않았습니다.',
    folder: '폴더라서 내용을 보여 주지 않습니다.',
    outside: '프로젝트 폴더 밖이라 읽지 않았습니다.',
  };
  const FILE_STATE = { new: '새 파일', deleted: '지운 파일' };

  function countText(f) {
    return typeof f.added === 'number' ? `+${f.added} −${f.removed}` : FILE_STATE[f.state] || '바뀜';
  }

  function diffTable(hunk, label) {
    const side = (n, text, kind) =>
      text === null || text === undefined
        ? html`<td class="ln"></td><td class="sign"></td><td class="code none"></td>`
        : html`<td class="ln">${n}</td><td class="sign">${kind === 'del' ? '−' : kind === 'add' ? '+' : ''}</td><td class="code ${kind}">${text}</td>`;
    return html`<div class="diff-wrap">
      <table class="diff" aria-label="${label}">
        <thead>
          <tr>
            <th colspan="3" scope="col">바뀌기 전 <span>${hunk.removed ? `지운 줄 ${hunk.removed}개 · − 표시` : '지운 줄 없음'}</span></th>
            <th colspan="3" scope="col">바뀐 뒤 <span>${hunk.added ? `더한 줄 ${hunk.added}개 · + 표시` : '더한 줄 없음'}</span></th>
          </tr>
        </thead>
        <tbody>
          ${hunk.rows.map((row) => html`<tr>${side(row.ln, row.lt, row.same ? 'same' : 'del')}${side(row.rn, row.rt, row.same ? 'same' : 'add')}</tr>`)}
        </tbody>
      </table>
    </div>`;
  }

  function fileBody(file) {
    const head = html`<div class="panel-head">
      <h2 class="path-title">${file.path}</h2>
      <span class="small dim">${FILE_STATE[file.state] ? `${FILE_STATE[file.state]} · ` : ''}${countText(file)}</span>
    </div>`;
    if (file.skipped) return html`${head}<div class="placeholder">${SKIP_WORDS[file.skipped] || '내용을 보여 주지 않습니다.'}</div>`;
    if (!file.hunks.length) {
      return html`${head}<div class="placeholder">${file.cut ? '바뀐 줄이 너무 많아 여기에 다 보여 주지 못합니다. 파일을 직접 열어 확인해 주세요.' : '줄 끝 표시처럼 눈에 보이지 않는 것만 바뀌었습니다.'}</div>`;
    }
    return html`${head}
      ${file.hunks.map(
        (hunk, i) => html`<div class="hunk">
          <div class="hunk-head">
            <b>이 부분 +${hunk.added} −${hunk.removed}</b>
            <span>${hunk.bStart || hunk.aStart}번째 줄부터 · 바뀐 곳 ${file.hunks.length}곳 가운데 ${i + 1}곳</span>
          </div>
          ${diffTable(hunk, `${file.path} 바뀐 곳 ${i + 1}`)}
        </div>`,
      )}
      ${file.cut ? html`<div class="placeholder">바뀐 곳이 더 있지만 너무 많아 여기까지만 보여 줍니다.</div>` : ''}
      <p class="small soft">같은 줄에 나란히 놓았습니다. 한쪽이 비어 있으면 그쪽에는 해당하는 줄이 없다는 뜻입니다.</p>`;
  }

  function viewChanges() {
    const r = route();
    const c = S.changes;
    if (!c || c.key !== `${r.arg}/${r.arg2}` || c.error) {
      const text = c && c.error && c.key === `${r.arg}/${r.arg2}` ? c.error : '변경 내용을 여는 중입니다.';
      return frame('run', header('루프 실행', '변경 내용 보기', html`<a class="btn" href="#/run">루프 실행으로</a>`), html`<div class="body"><p class="soft">${text}</p></div>`);
    }
    const loop = S.data.loops.find((l) => l.id === c.run.loopId);
    const backHref = loop ? `#/run/${loop.id}` : `#/record/${c.run.id}`;
    const base = `#/changes/${c.run.id}`;
    const kept = c.changes;
    const files = kept ? kept.files : [];
    const chosen = files.find((f) => f.path === r.arg3) || files[0] || null;
    const added = files.reduce((sum, f) => sum + (f.added || 0), 0);
    const removed = files.reduce((sum, f) => sum + (f.removed || 0), 0);
    const builder = c.agents.builder.key;
    const reviewer = c.agents.reviewer.key;

    const tools = html`${kept ? html`<span class="pill">${icon('file', 14)}<span>바뀐 파일 ${kept.total}개 · +${added} −${removed}</span></span>` : ''}
      <a class="btn" href="${backHref}">${loop ? '루프 실행으로' : '실행 기록으로'}</a>`;

    const rounds = html`<div class="rounds" role="group" aria-label="라운드 고르기">
      ${c.rounds.map(
        (item) => html`<a class="round-btn" href="${base}/${item.n}"${flag('aria-current="page"', item.n === c.round)}>
          ${icon('file', 16)}<b>라운드 ${item.n}</b> <span>${item.total === null ? (item.done ? '기록 없음' : '만드는 중') : `파일 ${item.total}개`}</span>
        </a>`,
      )}
    </div>`;

    const why =
      c.round > 1
        ? html`<section class="panel" aria-labelledby="chg-why">
            <h2 id="chg-why" class="${reviewer}">2 · ${LABEL[reviewer].toUpperCase()}가 라운드 ${c.round - 1}에서 적은 고칠 점</h2>
            <div class="rows">
              ${c.findings.length
                ? c.findings.map(
                    (f, i) => html`<div class="finding">
                      <span class="n">${i + 1}</span>
                      <span class="what">${f.text}${f.file ? html`<span class="where">${f.file}</span>` : ''}</span>
                    </div>`,
                  )
                : html`<div class="placeholder">적힌 고칠 점이 없습니다.</div>`}
            </div>
          </section>`
        : html`<section class="panel" aria-labelledby="chg-why">
            <h2 id="chg-why">목표</h2>
            <p class="reply">${c.run.goal}</p>
          </section>`;
    const how = html`<section class="panel" aria-labelledby="chg-how">
      <h2 id="chg-how" class="${builder}">1 · ${LABEL[builder].toUpperCase()}가 라운드 ${c.round}에서 ${c.round > 1 ? '고친 방법' : '만든 내용'}</h2>
      ${c.builderDone ? longText(c.reply || '요약 없이 끝났습니다.') : html`<p class="soft">아직 만드는 중입니다.</p>`}
    </section>`;

    let notes = '';
    if (kept) {
      const list = [];
      if (kept.practice) list.push('연습 모드라 보기로 꾸민 변경 내용입니다. 실제 파일은 바뀌지 않았습니다.');
      if (kept.sinceCommit) list.push('이 라운드를 시작할 때의 모습이 남아 있지 않아, 마지막 커밋과 견준 내용입니다.');
      if (kept.total > files.length) list.push(`바뀐 파일이 많아 ${files.length}개까지만 보여 줍니다. 그 밖에 ${kept.total - files.length}개가 더 있습니다.`);
      if (kept.more > 0) list.push('마지막 커밋과 다른 파일이 아주 많아 일부만 살펴봤습니다.');
      notes = list.map((text) => html`<p class="small soft">${text}</p>`);
    }

    let main;
    if (!kept) {
      main = html`<section class="panel">
        <p class="big">${c.builderDone ? '이 라운드의 변경 내용이 남아 있지 않습니다' : '1번이 아직 만드는 중입니다'}</p>
        <p>${c.builderDone ? '프로젝트 폴더를 git으로 관리하지 않으면 바뀐 내용을 견주어 볼 수 없습니다. 이 기능이 생기기 전에 돌린 실행도 여기에 나오지 않습니다.' : '1번의 차례가 끝나면 바뀐 내용이 여기에 나옵니다.'}</p>
      </section>`;
    } else if (!files.length) {
      main = html`<section class="panel"><p class="big">이 라운드에서 바뀐 파일이 없습니다</p><p>1번이 파일을 고치지 않고 차례를 마쳤습니다.</p></section>`;
    } else {
      main = html`<nav class="tabs" aria-label="바뀐 파일">
          ${files.map(
            (f) => html`<a class="tab" href="${base}/${c.round}/${encodeURIComponent(f.path)}"${flag('aria-current="true"', f === chosen)}>${f.path} <span>${countText(f)}</span></a>`,
          )}
        </nav>
        <section class="panel" aria-label="${chosen.path}">${fileBody(chosen)}</section>`;
    }

    const body = html`<div class="body">
      <p class="soft">${c.run.loopName} · 라운드 ${c.round}${c.run.practice ? ' · 연습 모드' : ''}</p>
      ${rounds}
      <div class="grid-2">${why}${how}</div>
      ${notes}${main}
    </div>`;
    return frame('run', header(projectEyebrow(c.run.projectPath), '변경 내용 보기', tools), body);
  }

  // ---------- 주간 요약 ----------

  /** Rounds per day as columns: one neutral series, a hairline grid, and a readout that shows on hover and on focus. */
  function dayChart(days) {
    const H = 236;
    const TOP = 66;
    const BASE = 188;
    const TIP_W = 172;
    const max = Math.max(0, ...days.map((d) => d.rounds));
    const step = max <= 4 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : Math.ceil(max / 50) * 10;
    const top = Math.max(step, Math.ceil(max / step) * step);
    const y = (v) => Math.round((BASE - (v / top) * (BASE - TOP)) * 10) / 10;
    const ticks = [];
    for (let v = 0; v <= top; v += step) ticks.push(v);
    const slot = 100 / days.length;
    const peaks = days.filter((d) => max > 0 && d.rounds === max).length;

    const cols = days.map((d, i) => {
      const topY = y(d.rounds);
      const r = Math.min(4, BASE - topY);
      // Rounded at the data end, square on the baseline.
      const bar = d.rounds > 0 ? html`<path class="bar" d="M-12,${BASE} V${topY + r} Q-12,${topY} ${-12 + r},${topY} H${12 - r} Q12,${topY} 12,${topY + r} V${BASE} Z"/>` : '';
      const cap = d.rounds === max && max > 0 && peaks <= 2 ? html`<text class="cap" x="0" y="${topY - 7}" text-anchor="middle">${d.rounds}</text>` : '';
      const tipAt = i === 0 ? ['0', 0] : i === days.length - 1 ? ['100%', -TIP_W] : ['50%', -TIP_W / 2];
      return html`<svg x="${(slot * i).toFixed(3)}%" width="${slot.toFixed(3)}%" height="${H}">
        <g class="col" tabindex="0" role="img" aria-label="${d.label}, 라운드 ${d.rounds}, 실행 ${d.runs}번">
          <rect class="hit" x="0" y="0" width="100%" height="${H}"/>
          <svg x="50%">
            ${bar}${cap}
            <text class="xl${d.today ? ' today' : ''}" x="0" y="${BASE + 20}" text-anchor="middle">${d.weekday}</text>
            <text class="xs" x="0" y="${BASE + 38}" text-anchor="middle">${d.today ? '오늘' : `${d.dayOfMonth}일`}</text>
          </svg>
          <svg x="${tipAt[0]}">
            <g class="tip" transform="translate(${tipAt[1]},2)">
              <rect class="tip-box" x="0.5" y="0.5" width="${TIP_W - 1}" height="45" rx="8"/>
              <text class="tip-v" x="11" y="20">라운드 ${d.rounds}</text>
              <text class="tip-l" x="11" y="37">${d.label} · 실행 ${d.runs}번</text>
            </g>
          </svg>
        </g>
      </svg>`;
    });

    return html`<div class="chart-wrap">
      <svg class="chart" width="100%" height="${H}" role="group" aria-label="요일별 라운드 그림. 날마다 돈 라운드 수입니다.">
        ${ticks.map(
          (v) => html`<line class="grid" x1="0" x2="100%" y1="${y(v)}" y2="${y(v)}"/>
            <text class="tick" x="0" y="${y(v) - 5}">${v}</text>`,
        )}
        ${cols}
      </svg>
    </div>`;
  }

  function dayTable(days) {
    return html`<div class="table-wrap">
      <table class="table slim" aria-label="요일별 라운드와 실행">
        <thead><tr><th scope="col">날짜</th><th scope="col">라운드</th><th scope="col">실행</th></tr></thead>
        <tbody>
          ${days.map((d) => html`<tr><td>${d.label}${d.today ? ' · 오늘' : ''}</td><td class="mono">${d.rounds}</td><td class="mono">${d.runs}번</td></tr>`)}
        </tbody>
      </table>
    </div>`;
  }

  function reasonRows(reasons) {
    if (!reasons.length) return html`<div class="placeholder">되돌아가거나 멈춘 적이 없습니다.</div>`;
    const max = reasons[0].count;
    return html`<div class="rows">
      ${reasons.map((reason) => {
        const width = Math.max(2, Math.round((reason.count / max) * 82 * 10) / 10);
        return html`<div class="reason">
          <span class="name">${reason.label}</span>
          <svg class="hbar" width="100%" height="16" role="img" aria-label="${reason.count}번">
            <rect class="bar" x="0" y="2" width="${width}%" height="12" rx="4"/>
            <rect class="bar" x="0" y="2" width="4" height="12"/>
            <text class="cap" x="${width}%" dx="8" y="13">${reason.count}번</text>
          </svg>
          <span class="small soft">${reason.loops.map((l) => `${l.name} ${l.count}번`).join(' · ')}</span>
        </div>`;
      })}
    </div>`;
  }

  function viewStats() {
    const r = route();
    const st = S.stats;
    const backTool = html`<a class="btn" href="#/history">실행 기록으로</a>`;
    if (!st || st.key !== (r.arg || '') || st.error) {
      const text = st && st.error ? st.error : '주간 요약을 여는 중입니다.';
      return frame('history', header('실행 기록', '주간 요약', backTool), html`<div class="body"><p class="soft">${text}</p></div>`);
    }
    const w = st.week;
    const b = st.before;
    const loops = S.data.loops;
    const picked = loops.find((l) => l.id === st.loopId) || null;

    const runsDelta = w.runs === b.runs ? '지난주와 같음' : `지난주보다 ${Math.abs(w.runs - b.runs)}번 ${w.runs > b.runs ? '많음' : '적음'}`;
    let avgDelta = '';
    if (w.avgRounds !== null && b.avgRounds !== null) {
      const diff = Math.round((w.avgRounds - b.avgRounds) * 10) / 10;
      avgDelta = diff === 0 ? '지난주와 같음' : `지난주보다 ${Math.abs(diff)} 라운드 ${diff > 0 ? '더 걸림' : '덜 걸림'}`;
    } else if (w.avgRounds !== null) {
      avgDelta = '지난주에는 통과가 없었음';
    } else {
      avgDelta = '통과한 실행이 없음';
    }
    const kinds = [`한도 ${w.stopKinds.limit}번`, `오류 ${w.stopKinds.error}번`];
    if (w.stopKinds.manual) kinds.push(`직접 ${w.stopKinds.manual}번`);
    if (w.stopKinds.off) kinds.push(`꺼짐 ${w.stopKinds.off}번`);
    const tile = (label, value, delta) => html`<div class="tile"><span class="label">${label}</span><span class="value">${value}</span><span class="delta">${delta}</span></div>`;

    const tools = html`<span class="pill">${icon('cal', 14)}<span>${st.range.label}</span></span>${backTool}`;
    const body = html`<div class="body">
      <div class="chips" role="group" aria-label="루프 고르기">
        <a class="chip" href="#/stats"${flag('aria-current="true"', !st.loopId)}>전체</a>
        ${loops.map((l) => html`<a class="chip" href="#/stats/${l.id}"${flag('aria-current="true"', st.loopId === l.id)}>${l.name}</a>`)}
      </div>
      <p class="small soft">최근 7일을 그 앞 7일과 견줍니다. 지난주는 ${b.label}입니다.${st.leftOut ? ` 연습 모드로 돌린 ${st.leftOut}번은 세지 않았습니다.` : ''}</p>
      <div class="tiles">
        ${tile('실행', `${w.runs}번`, runsDelta)}
        ${tile('통과', `${w.passed}번`, w.ended ? `끝난 ${w.ended}번 중 ${w.passPercent}%` : '끝난 실행이 없음')}
        ${tile('통과까지 평균', w.avgRounds !== null ? `${w.avgRounds} 라운드` : '없음', avgDelta)}
        ${tile('멈춤', `${w.stops}번`, kinds.join(' · '))}
      </div>
      <div class="grid-2">
        <section class="panel" aria-labelledby="st-days">
          <div class="panel-head">
            <h2 id="st-days">요일별 라운드</h2>
            <button class="link-btn" type="button" data-act="statsTable" aria-pressed="${S.statsTable}">${S.statsTable ? '그림으로 보기' : '표로 보기'}</button>
          </div>
          <p class="small soft">최근 7일 동안 모두 ${w.rounds} 라운드를 돌았습니다.</p>
          ${S.statsTable ? dayTable(st.days) : dayChart(st.days)}
        </section>
        <section class="panel" aria-labelledby="st-why">
          <h2 id="st-why">되돌아가거나 멈춘 이유</h2>
          <p class="small soft">실행 한 번에 이유 하나씩 셉니다.</p>
          ${reasonRows(st.reasons)}
        </section>
      </div>
      <section class="panel" aria-labelledby="st-note">
        <h2 id="st-note">살펴볼 점</h2>
        <p>${st.notable}</p>
      </section>
      <section class="panel" aria-labelledby="st-loops">
        <h2 id="st-loops">루프별 · ${picked ? picked.name : '모든 루프'}</h2>
        ${st.perLoop.length
          ? html`<div class="table-wrap">
              <table class="table">
                <thead><tr><th scope="col">루프</th><th scope="col">실행</th><th scope="col">통과</th><th scope="col">통과까지 평균</th><th scope="col">멈춤</th><th scope="col">최근 결과</th><th scope="col">보기</th></tr></thead>
                <tbody>
                  ${st.perLoop.map((row) => {
                    const words = runWords(row.latest);
                    return html`<tr>
                      <td><b>${row.name}</b>${row.exists ? '' : html` <span class="tag">지운 루프</span>`}${row.schedule ? html`<div class="small dim">${row.schedule}</div>` : ''}</td>
                      <td class="mono">${row.runs}번</td>
                      <td class="mono">${row.passed}번</td>
                      <td class="mono">${row.avgRounds !== null ? `${row.avgRounds} 라운드` : '없음'}</td>
                      <td class="mono">${row.stops}번</td>
                      <td><span class="result${words.err ? ' err' : ''}">${icon(words.icon, 14, words.pulse ? 'pulse' : '')}${words.short}</span></td>
                      <td>${row.latest ? html`<a href="#/record/${row.latest.id}" aria-label="${row.name} 최근 기록 보기">기록 보기</a>` : ''}</td>
                    </tr>`;
                  })}
                </tbody>
              </table>
            </div>`
          : html`<div class="placeholder">아직 루프가 없습니다.</div>`}
      </section>
    </div>`;
    return frame('history', header(`${projectEyebrow(S.data.settings.defaultProject)} · 실행 기록`, '주간 요약', tools), body);
  }

  // ---------- 알림 설정 ----------

  const ALERT_EVENTS = [
    ['passed', '통과했을 때', '루프가 끝나 확인만 하면 될 때'],
    ['stopped', '멈춤 조건에 걸려 멈췄을 때', '횟수, 사용량 상한, 줄지 않는 고칠 점'],
    ['error', '오류로 멈췄을 때', '연결 끊김이나 사용 한도로 멈췄을 때, 예약한 루프가 시작하지 못했을 때'],
    ['needsInput', '답을 기다릴 때', '에이전트가 물어본 것이 있어 T3 Code에서 답해야 할 때'],
    ['scheduleStart', '예약한 루프가 시작할 때', '요일·시간 예약에 넣은 루프가 돌기 시작할 때'],
    ['roundBack', '라운드가 되돌아갈 때마다', '2번이 고칠 점을 적어 1번에게 되돌릴 때'],
  ];
  const ALERT_ICONS = { passed: 'check', stopped: 'square', error: 'warn', needsInput: 'dot', scheduleStart: 'cal', roundBack: 'back', test: 'bell' };

  function alertRow(a, isNew, sample) {
    return html`<div class="alert-row${a.kind === 'error' ? ' err' : ''}">
      ${icon(ALERT_ICONS[a.kind] || 'bell', 18)}
      <div class="alert-body">
        <div><b>${a.title}</b>${isNew ? html` <span class="tag">새 알림</span>` : ''}${sample ? html` <span class="tag">보기</span>` : ''}</div>
        <div class="soft">${a.text}</div>
        ${sample ? '' : html`<div class="small dim">${when(a.at)}${a.runId ? html` · <a href="#/record/${a.runId}">기록 보기</a>` : ''}</div>`}
      </div>
    </div>`;
  }

  function viewAlerts() {
    const prefs = S.data.settings.alerts;
    const box = S.data.alerts;
    const on = ALERT_EVENTS.filter(([kind]) => prefs.events[kind]).length;
    const hours = Array.from({ length: 24 }, (_, h) => h);
    const q = prefs.quiet;
    const notice = noticeState();

    const quietText = !q.on
      ? '조용한 시간을 쓰지 않습니다. 알림은 생기는 대로 알립니다.'
      : q.start === q.end
        ? '시작과 끝이 같아 조용한 시간이 없습니다. 알림은 생기는 대로 알립니다.'
        : `${pad(q.start)}:00부터 ${pad(q.end)}:00까지는 알림을 모아 두었다가 ${pad(q.end)}:00에 한꺼번에 알립니다. 예약한 루프는 조용한 시간에도 그대로 돕니다. 알림만 미룹니다.`;

    let desktop;
    if (notice === 'unsupported') {
      desktop = html`<p class="small soft">이 브라우저는 컴퓨터 알림을 지원하지 않습니다.</p>`;
    } else if (prefs.desktop && notice === 'granted') {
      desktop = html`<p class="small soft">켜져 있습니다. 이 화면을 브라우저에 열어 둔 동안, 컴퓨터의 알림으로도 알립니다.</p>
        <div class="acts"><button class="btn" type="button" data-act="desktopOff">컴퓨터 알림 끄기</button></div>`;
    } else if (prefs.desktop) {
      desktop = html`<p class="small soft">켜 두었지만 이 브라우저에서는 알림이 허용되어 있지 않습니다.</p>
        <div class="acts">
          <button class="btn" type="button" data-act="desktopOn">이 브라우저에서 허용하기</button>
          <button class="btn quiet" type="button" data-act="desktopOff">컴퓨터 알림 끄기</button>
        </div>`;
    } else {
      desktop = html`<p class="small soft">이 화면을 브라우저에 열어 둔 동안, 컴퓨터의 알림으로도 알립니다. 켤 때 브라우저가 허용할지 한 번 묻습니다.</p>
        <div class="acts"><button class="btn" type="button" data-act="desktopOn">컴퓨터 알림 켜기</button></div>`;
    }

    const hourSelect = (id, label, which) => html`<div class="field">
      <label for="${id}">${label}</label>
      <select class="select" id="${id}" data-commit="quietHour" data-arg="${which}"${flag('disabled', !q.on)}>
        ${hours.map((h) => html`<option value="${h}"${flag('selected', q[which] === h)}>${pad(h)}:00</option>`)}
      </select>
    </div>`;

    const tools = html`<span class="pill">${icon('bell', 14)}<span>알림 ${on}가지 켜짐</span></span>`;
    const body = html`<div class="body">
      <p class="soft">루프를 지켜보지 않아도, 끝나거나 멈추면 알려 드립니다.</p>
      <div class="grid-2">
        <section class="panel" aria-labelledby="al-when">
          <h2 id="al-when">언제 알릴까요</h2>
          ${ALERT_EVENTS.map(
            ([kind, label, sub]) => html`<label class="check">
              <input type="checkbox" data-commit="alertEvent" data-arg="${kind}"${flag('checked', prefs.events[kind])}>
              <span><b>${label}</b><span class="sub">${sub}</span></span>
            </label>`,
          )}
        </section>
        <div class="stack">
          <section class="panel" aria-labelledby="al-where">
            <h2 id="al-where">어디로 알릴까요</h2>
            <div class="setting">
              <div><b>이 프로그램 안</b> <span class="small soft">메뉴의 알림 설정 옆 숫자와 화면 아래쪽 안내로 알립니다</span></div>
              <span class="tag">항상 켜짐</span>
            </div>
            <div class="where">
              <b>컴퓨터 알림</b>
              ${desktop}
            </div>
            <p class="small dim">휴대폰 알림과 메일은 이 버전에 없습니다. 이 프로그램은 이 컴퓨터 안에서만 돌고, 밖으로 내보내는 길을 두지 않았습니다.</p>
          </section>
          <section class="panel" aria-labelledby="al-quiet">
            <h2 id="al-quiet">조용한 시간</h2>
            <label class="check"><input type="checkbox" data-commit="quietOn"${flag('checked', q.on)}><span>조용한 시간 쓰기</span></label>
            <div class="acts">
              ${hourSelect('al-start', '시작', 'start')}
              ${hourSelect('al-end', '끝', 'end')}
            </div>
            <p class="small soft">${quietText}</p>
          </section>
        </div>
      </div>
      <section class="panel" aria-labelledby="al-sample">
        <div class="panel-head">
          <h2 id="al-sample">이렇게 옵니다</h2>
          <button class="btn" type="button" data-act="testAlert"${flag('disabled', S.busy)}>시험 알림 보내기</button>
        </div>
        <div class="rows">
          ${alertRow({ kind: 'passed', title: '비밀번호 찾기 추가 · 통과', text: '라운드 3에서 통과했습니다. 확인만 하면 됩니다.' }, false, true)}
          ${alertRow({ kind: 'stopped', title: '결제 오류 문구 정리 · 멈춤', text: '고칠 점이 줄지 않아 라운드 2에서 멈췄습니다.' }, false, true)}
        </div>
        <p class="small soft">시험 알림은 켜고 끈 것과 조용한 시간에 상관없이 바로 옵니다.</p>
      </section>
      <section class="panel" aria-labelledby="al-recent">
        <div class="panel-head">
          <h2 id="al-recent">최근 알림</h2>
          ${box.items.length ? html`<button class="link-btn" type="button" data-act="clearAlerts">알림 모두 지우기</button>` : ''}
        </div>
        ${box.held > 0 ? html`<p class="small soft">조용한 시간이라 알림 ${box.held}개를 모아 두었습니다. ${when(box.nextRelease)}에 알립니다.</p>` : ''}
        ${box.items.length
          ? html`<div class="rows">${box.items.map((a) => alertRow(a, S.alertsNewSince !== null && a.showAt > S.alertsNewSince, false))}</div>`
          : html`<div class="placeholder">아직 온 알림이 없습니다.</div>`}
      </section>
    </div>`;
    return frame('alerts', header(projectEyebrow(S.data.settings.defaultProject), '알림 설정', tools), body);
  }

  // ---------- drawing ----------

  function sameNode(a, b) {
    return a.nodeType === b.nodeType && a.nodeName === b.nodeName && (a.nodeType !== 1 || a.id === b.id);
  }

  /** Changes the page to match new markup while leaving alone what did not change, so focus and typing survive. */
  function morph(from, to) {
    if (from.nodeType === 3 || from.nodeType === 8) {
      if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
      return;
    }
    for (const attr of [...from.attributes]) if (!to.hasAttribute(attr.name)) from.removeAttribute(attr.name);
    for (const attr of [...to.attributes]) if (from.getAttribute(attr.name) !== attr.value) from.setAttribute(attr.name, attr.value);
    const tag = from.nodeName;
    const focused = document.activeElement === from;
    if (tag === 'INPUT') {
      if (from.type === 'checkbox' || from.type === 'radio') from.checked = to.hasAttribute('checked');
      else if (!focused && from.value !== to.getAttribute('value')) from.value = to.getAttribute('value') || '';
      return;
    }
    if (tag === 'TEXTAREA') {
      if (!focused && from.value !== to.textContent) from.value = to.textContent;
      return;
    }
    morphChildren(from, to);
    if (tag === 'SELECT' && !focused) {
      const chosen = [...from.options].find((o) => o.hasAttribute('selected'));
      if (chosen) from.value = chosen.value;
    }
  }

  function morphChildren(from, to) {
    let a = from.firstChild;
    let b = to.firstChild;
    while (b) {
      const nextB = b.nextSibling;
      if (!a) {
        from.appendChild(b);
      } else if (sameNode(a, b)) {
        morph(a, b);
        a = a.nextSibling;
      } else {
        const nextA = a.nextSibling;
        from.replaceChild(b, a);
        a = nextA;
      }
      b = nextB;
    }
    while (a) {
      const nextA = a.nextSibling;
      from.removeChild(a);
      a = nextA;
    }
  }

  const VIEWS = { run: viewRun, new: viewNew, schedule: viewSchedule, history: viewHistory, connect: viewConnect, record: viewRecord, changes: viewChanges, stats: viewStats, alerts: viewAlerts };
  const TITLES = { run: '루프 실행', new: '새 루프 만들기', schedule: '요일·시간 예약', history: '실행 기록', connect: '연결 설정', record: '실행 기록', changes: '변경 내용 보기', stats: '주간 요약', alerts: '알림 설정' };

  function render() {
    let markup;
    if (!S.data) {
      markup = html`<p class="boot">${S.loadError || '루프 AI를 여는 중입니다.'}</p>`;
    } else {
      document.documentElement.setAttribute('data-theme', S.data.settings.theme);
      const r = route();
      const view = VIEWS[r.name] || viewRun;
      markup = view();
      document.title = `${TITLES[r.name] || '루프 실행'} · 루프 AI`;
      if (S.loadError) markup = html`${markup}<div class="toast err" role="alert">${S.loadError}</div>`;
    }
    const next = document.createElement('div');
    next.innerHTML = markup.text;
    morphChildren(root, next);
  }

  // ---------- actions ----------

  function setPath(target, path, value) {
    const keys = path.split('.');
    let at = target;
    for (const key of keys.slice(0, -1)) at = at[key];
    at[keys[keys.length - 1]] = value;
  }

  const loopById = (id) => S.data.loops.find((l) => l.id === id);
  const saveSlots = (slots, text) =>
    act(async () => {
      S.data.schedule.slots = slots;
      await api('PUT', '/api/schedule', { slots });
    }, text);

  const saveAlertPrefs = (patch, text) => act(() => api('PUT', '/api/settings', { alerts: patch }), text);

  const ACTIONS = {
    testAlert: () => act(() => api('POST', '/api/alerts/test')),
    clearAlerts: () => act(() => api('DELETE', '/api/alerts'), '알림을 지웠습니다.'),
    async desktopOn() {
      if (noticeState() === 'unsupported') return;
      let permission = window.Notification.permission;
      if (permission === 'default') {
        try {
          permission = await window.Notification.requestPermission();
        } catch {
          permission = 'denied';
        }
      }
      if (permission !== 'granted') {
        toast('브라우저에서 알림이 막혀 있습니다. 주소창 옆의 사이트 설정에서 알림을 허용한 뒤 다시 눌러 주세요.', true);
        return;
      }
      saveAlertPrefs({ desktop: true }, '컴퓨터 알림을 켰습니다.');
    },
    desktopOff: () => saveAlertPrefs({ desktop: false }, '컴퓨터 알림을 껐습니다.'),
    theme() {
      const theme = S.data.settings.theme === 'dark' ? 'light' : 'dark';
      S.data.settings.theme = theme;
      if (S.drafts.settings) S.drafts.settings.theme = theme;
      render();
      api('PUT', '/api/settings', { theme }).catch((error) => toast(error.message, true));
    },
    confirm(arg) {
      S.confirm = arg || null;
      render();
    },
    round(arg) {
      S.round = Number(arg);
      render();
    },
    statsTable() {
      S.statsTable = !S.statsTable;
      render();
    },
    start: (id) => act(() => api('POST', `/api/loops/${id}/start`)),
    pause: (id) => act(() => api('POST', `/api/runs/${id}/pause`)),
    resume: (id) => act(() => api('POST', `/api/runs/${id}/resume`)),
    stop: (id) => act(() => api('POST', `/api/runs/${id}/stop`)),
    continue: (id) => act(() => api('POST', `/api/runs/${id}/continue`)),
    loopStep(arg) {
      const [id, field, delta] = arg.split(':');
      const loop = loopById(id);
      if (!loop) return;
      act(() => api('PUT', `/api/loops/${id}`, { [field]: loop[field] + Number(delta) }));
    },
    deleteLoop(id) {
      S.confirm = null;
      act(async () => {
        await api('DELETE', `/api/loops/${id}`);
        location.hash = '#/run';
      }, '루프를 지웠습니다.');
    },
    sample(text) {
      S.drafts.newLoop = { ...blankLoop(), goal: text };
      location.hash = '#/new';
    },
    swapRoles() {
      const d = S.drafts.newLoop;
      d.first = d.first === 'claude' ? 'codex' : 'claude';
      render();
    },
    startNow(arg) {
      S.drafts.newLoop.startNow = Boolean(arg);
      render();
    },
    draftStep(arg) {
      const [field, delta] = arg.split(':');
      const d = S.drafts.newLoop;
      const limits = field === 'maxRounds' ? [2, 9] : [10, 100];
      d[field] = Math.min(limits[1], Math.max(limits[0], d[field] + Number(delta)));
      render();
    },
    createLoop() {
      const { startNow, ...input } = S.drafts.newLoop;
      act(async () => {
        const loop = await api('POST', '/api/loops', input);
        S.drafts.newLoop = null;
        let startError = null;
        if (startNow) {
          try {
            await api('POST', `/api/loops/${loop.id}/start`);
          } catch (error) {
            startError = error;
          }
        }
        location.hash = `#/run/${loop.id}`;
        if (startError) throw new Error(`루프는 만들었지만 시작하지 못했습니다. ${startError.message}`);
      });
    },
    pickLoop(id) {
      S.drafts.sched.loopId = id;
      render();
    },
    toggleDay(arg) {
      const d = Number(arg);
      const days = S.drafts.sched.days;
      S.drafts.sched.days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort();
      render();
    },
    addDays() {
      const { loopId, days, hour } = S.drafts.sched;
      if (!loopId) return;
      const slots = { ...S.data.schedule.slots };
      for (const d of days) slots[`${d}-${hour}`] = loopId;
      saveSlots(slots, '예약에 넣었습니다.');
    },
    cell(key) {
      const loopId = S.drafts.sched.loopId;
      if (!loopId) return;
      const slots = { ...S.data.schedule.slots };
      if (slots[key] === loopId) delete slots[key];
      else slots[key] = loopId;
      saveSlots(slots);
    },
    clearSlots() {
      S.confirm = null;
      saveSlots({}, '예약을 모두 지웠습니다.');
    },
    setStep(arg) {
      const [field, delta] = arg.split(':');
      const d = S.drafts.settings;
      d[field] = Math.min(5, Math.max(0, d[field] + Number(delta)));
      render();
    },
    useModel(arg) {
      const at = arg.indexOf(':');
      S.drafts.settings.agents[arg.slice(0, at)].model = arg.slice(at + 1);
      render();
    },
    resetSettings() {
      S.drafts.settings = null;
      render();
    },
    saveSettings() {
      act(async () => {
        const saved = await api('PUT', '/api/settings', S.drafts.settings);
        S.drafts.settings = settingsDraft(saved);
        S.check = null;
      }, '저장했습니다.');
    },
    async check() {
      if (S.checking) return;
      S.checking = true;
      render();
      try {
        S.check = await api('POST', '/api/check', { projectPath: S.data.settings.defaultProject });
      } catch (error) {
        toast(error.message, true);
      }
      S.checking = false;
      render();
    },
  };

  const COMMITS = {
    saveGoal(el) {
      const id = el.dataset.arg;
      const loop = loopById(id);
      const goal = el.value.trim();
      if (!loop || !goal || goal === loop.goal) {
        if (loop && !goal) el.value = loop.goal;
        return;
      }
      act(() => api('PUT', `/api/loops/${id}`, { goal }), '목표를 바꿨습니다.');
    },
    loopFlag(el) {
      const [id, field] = el.dataset.arg.split(':');
      act(() => api('PUT', `/api/loops/${id}`, { [field]: el.checked }));
    },
    alertEvent: (el) => saveAlertPrefs({ events: { [el.dataset.arg]: el.checked } }),
    quietOn: (el) => saveAlertPrefs({ quiet: { on: el.checked } }),
    quietHour: (el) => saveAlertPrefs({ quiet: { [el.dataset.arg]: Number(el.value) } }),
  };

  root.addEventListener('click', (event) => {
    const el = event.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const action = ACTIONS[el.dataset.act];
    if (action) action(el.dataset.arg || '', el);
  });

  root.addEventListener('input', (event) => {
    const el = event.target;
    const path = el.dataset && el.dataset.bind;
    if (!path) return;
    let value = el.type === 'checkbox' ? el.checked : el.value;
    if (el.dataset.type === 'number') {
      if (el.value === '') return;
      value = Number(el.value);
      if (!Number.isFinite(value)) return;
    }
    setPath(S.drafts, path, value);
    render();
  });

  root.addEventListener('change', (event) => {
    const el = event.target;
    const name = el.dataset && el.dataset.commit;
    if (name && COMMITS[name]) COMMITS[name](el);
  });

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.dataset && event.target.dataset.commit === 'saveGoal') event.target.blur();
  });

  let lastScreen = route().name;
  window.addEventListener('hashchange', () => {
    S.confirm = null;
    const r = route();
    if (r.name !== 'connect') S.drafts.settings = null;
    // Picking another file or round on the same screen keeps the place on the page.
    if (r.name !== lastScreen) window.scrollTo(0, 0);
    lastScreen = r.name;
    render();
    refresh();
  });

  // The server says when something changed. Where that channel is missing, ask every couple of seconds instead.
  function listen() {
    if (typeof EventSource === 'function') {
      const source = new EventSource(`${ORIGIN}/api/events?token=${encodeURIComponent(TOKEN)}`);
      source.addEventListener('change', () => refresh());
      source.onopen = () => refresh();
      source.onerror = () => {
        S.loadError = '프로그램과 연결이 끊겼습니다. 루프 AI가 켜져 있는지 확인해 주세요.';
        render();
      };
    } else {
      setInterval(refresh, 1500);
    }
    setInterval(refresh, 30000);
  }

  refresh().then(listen);
})();
