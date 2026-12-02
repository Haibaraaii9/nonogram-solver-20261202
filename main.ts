// Nonogram solver — written from scratch for make.fun nonogram-solver-01.
// Architecture (one extreme idea, in the spirit of pbnsolve / LalaFrogKK):
//   1. EXACT line solving by forward/backward DP over block placements: a cell is
//      forced iff it has the same value in every placement consistent with the
//      current row/column state. DP tables live in reused scratch buffers, so the
//      hot path allocates nothing.
//   2. Worklist propagation to a fixed point (rows <-> columns), seeded after a
//      branch with only the lines that can change.
//   3. PLACEMENT PROBING: for the most constrained line, try every placement
//      with full propagation; placements that contradict are eliminated before
//      any recursion, and cells equal in all surviving placements are forced.
//      Only then do we branch — on the surviving placements, never on dead ones.
//   4. Deep backtracking on whole lines (never the shallow single-guess of the
//      house baseline), falling back to a single-cell branch only when a line
//      has too many placements to enumerate.
//   5. Deterministic node-count budgets only (never the wall clock), so two runs
//      are byte-identical. Budgets scale with puzzle size; unsolved puzzles still
//      get a well-formed answer file (best partial grid, unknown -> '.').
// Node 22, stdlib only, erasable TypeScript (plain JS in a .ts file).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEBUG = process.env.NONOGRAM_DEBUG === '1';
function dbg(...a) { if (DEBUG) console.error(...a); }

// ---------------------------------------------------------------- scratch DP
// Max line length 70, max blocks ~35; buffers reused by every line solve.
const MAXN = 70;
const MAXM = 40;
const S_PREF = new Uint8Array((MAXM + 1) * (MAXN + 1));
const S_SUFF = new Uint8Array((MAXM + 1) * (MAXN + 1));
const S_GOOD = new Uint16Array(MAXM * (MAXN + 2));
const S_CNT = new Uint16Array((MAXM + 1) * (MAXN + 1));
const S_FILLED = new Uint8Array(MAXN);
const S_EMPT = new Uint8Array(MAXN);
const S_EMPTPREF = new Uint16Array(MAXN + 1);

function loadLine(n, f, e) {
  for (let j = 0; j < n; j++) {
    S_FILLED[j] = Number((f >> BigInt(j)) & 1n);
    S_EMPT[j] = Number((e >> BigInt(j)) & 1n);
  }
  S_EMPTPREF[0] = 0;
  for (let j = 0; j < n; j++) S_EMPTPREF[j + 1] = S_EMPTPREF[j] + S_EMPT[j];
}

