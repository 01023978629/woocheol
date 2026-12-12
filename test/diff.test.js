// The line diff behind the "변경 내용 보기" screen.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines, fileChange, makeHunks, splitLines } from '../src/diff.js';

const lines = (n, make = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => make(i + 1));

/** Plays the steps back and checks they really turn `a` into `b`. */
function replay(a, b) {
  const out = [];
  let x = 0;
  for (const [kind, i, j] of diffLines(a, b)) {
    if (kind === 'same') {
      assert.equal(a[i], b[j]);
      assert.equal(i, x, 'unchanged lines come in order');
      out.push(b[j]);
      x += 1;
    } else if (kind === 'del') {
      assert.equal(i, x, 'removed lines come in order');
      x += 1;
    } else {
      out.push(b[j]);
    }
  }
  assert.equal(x, a.length, 'every old line is accounted for');
  assert.deepEqual(out, b);
}

test('text is split into lines whatever the line ending', () => {
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b']);
  assert.deepEqual(splitLines('a\r\nb'), ['a', 'b']);
  assert.deepEqual(splitLines(''), []);
  assert.deepEqual(splitLines(null), []);
  assert.deepEqual(splitLines('a\n\nb\n'), ['a', '', 'b']);
});

test('the steps of a diff always rebuild the new text', () => {
  const cases = [
    [[], []],
    [[], ['a']],
    [['a'], []],
    [['a', 'b', 'c'], ['a', 'b', 'c']],
    [['a', 'b', 'c'], ['a', 'x', 'c']],
    [['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'e']],
    [['a', 'a', 'a'], ['a', 'a']],
    [['x', 'a', 'b'], ['a', 'b', 'y', 'a', 'b']],
    [lines(300), [...lines(120), 'new', ...lines(300).slice(125)]],
  ];
  for (const [a, b] of cases) replay(a, b);

  // A few hundred made-up edits, the same every time the test runs.
  let seed = 7;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let round = 0; round < 200; round += 1) {
    const a = lines(rand(30), () => `v${rand(6)}`);
    const b = a.filter(() => rand(4) !== 0).flatMap((line) => (rand(5) === 0 ? [line, `n${rand(6)}`] : [line]));
    replay(a, b);
  }
});

test('one changed line is counted as one removed and one added, with a few lines around it', () => {
  const before = lines(20).join('\n');
  const after = lines(20, (i) => (i === 10 ? 'changed' : `line ${i}`)).join('\n');
  const result = makeHunks(before, after);
  assert.equal(result.added, 1);
  assert.equal(result.removed, 1);
  assert.equal(result.hunks.length, 1);
  const [hunk] = result.hunks;
  assert.equal(hunk.aStart, 7);
  assert.equal(hunk.bStart, 7);
  assert.equal(hunk.rows.length, 7);
  const changed = hunk.rows.find((row) => !row.same);
  assert.deepEqual(changed, { ln: 10, lt: 'line 10', rn: 10, rt: 'changed', same: false });
});

test('changes far apart are shown as separate places, close ones as one', () => {
  const edit = (...at) => lines(60, (i) => (at.includes(i) ? `edited ${i}` : `line ${i}`)).join('\n');
  const base = lines(60).join('\n');
  assert.equal(makeHunks(base, edit(5, 40)).hunks.length, 2);
  assert.equal(makeHunks(base, edit(5, 9)).hunks.length, 1);
  const far = makeHunks(base, edit(5, 40));
  assert.equal(far.hunks[1].aStart, 37);
  assert.equal(far.added, 2);
  assert.equal(far.removed, 2);
});

test('added and removed lines leave the other side empty', () => {
  const result = makeHunks('a\nb\n', 'a\nx\ny\nb\n');
  assert.equal(result.added, 2);
  assert.equal(result.removed, 0);
  const rows = result.hunks[0].rows;
  assert.deepEqual(
    rows.map((row) => [row.ln, row.rn]),
    [
      [1, 1],
      [null, 2],
      [null, 3],
      [2, 4],
    ],
  );
  const gone = makeHunks('a\nb\nc\n', 'a\nc\n');
  assert.equal(gone.removed, 1);
  assert.deepEqual(gone.hunks[0].rows[1], { ln: 2, lt: 'b', rn: null, rt: null, same: false });
});

test('a new file is all added, a deleted file all removed, and the same text has no places', () => {
  const made = fileChange('a.js', null, 'one\ntwo\n');
  assert.equal(made.state, 'new');
  assert.equal(made.added, 2);
  assert.equal(made.removed, 0);
  assert.equal(made.hunks[0].bStart, 1);

  const gone = fileChange('a.js', 'one\ntwo\n', null);
  assert.equal(gone.state, 'deleted');
  assert.equal(gone.removed, 2);

  const same = fileChange('a.js', 'one\n', 'one\n');
  assert.equal(same.state, 'changed');
  assert.equal(same.hunks.length, 0);
});

test('very long lines and very large changes are cut, not dropped silently', () => {
  const long = makeHunks('', 'x'.repeat(2000));
  assert.ok(long.hunks[0].rows[0].rt.length < 500);
  assert.ok(long.hunks[0].rows[0].rt.endsWith('…'));

  const huge = makeHunks('', lines(5000).join('\n'));
  assert.equal(huge.added, 5000);
  assert.equal(huge.cut, true);
  assert.equal(huge.hunks.length, 0);

  // Two texts with nothing in common beyond the edit limit still come out as a whole replacement.
  const a = lines(1200, (i) => `a${i}`);
  const b = lines(1200, (i) => `b${i}`);
  replay(a, b);
});
