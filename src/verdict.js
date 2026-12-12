// The reviewer's verdict: the JSON shape it is asked for, and how a reply is read back into it.

/** JSON Schema handed to `t3 thread ... --output-schema`. Every key is required so strict providers accept it. */
export const VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pass', 'testsPassed', 'testsSummary', 'findings', 'summary'],
  properties: {
    pass: { type: 'boolean', description: 'true only when the goal is met and nothing must be fixed.' },
    testsPassed: {
      type: ['boolean', 'null'],
      description: 'true when the tests ran and all passed, false when any failed, null when there are no tests or they could not be run.',
    },
    testsSummary: { type: 'string', description: 'One line on the test run, such as "9 of 9 passed". Empty when no tests ran.' },
    findings: {
      type: 'array',
      description: 'Things that must be fixed, one per entry. Empty when nothing must be fixed.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'file'],
        properties: {
          text: { type: 'string' },
          file: { type: ['string', 'null'] },
        },
      },
    },
    summary: { type: 'string', description: 'One or two sentences on the review.' },
  },
};

function toBool(value) {
  if (value === true || value === false) return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true' || v === 'yes') return true;
    if (v === 'false' || v === 'no') return false;
  }
  return undefined;
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pass = toBool(raw.pass);
  if (pass === undefined) return null;
  const list = Array.isArray(raw.findings) ? raw.findings : [];
  const findings = [];
  for (const item of list) {
    if (typeof item === 'string') {
      if (item.trim()) findings.push({ text: item.trim(), file: null });
    } else if (item && typeof item === 'object' && typeof item.text === 'string' && item.text.trim()) {
      const file = typeof item.file === 'string' && item.file.trim() ? item.file.trim() : null;
      findings.push({ text: item.text.trim(), file });
    }
  }
  const tests = raw.testsPassed === null || raw.testsPassed === undefined ? null : toBool(raw.testsPassed) ?? null;
  return {
    pass,
    testsPassed: tests,
    testsSummary: typeof raw.testsSummary === 'string' ? raw.testsSummary.trim() : '',
    findings,
    summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
  };
}

function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Every top-level {...} span in the text, last first, so the verdict at the end of a reply wins. */
function objectSpans(text) {
  const spans = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) spans.push(text.slice(start, i + 1));
    }
  }
  return spans.reverse();
}

/**
 * Reads a verdict from the structured `output` when the agent returned one,
 * and otherwise from the JSON written in the reply text. Returns null when neither holds one.
 */
export function parseVerdict(output, reply) {
  if (output !== undefined && output !== null) {
    const fromOutput = normalize(typeof output === 'string' ? tryJson(output) : output);
    if (fromOutput) return fromOutput;
  }
  const text = String(reply ?? '');
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]).reverse();
  for (const block of fenced) {
    const v = normalize(tryJson(block.trim()));
    if (v) return v;
  }
  for (const span of objectSpans(text)) {
    if (!span.includes('"pass"')) continue;
    const v = normalize(tryJson(span));
    if (v) return v;
  }
  return null;
}

/**
 * Applies the loop's pass rules to a verdict.
 * Returns whether the round passes and, when it does not, the list that goes back to the builder.
 */
export function judge(verdict, rules) {
  const testsOk = verdict.testsPassed === true;
  const zeroOk = verdict.findings.length === 0;
  const pass = verdict.pass === true && (!rules.needZero || zeroOk) && (!rules.needTests || testsOk);
  if (pass) return { pass: true, carry: [] };
  const carry = verdict.findings.map((f) => ({ text: f.text, file: f.file }));
  if (rules.needTests && !testsOk) {
    const why = verdict.testsPassed === false ? '테스트가 실패했습니다' : '테스트 결과를 확인하지 못했습니다';
    const detail = verdict.testsSummary ? `: ${verdict.testsSummary}` : '';
    carry.push({ text: `${why}${detail}. 테스트가 모두 성공하도록 고쳐 주세요.`, file: null, kind: 'tests' });
  }
  if (carry.length === 0) {
    const detail = verdict.summary ? `: ${verdict.summary}` : '';
    carry.push({ text: `검토에서 통과가 아니라고 했지만 고칠 점을 적지 않았습니다${detail}`, file: null, kind: 'unclear' });
  }
  return { pass: false, carry };
}