// ---------------------------------------------------------------- line solving
// A line has length n, block clues, and known filled/empty bitmasks (bit j = cell j).
// Returns { f, e } with every forced cell added, or null on contradiction.
// Exact: pref[k][j] = first k blocks fit in cells [0..j); suff[k][j] = blocks
// k.. fit in cells [j..n). A cell is fillable / emptyable iff some placement
// (witnessed by pref/suff) puts it filled / empty.
function solveLine(n, clues, f, e) {
  const m = clues.length;
  loadLine(n, f, e);
  if (m === 0) {
    for (let j = 0; j < n; j++) if (S_FILLED[j]) return null;
    let all = 0n;
    for (let j = 0; j < n; j++) all |= 1n << BigInt(j);
    return { f: 0n, e: all };
  }
  const stride = n + 1;
  const blockFree = (s, en) => S_EMPTPREF[en] - S_EMPTPREF[s] === 0;
  // pref
  S_PREF.fill(0, 0, (m + 1) * stride);
  S_PREF[0] = 1;
  for (let j = 1; j <= n; j++) S_PREF[j] = (S_PREF[j - 1] && !S_FILLED[j - 1]) ? 1 : 0;
  for (let k = 1; k <= m; k++) {
    const len = clues[k - 1];
    const base = k * stride;
    const pbase = (k - 1) * stride;
    for (let j = 0; j <= n; j++) {
      let ok = 0;
      if (j > 0 && !S_FILLED[j - 1] && S_PREF[base + j - 1]) ok = 1;
      if (!ok) {
        const s = j - len;
        if (s >= 0 && blockFree(s, j)) {
          const before = s > 0 ? (S_PREF[pbase + s - 1] && !S_FILLED[s - 1]) : S_PREF[pbase];
          if (before) ok = 1;
        }
      }
      S_PREF[base + j] = ok;
    }
  }
  if (!S_PREF[m * stride + n]) return null;
  // suff
  S_SUFF.fill(0, 0, (m + 1) * stride);
  S_SUFF[m * stride + n] = 1;
  for (let j = n - 1; j >= 0; j--) S_SUFF[m * stride + j] = (S_SUFF[m * stride + j + 1] && !S_FILLED[j]) ? 1 : 0;
  for (let k = m - 1; k >= 0; k--) {
    const len = clues[k];
    const base = k * stride;
    const nbase = (k + 1) * stride;
    for (let j = n; j >= 0; j--) {
      let ok = 0;
      if (j < n && !S_FILLED[j] && S_SUFF[base + j + 1]) ok = 1;
      if (!ok) {
        const end = j + len;
        if (end <= n && blockFree(j, end)) {
          const after = end === n ? S_SUFF[nbase + n] : (!S_FILLED[end] && S_SUFF[nbase + end + 1]);
          if (after) ok = 1;
        }
      }
      S_SUFF[base + j] = ok;
    }
  }
  // goodStart prefix sums per block k
  const gstride = n + 2;
  for (let k = 0; k < m; k++) {
    const len = clues[k];
    const gbase = k * gstride;
    const pbase = k * stride;
    const nbase = (k + 1) * stride;
    S_GOOD[gbase] = 0;
    for (let s = 0; s + len <= n; s++) {
      const end = s + len;
      const before = s > 0 ? (S_PREF[pbase + s - 1] && !S_FILLED[s - 1]) : S_PREF[pbase];
      const after = end === n ? S_SUFF[nbase + n] : (!S_FILLED[end] && S_SUFF[nbase + end + 1]);
      S_GOOD[gbase + s + 1] = S_GOOD[gbase + s] + (blockFree(s, end) && before && after ? 1 : 0);
    }
    for (let s = n - len + 1; s <= n; s++) S_GOOD[gbase + s + 1] = S_GOOD[gbase + s];
  }
  let nf = f;
  let ne = e;
  for (let j = 0; j < n; j++) {
    let canFill = false;
    for (let k = 0; k < m && !canFill; k++) {
      const len = clues[k];
      const sMin = Math.max(0, j - len + 1);
      const sMax = Math.min(j, n - len);
      if (sMax >= sMin) {
        const gbase = k * gstride;
        if (S_GOOD[gbase + sMax + 1] - S_GOOD[gbase + sMin] > 0) canFill = true;
      }
    }
    let canEmpty = false;
    if (!S_FILLED[j]) {
      for (let k = 0; k <= m; k++) {
        if (S_PREF[k * stride + j] && S_SUFF[k * stride + j + 1]) { canEmpty = true; break; }
      }
    }
    if (!canFill && !canEmpty) return null;
    const bit = 1n << BigInt(j);
    if (!canFill) ne |= bit;
    else if (!canEmpty) nf |= bit;
  }
  return { f: nf, e: ne };
}

// Exact placement count of a line, capped at 4097.
function countPlacementsExact(n, clues, f, e) {
  const CAP = 4096;
  const m = clues.length;
  loadLine(n, f, e);
  const stride = n + 1;
  S_CNT.fill(0, 0, (m + 1) * stride);
  S_CNT[0] = 1;
  for (let j = 1; j <= n; j++) S_CNT[j] = !S_FILLED[j - 1] ? S_CNT[j - 1] : 0;
  for (let k = 1; k <= m; k++) {
    const len = clues[k - 1];
    const base = k * stride;
    const pbase = (k - 1) * stride;
    for (let j = 0; j <= n; j++) {
      let v = 0;
      if (j > 0 && !S_FILLED[j - 1]) v += S_CNT[base + j - 1];
      const s = j - len;
      if (s >= 0 && S_EMPTPREF[j] - S_EMPTPREF[s] === 0) {
        if (s === 0) v += S_CNT[pbase];
        else if (!S_FILLED[s - 1]) v += S_CNT[pbase + s - 1];
      }
      S_CNT[base + j] = v > CAP ? CAP + 1 : v;
    }
  }
  return S_CNT[m * stride + n];
}

