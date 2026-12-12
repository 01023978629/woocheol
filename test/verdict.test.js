import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, parseVerdict, VERDICT_SCHEMA } from '../src/verdict.js';

const RULES = { needTests: true, needZero: true };

test('reads the structured output when the agent returned one', () => {
  const verdict = parseVerdict({ pass: true, testsPassed: true, testsSummary: '9 of 9', findings: [], summary: 'ok' }, 'ignored');
  assert.equal(verdict.pass, true);
  assert.equal(verdict.testsPassed, true);
  assert.deepEqual(verdict.findings, []);
});

test('reads the last json block of a reply', () => {
  const reply = [
    '먼저 예시입니다.',
    '```json',
    '{"pass": true, "testsPassed": true, "testsSummary": "", "findings": [], "summary": "예시"}',
    '```',
    '실제 판정입니다.',
    '```json',
    '{"pass": false, "testsPassed": false, "testsSummary": "7/9", "findings": [{"text": "빈 값 처리", "file": "a.js"}, "테스트 추가"], "summary": "두 건"}',
    '```',
  ].join('\n');
  const verdict = parseVerdict(undefined, reply);
  assert.equal(verdict.pass, false);
  assert.equal(verdict.findings.length, 2);
  assert.deepEqual(verdict.findings[0], { text: '빈 값 처리', file: 'a.js' });
  assert.deepEqual(verdict.findings[1], { text: '테스트 추가', file: null });
});

test('reads a bare json object inside prose', () => {
  const verdict = parseVerdict(undefined, '검토 결과는 {"pass": "true", "testsPassed": null, "findings": [], "summary": "좋음"} 입니다.');
  assert.equal(verdict.pass, true);
  assert.equal(verdict.testsPassed, null);
});

test('gives null when a reply holds no verdict', () => {
  assert.equal(parseVerdict(undefined, '대체로 괜찮아 보입니다.'), null);
  assert.equal(parseVerdict(undefined, '```json\n{"findings": []}\n```'), null);
  assert.equal(parseVerdict(undefined, ''), null);
});

test('passes only when the reviewer says pass, nothing is left and the tests passed', () => {
  const clean = { pass: true, testsPassed: true, findings: [], summary: '' };
  assert.equal(judge(clean, RULES).pass, true);
  assert.deepEqual(judge(clean, RULES).carry, []);
});

test('a pass with findings left goes back when zero findings are required', () => {
  const verdict = { pass: true, testsPassed: true, findings: [{ text: '하나 남음', file: null }], summary: '' };
  const judged = judge(verdict, RULES);
  assert.equal(judged.pass, false);
  assert.equal(judged.carry.length, 1);
  assert.equal(judge(verdict, { needTests: true, needZero: false }).pass, true);
});

test('failed or unknown tests send the work back when tests must pass', () => {
  const failed = judge({ pass: true, testsPassed: false, findings: [], summary: '' }, RULES);
  assert.equal(failed.pass, false);
  assert.equal(failed.carry.length, 1);
  assert.equal(failed.carry[0].kind, 'tests');

  const unknown = judge({ pass: true, testsPassed: null, findings: [], summary: '' }, RULES);
  assert.equal(unknown.pass, false);
  assert.equal(unknown.carry[0].kind, 'tests');

  assert.equal(judge({ pass: true, testsPassed: null, findings: [], summary: '' }, { needTests: false, needZero: true }).pass, true);
});

test('a refusal with nothing listed still carries one thing back', () => {
  const judged = judge({ pass: false, testsPassed: true, findings: [], summary: '목표와 다릅니다.' }, RULES);
  assert.equal(judged.pass, false);
  assert.equal(judged.carry.length, 1);
  assert.equal(judged.carry[0].kind, 'unclear');
});

test('the schema asks for every key, as strict providers require', () => {
  assert.deepEqual([...VERDICT_SCHEMA.required].sort(), Object.keys(VERDICT_SCHEMA.properties).sort());
  assert.equal(VERDICT_SCHEMA.additionalProperties, false);
});
