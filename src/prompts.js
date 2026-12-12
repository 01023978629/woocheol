// The messages the loop sends to the two agents. They are written in Korean so the threads read
// naturally in T3 Code; the verdict keys stay in English because the program reads them back.

import { cut } from './util.js';

const NO_SHIP = '커밋, 푸시, 풀 리퀘스트는 하지 마세요. 바뀐 내용은 작업 폴더에 그대로 두세요.';
const NO_ASK = '사람에게 되묻지 말고, 합리적인 쪽으로 정해서 끝까지 진행해 주세요.';

const VERDICT_FORMAT = [
  '판정은 아래 JSON 형식으로 돌려주세요. 답의 맨 끝에 ```json 코드 블록으로 꼭 한 번 적어 주세요.',
  '```json',
  '{"pass": false, "testsPassed": null, "testsSummary": "", "findings": [{"text": "고칠 점 한 가지", "file": null}], "summary": "검토 요약 한두 문장"}',
  '```',
  '- pass: 목표가 이루어졌고 꼭 고칠 것이 없을 때만 true',
  '- testsPassed: 테스트를 돌려 모두 성공하면 true, 하나라도 실패하면 false, 테스트가 없거나 돌릴 수 없으면 null',
  '- findings: 꼭 고쳐야 하는 것만, 한 건에 한 가지씩. 없으면 빈 배열',
].join('\n');

function head(role, run, round) {
  const who = role === 'builder' ? '1번 만들기' : '2번 검토하기';
  return `[루프 AI · ${who} · 라운드 ${round.n} / ${run.maxRounds}]`;
}

function numbered(items) {
  return items.map((item, i) => `${i + 1}. ${item.text}${item.file ? ` (${item.file})` : ''}`).join('\n');
}

export function builderPrompt(run, round, carry) {
  if (round.n === 1 || !carry || carry.length === 0) {
    return [
      head('builder', run, round),
      `목표: ${run.goal}`,
      '',
      '이 프로젝트 폴더에서 위 목표가 이루어지도록 만들어 주세요.',
      '- 테스트가 있으면 돌려 보고, 끝나면 무엇을 바꿨는지 짧게 정리해 주세요.',
      `- ${NO_SHIP} 다른 에이전트(2번)가 이어서 검토합니다.`,
      `- ${NO_ASK}`,
    ].join('\n');
  }
  return [
    head('builder', run, round),
    `목표: ${run.goal}`,
    '',
    `2번의 검토에서 고칠 점이 ${carry.length}건 돌아왔습니다. 모두 고쳐 주세요.`,
    numbered(carry),
    '',
    '- 고친 뒤 무엇을 바꿨는지 짧게 정리해 주세요.',
    `- ${NO_SHIP}`,
    `- ${NO_ASK}`,
  ].join('\n');
}

export function reviewerPrompt(run, round, builderReply) {
  const summary = cut(builderReply || '(요약 없음)', 4000);
  const first = round.n === 1;
  return [
    head('reviewer', run, round),
    `목표: ${run.goal}`,
    '',
    first ? '1번이 남긴 요약:' : '1번이 지난 고칠 점을 고쳤다고 합니다. 1번의 요약:',
    summary,
    '',
    first
      ? '이 프로젝트 폴더에서 바뀐 내용을 직접 읽고, 목표가 이루어졌는지 검토해 주세요.'
      : '지난 고칠 점이 실제로 고쳐졌는지 확인하고, 바뀐 내용을 다시 검토해 주세요.',
    '- 코드를 고치지 마세요. 읽고, 테스트를 돌리고, 고칠 점만 적습니다.',
    '- 취향 문제는 적지 말고, 꼭 고쳐야 하는 것만 적어 주세요.',
    `- ${NO_SHIP}`,
    `- ${NO_ASK}`,
    '',
    VERDICT_FORMAT,
  ].join('\n');
}

export function verdictRetryPrompt() {
  return ['방금 검토의 판정을 읽지 못했습니다. 검토 내용은 그대로 두고, 판정만 다시 보내 주세요.', '', VERDICT_FORMAT].join('\n');
}

/** A thread title a script can find again: it ends with the run's tag. */
export function threadTitle(run, role) {
  const who = role === 'builder' ? '1 만들기' : '2 검토';
  const name = String(run.loopName || '루프').replace(/["'`^%&|<>\\\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
  return `루프 AI ${cut(name, 40)} ${who} ${run.tag}`;
}