// Enumerate all consistent placements of a line as filled-masks (cap: limit).
// Returns { list, truncated }.
function enumeratePlacements(n, clues, f, e, limit) {
  const filled = new Array(n);
  const empt = new Array(n);
  for (let j = 0; j < n; j++) {
    filled[j] = ((f >> BigInt(j)) & 1n) === 1n;
    empt[j] = ((e >> BigInt(j)) & 1n) === 1n;
  }
  const m = clues.length;
  const out = [];
  let truncated = false;
  const minNeed = new Array(m + 1).fill(0);
  for (let k = m - 1; k >= 0; k--) minNeed[k] = minNeed[k + 1] + clues[k] + (k + 1 < m ? 1 : 0);
  function gen(k, startMin, mask) {
    if (truncated) return;
    if (k === m) {
      for (let t = startMin; t < n; t++) if (filled[t]) return;
      out.push(mask);
      if (out.length >= limit) truncated = true;
      return;
    }
    const len = clues[k];
    const lastStart = n - minNeed[k];
    for (let s = startMin; s <= lastStart; s++) {
      let gapOk = true;
      for (let t = startMin; t < s; t++) if (filled[t]) { gapOk = false; break; }
      if (!gapOk) break;
      let blockOk = true;
      for (let t = s; t < s + len; t++) if (empt[t]) { blockOk = false; break; }
      if (!blockOk) continue;
      let bm = 0n;
      for (let t = s; t < s + len; t++) bm |= 1n << BigInt(t);
      gen(k + 1, s + len + 1, mask | bm);
      if (truncated) return;
    }
  }
  gen(0, 0, 0n);
  return { list: out, truncated };
}

// ---------------------------------------------------------------- solver state
function fullMask(n) {
  let m = 0n;
  for (let j = 0; j < n; j++) m |= 1n << BigInt(j);
  return m;
}

function cloneState(st) {
  return { w: st.w, h: st.h, rowClues: st.rowClues, colClues: st.colClues, fill: st.fill.slice(), empty: st.empty.slice(), allRow: st.allRow, allCol: st.allCol };
}

function copyInto(dst, src) {
  for (let r = 0; r < dst.h; r++) { dst.fill[r] = src.fill[r]; dst.empty[r] = src.empty[r]; }
}

function colMasks(st, c) {
  let f = 0n;
  let e = 0n;
  for (let r = 0; r < st.h; r++) {
    const bit = 1n << BigInt(r);
    if ((st.fill[r] >> BigInt(c)) & 1n) f |= bit;
    if ((st.empty[r] >> BigInt(c)) & 1n) e |= bit;
  }
  return { f, e };
}

function applyCol(st, c, f, e) {
  const changed = [];
  for (let r = 0; r < st.h; r++) {
    const bit = 1n << BigInt(r);
    const wantF = (f & bit) !== 0n;
    const wantE = (e & bit) !== 0n;
    const colBit = 1n << BigInt(c);
    const hadF = (st.fill[r] & colBit) !== 0n;
    const hadE = (st.empty[r] & colBit) !== 0n;
    if (wantF !== hadF || wantE !== hadE) {
      if (wantF) st.fill[r] |= colBit; else st.fill[r] &= ~colBit;
      if (wantE) st.empty[r] |= colBit; else st.empty[r] &= ~colBit;
      changed.push(r);
    }
  }
  return changed;
}

function popcountBig(x) {
  let n = 0;
  while (x) { x &= x - 1n; n++; }
  return n;
}

// Propagate to a fixed point via worklist. seedIds (optional) are the only lines
// queued initially — used after a branch, where only the lines that can change
// are seeded. Returns 'ok' | 'bad' | 'solved'.
function propagate(st, seedIds) {
  const W = st.w;
  const H = st.h;
  const total = H + W;
  const inQ = new Array(total).fill(false);
  const q = [];
  const seeds = seedIds ?? Array.from({ length: total }, (_, i) => i);
  for (const i of seeds) { if (!inQ[i]) { q.push(i); inQ[i] = true; } }
  let head = 0;
  while (head < q.length) {
    const id = q[head++];
    inQ[id] = false;
    if (id < H) {
      const r = id;
      const res = solveLine(W, st.rowClues[r], st.fill[r], st.empty[r]);
      if (res === null) return 'bad';
      const changed = (res.f ^ st.fill[r]) | (res.e ^ st.empty[r]);
      st.fill[r] = res.f;
      st.empty[r] = res.e;
      if (changed) {
        for (let c = 0; c < W; c++) {
          if ((changed >> BigInt(c)) & 1n) {
            const cid = H + c;
            if (!inQ[cid]) { q.push(cid); inQ[cid] = true; }
          }
        }
      }
    } else {
      const c = id - H;
      const cm = colMasks(st, c);
      const res = solveLine(H, st.colClues[c], cm.f, cm.e);
      if (res === null) return 'bad';
      const changed = applyCol(st, c, res.f, res.e);
      for (const r of changed) {
        if (!inQ[r]) { q.push(r); inQ[r] = true; }
      }
    }
  }
  for (let r = 0; r < H; r++) {
    if ((st.fill[r] | st.empty[r]) !== st.allRow) return 'ok';
  }
  return 'solved';
}

