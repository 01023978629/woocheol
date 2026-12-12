// A small line diff, enough to show "before" and "after" side by side.
// Myers' algorithm on lines, with the common start and end trimmed first.

const MAX_D = 1500; // beyond this many edits the two texts are shown as wholly replaced
const MAX_LINE = 400; // longer lines are cut for display
const MAX_ROWS = 1200; // rows kept for one file

export function splitLines(text) {
  if (text === null || text === undefined || text === '') return [];
  const lines = String(text).split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

function myers(a, b) {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_D);
  const offset = max;
  const v = new Int32Array(2 * max + 2);
  const trace = [];
  for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
      else x = v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return walkBack(trace, n, m, d, offset);
    }
  }
  return null;
}

function walkBack(trace, n, m, last, offset) {
  const ops = [];
  let x = n;
  let y = m;
  for (let d = last; d > 0; d -= 1) {
    const v = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]);
    const prevK = down ? k + 1 : k - 1;
    const prevX = v[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push(['same', x - 1, y - 1]);
      x -= 1;
      y -= 1;
    }
    if (down) {
      ops.push(['add', -1, y - 1]);
      y -= 1;
    } else {
      ops.push(['del', x - 1, -1]);
      x -= 1;
    }
  }
  while (x > 0 && y > 0) {
    ops.push(['same', x - 1, y - 1]);
    x -= 1;
    y -= 1;
  }
  return ops.reverse();
}

/** The steps that turn lines `a` into lines `b`: ['same'|'del'|'add', index in a, index in b]. */
export function diffLines(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const ops = [];
  for (let i = 0; i < start; i += 1) ops.push(['same', i, i]);
  const middle = myers(a.slice(start, endA), b.slice(start, endB));
  if (middle) {
    for (const [kind, x, y] of middle) ops.push([kind, x < 0 ? -1 : x + start, y < 0 ? -1 : y + start]);
  } else {
    for (let i = start; i < endA; i += 1) ops.push(['del', i, -1]);
    for (let j = start; j < endB; j += 1) ops.push(['add', -1, j]);
  }
  for (let i = endA, j = endB; i < a.length; i += 1, j += 1) ops.push(['same', i, j]);
  return ops;
}

const clip = (line) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line);

/**
 * What changed between two texts, as places ("hunks") with a few unchanged lines around each.
 * A row is { ln, lt, rn, rt, same }: the line number and text on the left (before) and on the right (after).
 * A side that has no line for the row holds null.
 */
export function makeHunks(before, after, context = 3) {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = diffLines(a, b);

  // Rows: runs of removed and added lines are set side by side, pair by pair.
  const rows = [];
  let added = 0;
  let removed = 0;
  let i = 0;
  while (i < ops.length) {
    if (ops[i][0] === 'same') {
      rows.push({ ln: ops[i][1] + 1, lt: clip(a[ops[i][1]]), rn: ops[i][2] + 1, rt: clip(b[ops[i][2]]), same: true });
      i += 1;
      continue;
    }
    const dels = [];
    const adds = [];
    while (i < ops.length && ops[i][0] !== 'same') {
      if (ops[i][0] === 'del') dels.push(ops[i][1]);
      else adds.push(ops[i][2]);
      i += 1;
    }
    removed += dels.length;
    added += adds.length;
    for (let r = 0; r < Math.max(dels.length, adds.length); r += 1) {
      const d = dels[r];
      const p = adds[r];
      rows.push({
        ln: d === undefined ? null : d + 1,
        lt: d === undefined ? null : clip(a[d]),
        rn: p === undefined ? null : p + 1,
        rt: p === undefined ? null : clip(b[p]),
        same: false,
      });
    }
  }

  // Hunks: each changed row with `context` unchanged rows on both sides; close ones are joined.
  const hunks = [];
  let kept = 0;
  let cut = false;
  let at = 0;
  while (at < rows.length) {
    if (rows[at].same) {
      at += 1;
      continue;
    }
    const from = Math.max(0, at - context);
    let end = at;
    let scan = at;
    while (scan < rows.length) {
      if (!rows[scan].same) {
        end = scan;
        scan += 1;
      } else if (scan - end <= context * 2) {
        scan += 1;
      } else {
        break;
      }
    }
    const to = Math.min(rows.length - 1, end + context);
    const part = rows.slice(from, to + 1);
    if (kept + part.length > MAX_ROWS) {
      cut = true;
      break;
    }
    kept += part.length;
    const firstLeft = part.find((row) => row.ln !== null);
    const firstRight = part.find((row) => row.rn !== null);
    hunks.push({
      aStart: firstLeft ? firstLeft.ln : 0,
      bStart: firstRight ? firstRight.rn : 0,
      added: part.filter((row) => !row.same && row.rn !== null).length,
      removed: part.filter((row) => !row.same && row.ln !== null).length,
      rows: part,
    });
    at = to + 1;
  }
  return { added, removed, hunks, cut };
}

/** One file's change, ready for the screen. `before` or `after` is null when the file did not or does not exist. */
export function fileChange(path, before, after) {
  const state = before === null ? 'new' : after === null ? 'deleted' : 'changed';
  return { path, state, ...makeHunks(before, after) };
}