function isSolved(st) {
  for (let r = 0; r < st.h; r++) if ((st.fill[r] | st.empty[r]) !== st.allRow) return false;
  return true;
}

function verifySolved(st) {
  if (!isSolved(st)) return false;
  for (let r = 0; r < st.h; r++) {
    if (!lineMatches(st.w, st.rowClues[r], st.fill[r])) return false;
  }
  for (let c = 0; c < st.w; c++) {
    const cm = colMasks(st, c);
    if (!lineMatches(st.h, st.colClues[c], cm.f)) return false;
  }
  return true;
}

function lineMatches(n, clues, f) {
  const blocks = [];
  let run = 0;
  for (let j = 0; j < n; j++) {
    if ((f >> BigInt(j)) & 1n) run++;
    else if (run > 0) { blocks.push(run); run = 0; }
  }
  if (run > 0) blocks.push(run);
  if (blocks.length !== clues.length) return false;
  for (let i = 0; i < blocks.length; i++) if (blocks[i] !== clues[i]) return false;
  return true;
}

function gridText(st) {
  const lines = [];
  for (let r = 0; r < st.h; r++) {
    let s = '';
    for (let c = 0; c < st.w; c++) s += ((st.fill[r] >> BigInt(c)) & 1n) ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- search
const ENUM_LIMIT = 512;  // branch on a line only if it has at most this many placements
const PROBE_MAX = 40;    // probe a line only if it has at most this many placements
const PROBE_DEPTH = 4;   // ... and only at shallow search depth
const MAX_DEPTH = 600;

let nodes = 0;
let nodeCap = 0;
let aborted = false;

// Pick the most constrained unsolved line: fewest unknowns first, then fewest
// consistent placements (exact count, capped). Returns null when all solved.
function pickBestLine(st) {
  const cands = [];
  for (let i = 0; i < st.h; i++) {
    const unk = st.w - popcountBig(st.fill[i] | st.empty[i]);
    if (unk > 0) cands.push({ isRow: true, idx: i, unk });
  }
  for (let j = 0; j < st.w; j++) {
    const cm = colMasks(st, j);
    const unk = st.h - popcountBig(cm.f | cm.e);
    if (unk > 0) cands.push({ isRow: false, idx: j, unk });
  }
  if (cands.length === 0) return null;
  cands.sort((a, b) => a.unk - b.unk || (a.isRow === b.isRow ? a.idx - b.idx : (a.isRow ? -1 : 1)));
  let best = null;
  const K = Math.min(8, cands.length);
  for (let i = 0; i < K; i++) {
    const cd = cands[i];
    const cnt = cd.isRow
      ? countPlacementsExact(st.w, st.rowClues[cd.idx], st.fill[cd.idx], st.empty[cd.idx])
      : (() => { const cm = colMasks(st, cd.idx); return countPlacementsExact(st.h, st.colClues[cd.idx], cm.f, cm.e); })();
    if (cnt === 0) return { contradiction: true };
    if (best === null || cnt < best.count) best = { ...cd, count: cnt };
    if (cnt === 2) break;
  }
  return best;
}

function linePlacements(st, line) {
  if (line.isRow) return enumeratePlacements(st.w, st.rowClues[line.idx], st.fill[line.idx], st.empty[line.idx], ENUM_LIMIT + 1);
  const cm = colMasks(st, line.idx);
  return enumeratePlacements(st.h, st.colClues[line.idx], cm.f, cm.e, ENUM_LIMIT + 1);
}

function applyPlacement(st, line, placement) {
  if (line.isRow) {
    st.fill[line.idx] = placement;
    st.empty[line.idx] = st.allRow ^ placement;
    return Array.from({ length: st.w }, (_, i) => st.h + i);
  }
  const c = line.idx;
  for (let rr = 0; rr < st.h; rr++) {
    const bit = 1n << BigInt(c);
    if ((placement >> BigInt(rr)) & 1n) { st.fill[rr] |= bit; st.empty[rr] &= ~bit; }
    else { st.empty[rr] |= bit; st.fill[rr] &= ~bit; }
  }
  return Array.from({ length: st.h }, (_, i) => i);
}

// Cells equal in every surviving placement are forced: fold them into st.
// Returns true if anything changed.
function intersectSurvivors(st, surv) {
  let changed = false;
  for (let r = 0; r < st.h; r++) {
    let fa = surv[0].fill[r];
    let ea = surv[0].empty[r];
    for (let i = 1; i < surv.length; i++) { fa &= surv[i].fill[r]; ea &= surv[i].empty[r]; }
    const nf = st.fill[r] | fa;
    const ne = st.empty[r] | ea;
    if (nf !== st.fill[r] || ne !== st.empty[r]) { st.fill[r] = nf; st.empty[r] = ne; changed = true; }
  }
  return changed;
}

function dfs(st, depth, seeds, skipProp) {
  nodes++;
  if (nodes > nodeCap || depth > MAX_DEPTH) { aborted = true; return null; }
  let r = skipProp ? (isSolved(st) ? 'solved' : 'ok') : propagate(st, seeds);
  if (r === 'bad') return null;
  if (r === 'solved') return st;
  for (;;) {
    if (nodes > nodeCap) { aborted = true; return null; }
    const best = pickBestLine(st);
    if (best === null) return st;
    if (best.contradiction) return null;
    if (best.count <= PROBE_MAX && depth <= PROBE_DEPTH) {
      // Placement probing: try every placement with full propagation.
      const en = linePlacements(st, best);
      if (en.truncated || en.list.length === 0) return null;
      const surv = [];
      for (const placement of en.list) {
        const child = cloneState(st);
        const childSeeds = applyPlacement(child, best, placement);
        const rr = propagate(child, childSeeds);
        if (rr === 'bad') continue;
        if (rr === 'solved') return child;
        surv.push(child);
        if (nodes > nodeCap) { aborted = true; return null; }
      }
      if (surv.length === 0) return null;
      if (surv.length === 1) {
        copyInto(st, surv[0]);
        r = propagate(st);
        if (r === 'bad') return null;
        if (r === 'solved') return st;
        continue;
      }
      if (intersectSurvivors(st, surv)) {
        r = propagate(st);
        if (r === 'bad') return null;
        if (r === 'solved') return st;
        continue;
      }
      // Branch on the surviving placements only (already propagated).
      for (const s of surv) {
        const got = dfs(s, depth + 1, undefined, true);
        if (got !== null) return got;
        if (aborted) return null;
      }
      return null;
    }
    if (best.count <= ENUM_LIMIT) {
      const en = linePlacements(st, best);
      if (en.truncated || en.list.length === 0) return null;
      for (const placement of en.list) {
        const child = cloneState(st);
        const childSeeds = applyPlacement(child, best, placement);
        const got = dfs(child, depth + 1, childSeeds);
        if (got !== null) return got;
        if (aborted) return null;
      }
      return null;
    }
    // Too many placements: branch on a single cell of the best line (filled first).
    let cell = -1;
    if (best.isRow) {
      const known = st.fill[best.idx] | st.empty[best.idx];
      for (let c = 0; c < st.w; c++) if (!((known >> BigInt(c)) & 1n)) { cell = c; break; }
      for (const val of [1, 0]) {
        const child = cloneState(st);
        const bit = 1n << BigInt(cell);
        if (val === 1) child.fill[best.idx] |= bit; else child.empty[best.idx] |= bit;
        const got = dfs(child, depth + 1, [st.h + cell]);
        if (got !== null) return got;
        if (aborted) return null;
      }
    } else {
      const cm = colMasks(st, best.idx);
      const known = cm.f | cm.e;
      for (let rr = 0; rr < st.h; rr++) if (!((known >> BigInt(rr)) & 1n)) { cell = rr; break; }
      for (const val of [1, 0]) {
        const child = cloneState(st);
        const bit = 1n << BigInt(best.idx);
        if (val === 1) child.fill[cell] |= bit; else child.empty[cell] |= bit;
        const got = dfs(child, depth + 1, [cell, st.h + best.idx]);
        if (got !== null) return got;
        if (aborted) return null;
      }
    }
    return null;
  }
}

// ---------------------------------------------------------------- puzzle input
function parsePuzzle(text) {
  const lines = text.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
  const [w, h] = lines[0].split(/\s+/).map(Number);
  const rowClues = [];
  const colClues = [];
  for (let r = 0; r < h; r++) {
    const t = lines[1 + r].trim();
    rowClues.push(t === '0' ? [] : t.split(/\s+/).map(Number));
  }
  for (let c = 0; c < w; c++) {
    const t = lines[1 + h + c].trim();
    colClues.push(t === '0' ? [] : t.split(/\s+/).map(Number));
  }
  return { w, h, rowClues, colClues };
}

// ---------------------------------------------------------------- annealing
// Deterministic xorshift PRNG (fixed seed -> fixed stream, no wall clock).
function makeRng(seed) {
  let x = seed >>> 0;
  return function () {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}

// Minimum flips to make a line pattern match its clue (DP over blocks).
// O(blocks x length) with O(1) transitions via a ones prefix sum. 0 iff the
// line matches its clue exactly. Scratch buffers are reused, no allocation.
const S_DP = new Int32Array((MAXM + 1) * (MAXN + 1));
const S_ONE = new Int32Array(MAXN + 1);
function colMinFlips(col, clues) {
  const n = col.length;
  const m = clues.length;
  S_ONE[0] = 0;
  for (let j = 0; j < n; j++) S_ONE[j + 1] = S_ONE[j] + col[j];
  const stride = n + 1;
  const INF = 1e9;
  for (let k = 0; k <= m; k++) for (let j = 0; j <= n; j++) S_DP[k * stride + j] = INF;
  S_DP[0] = 0;
  for (let j = 1; j <= n; j++) S_DP[j] = S_DP[j - 1] + col[j - 1];
  for (let k = 1; k <= m; k++) {
    const len = clues[k - 1];
    const base = k * stride;
    const pbase = (k - 1) * stride;
    for (let j = 0; j <= n; j++) {
      let best = INF;
      if (j > 0 && S_DP[base + j - 1] < INF) best = S_DP[base + j - 1] + col[j - 1];
      const s = j - len;
      if (s >= 0) {
        const blockCost = len - (S_ONE[j] - S_ONE[s]);
        let prev;
        if (s === 0) prev = S_DP[pbase];
        else if (S_DP[pbase + s - 1] < INF) prev = S_DP[pbase + s - 1] + col[s - 1];
        else prev = INF;
        if (prev < INF) {
          const v = prev + blockCost;
          if (v < best) best = v;
        }
      }
      S_DP[base + j] = best;
    }
  }
  return S_DP[m * stride + n];
}

// Simulated annealing on single cell flips, for large random puzzles where
// exact search thrashes (propagation is nearly vacuous there). Cost = total
// min-flips over all rows and columns (0 iff solved). Moves target a random
// violated line. Fully deterministic: fixed-seed xorshift PRNG, a geometric
// temperature schedule over a fixed flip cap (never the wall clock).
// It is a bounded lottery ticket only: if it does not reach cost 0 it returns
// null and the caller falls back to the partial grid.
function annealSearch(st, flipCap, seedBase) {
  const W = st.w;
  const H = st.h;
  const rng = makeRng(seedBase);
  let filled = 0;
  for (const cl of st.rowClues) for (const b of cl) filled += b;
  const p = filled / (W * H);
  const grid = [];
  const cols = [];
  for (let c = 0; c < W; c++) cols.push(new Uint8Array(H));
  for (let r = 0; r < H; r++) {
    const row = new Uint8Array(W);
    for (let c = 0; c < W; c++) row[c] = rng() < p ? 1 : 0;
    grid.push(row);
    for (let c = 0; c < W; c++) cols[c][r] = row[c];
  }
  const rowCost = new Float64Array(H);
  const colCostA = new Float64Array(W);
  let total = 0;
  for (let r = 0; r < H; r++) { rowCost[r] = colMinFlips(grid[r], st.rowClues[r]); total += rowCost[r]; }
  for (let c = 0; c < W; c++) { colCostA[c] = colMinFlips(cols[c], st.colClues[c]); total += colCostA[c]; }
  if (total === 0) return stateFromGrid(st, grid);
  const T0 = 1.2;
  const T1 = 0.02;
  const logRatio = Math.log(T1 / T0);
  for (let it = 0; it < flipCap; it++) {
    const T = T0 * Math.exp(logRatio * (it / flipCap));
    let r;
    let c;
    if (rng() < 0.6) {
      r = -1;
      for (let t = 0; t < 20; t++) { const q = Math.floor(rng() * H); if (rowCost[q] > 0) { r = q; break; } }
      if (r === -1) r = Math.floor(rng() * H);
      c = Math.floor(rng() * W);
    } else {
      c = -1;
      for (let t = 0; t < 20; t++) { const q = Math.floor(rng() * W); if (colCostA[q] > 0) { c = q; break; } }
      if (c === -1) c = Math.floor(rng() * W);
      r = Math.floor(rng() * H);
    }
    const oldV = grid[r][c];
    const newV = oldV ^ 1;
    grid[r][c] = newV;
    cols[c][r] = newV;
    const nr = colMinFlips(grid[r], st.rowClues[r]);
    const nc = colMinFlips(cols[c], st.colClues[c]);
    const delta = (nr + nc) - (rowCost[r] + colCostA[c]);
    if (delta <= 0 || rng() < Math.exp(-delta / T)) {
      total += delta;
      rowCost[r] = nr;
      colCostA[c] = nc;
      if (total === 0) return stateFromGrid(st, grid);
    } else {
      grid[r][c] = oldV;
      cols[c][r] = oldV;
    }
  }
  return null;
}

function stateFromGrid(st, grid) {
  const out = cloneState(st);
  for (let r = 0; r < st.h; r++) {
    let f = 0n;
    for (let c = 0; c < st.w; c++) if (grid[r][c]) f |= 1n << BigInt(c);
    out.fill[r] = f;
    out.empty[r] = st.allRow ^ f;
  }
  return out;
}

// ---------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

let puzzleIndex = 0;
for (const id of readdirSync(I).sort()) {
  puzzleIndex++;
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const st = {
    w: puzzle.w, h: puzzle.h,
    rowClues: puzzle.rowClues, colClues: puzzle.colClues,
    fill: new Array(puzzle.h).fill(0n), empty: new Array(puzzle.h).fill(0n),
    allRow: fullMask(puzzle.w), allCol: fullMask(puzzle.h),
  };
  // Node budget scales with size. Overridable for local tuning only
  // (NONOGRAM_NODECAP); the graded run never sets it, so it stays deterministic.
  const cells = puzzle.w * puzzle.h;
  nodeCap = process.env.NONOGRAM_NODECAP ? Number(process.env.NONOGRAM_NODECAP) : 4000 + 12 * cells;
  nodes = 0;
  aborted = false;
  const root = cloneState(st);
  const r0 = propagate(root);
  if (DEBUG) {
    let unk = 0;
    for (let r = 0; r < root.h; r++) unk += root.w - popcountBig(root.fill[r] | root.empty[r]);
    const b = r0 === 'bad' ? null : pickBestLine(root);
    dbg(id, 'after-root-propagate unknowns=' + unk, 'best=' + JSON.stringify(b));
  }
  let answer = null;
  if (r0 === 'solved' && verifySolved(root)) {
    answer = root;
  } else if (r0 !== 'bad') {
    const fallback = cloneState(root);
    if (cells <= 900) {
      // Small puzzles: exact search finishes in a handful of nodes.
      const got = dfs(root, 0, undefined);
      if (got !== null && verifySolved(got)) answer = got;
      else answer = fallback;
    } else {
      // Large random puzzles: exact search thrashes (propagation is vacuous),
      // so first try a SHORT exact search (catches puzzles that are nearly
      // line-solvable), then a bounded deterministic annealing attempt.
      const savedCap = nodeCap;
      nodeCap = 500;
      nodes = 0;
      aborted = false;
      const gotDfs = dfs(root, 0, undefined);
      nodeCap = savedCap;
      if (gotDfs !== null && verifySolved(gotDfs)) {
        answer = gotDfs;
      } else {
        const flipCap = process.env.NONOGRAM_FLIPCAP ? Number(process.env.NONOGRAM_FLIPCAP) : (cells <= 2200 ? 80000 : 40000);
        const got = annealSearch(root, flipCap, 0x9e3779b9 ^ (puzzleIndex * 2654435761));
        if (got !== null && verifySolved(got)) answer = got;
        else answer = fallback;
      }
    }
  } else {
    answer = st;
  }
  dbg(id, `${puzzle.w}x${puzzle.h}`, 'nodes=' + nodes, aborted ? 'ABORTED' : 'done', 'verified=' + verifySolved(answer));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(answer));
}
