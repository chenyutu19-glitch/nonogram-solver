// Nonogram solver for make.fun "Build the best nonogram solver, 2 December 2026".
//
// One program, one run, one set: it reads /input/<id>/puzzle.txt for every
// instance id and writes /output/<id>/solution.txt (one line a row, '#' filled,
// '.' empty). puzzle.txt: "<width> <height>", then one line of block lengths a
// row, top to bottom, then one a column, left to right; an empty line's clue
// is "0". MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories for
// local runs (the kit's starter does the same).
//
// Method (my own code): exact line solving by forward/backward dynamic
// programming over the placements of each row and column, iterated to a fixed
// point, then depth-first search. A search node branches on the line with the
// fewest consistent placements (counted by a capped DP): when that count is
// small it tries every placement of the line, otherwise it tries one cell of
// that line filled, then empty. Work is capped by a deterministic count of
// line solves, never by the clock, so two runs write the same bytes.
//
// Node 22 standard library only, no dependencies, erasable TypeScript only
// (node /bot/main.ts strips the types natively).

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

export type Puzzle = { width: number; height: number; rows: number[][]; cols: number[][] };

/** Parse puzzle.txt's text into a puzzle. */
export function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] => {
    const t = l.trim();
    return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number);
  };
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

/** solution.txt's text for a grid: '#' filled, '.' anything else. */
export function gridText(puzzle: Puzzle, grid: Int8Array): string {
  const { width, height } = puzzle;
  const out: string[] = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

/** Whether a grid with no unknown cell satisfies every clue. */
export function verifyGrid(puzzle: Puzzle, grid: Int8Array): boolean {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    const got: number[] = [];
    let run = 0;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) { got.push(run); run = 0; }
    }
    if (run > 0) got.push(run);
    if (!same(got, rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const got: number[] = [];
    let run = 0;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) { got.push(run); run = 0; }
    }
    if (run > 0) got.push(run);
    if (!same(got, cols[x])) return false;
  }
  return true;
}

/**
 * Exact line work for one row or column: forward/backward DP over the
 * placements of its blocks. Scratch arrays are reused across calls (the
 * solver is single-threaded and calls these one at a time).
 */
export class LineWork {
  private ePref = new Int32Array(0);
  private fPref = new Int32Array(0);
  private fwd = new Uint8Array(0);
  private bwd = new Uint8Array(0);
  private ways = new Int32Array(0);
  private fillMark = new Int32Array(0);

  private ensure(L: number, k: number): void {
    if (this.ePref.length < L + 1) {
      this.ePref = new Int32Array(L + 1);
      this.fPref = new Int32Array(L + 1);
    }
    const fw = (k + 1) * (L + 1);
    if (this.fwd.length < fw) this.fwd = new Uint8Array(fw);
    const bw = (k + 1) * (L + 2);
    if (this.bwd.length < bw) this.bwd = new Uint8Array(bw);
    if (this.ways.length < fw) this.ways = new Int32Array(fw);
    if (this.fillMark.length < L + 1) this.fillMark = new Int32Array(L + 1);
  }

  private noEmpty(a: number, b: number): boolean {
    return this.ePref[b] - this.ePref[a] === 0;
  }
  private noFilled(a: number, b: number): boolean {
    return this.fPref[b] - this.fPref[a] === 0;
  }

  /**
   * Fill the forward/backward tables for (line, clue). fwd[j][i]: blocks
   * 0..j-1 fit in [0, i). bwd[j][i]: blocks j..k-1 fit in [i, L). False when
   * no placement fits the line's known cells at all.
   */
  tables(line: Int8Array, clue: number[]): boolean {
    const L = line.length;
    const k = clue.length;
    this.ensure(L, k);
    for (let i = 0; i < L; i++) {
      this.ePref[i + 1] = this.ePref[i] + (line[i] === EMPTY ? 1 : 0);
      this.fPref[i + 1] = this.fPref[i] + (line[i] === FILLED ? 1 : 0);
    }
    const W1 = L + 1;
    const fwd = this.fwd;
    for (let i = 0; i <= L; i++) fwd[i] = this.noFilled(0, i) ? 1 : 0;
    // Boundaries the loops below never write (scratch is reused across calls,
    // so stale values would poison the DP): no block fits in an empty prefix.
    for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        if (!ok) {
          const s = i - len;
          if (s >= 0 && this.noEmpty(s, i)) {
            ok = j === 1
              ? fwd[s] === 1
              : s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
          }
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;
    const W2 = L + 2;
    const bwd = this.bwd;
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = this.noFilled(i, L) ? 1 : 0;
    // Boundaries the loop below never writes: no block fits in an empty suffix.
    for (let j = 0; j < k; j++) { bwd[j * W2 + L] = 0; bwd[j * W2 + L + 1] = 0; }
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      const next = (j + 1) * W2;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        if (!ok) {
          const e = i + len;
          if (e <= L && this.noEmpty(i, e)) {
            ok = j === k - 1
              ? bwd[k * W2 + e] === 1
              : e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
          }
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }
    return true;
  }

  /**
   * Solve one line exactly: write into `out` every cell all consistent
   * placements agree on (FILLED / EMPTY / UNKNOWN). False when no placement
   * fits, or some cell can be neither filled nor empty.
   */
  solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
    if (!this.tables(line, clue)) return false;
    const L = line.length;
    const k = clue.length;
    const W1 = L + 1;
    const W2 = L + 2;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const fillMark = this.fillMark;
    for (let i = 0; i <= L; i++) fillMark[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!this.noEmpty(s, s + len)) continue;
        const left = j === 0
          ? fwd[s] === 1
          : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const canFill = run > 0;
      if (line[c] === FILLED) {
        out[c] = FILLED;
        continue;
      }
      let canEmpty = false;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canEmpty = true; break; }
      }
      if (!canFill && !canEmpty) return false;
      out[c] = canFill && canEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
    }
    return true;
  }

  /** Number of placements of the clue consistent with the line, capped at `cap`. */
  countPlacements(line: Int8Array, clue: number[], cap: number): number {
    const L = line.length;
    const k = clue.length;
    this.ensure(L, k);
    for (let i = 0; i < L; i++) {
      this.ePref[i + 1] = this.ePref[i] + (line[i] === EMPTY ? 1 : 0);
      this.fPref[i + 1] = this.fPref[i] + (line[i] === FILLED ? 1 : 0);
    }
    const W1 = L + 1;
    const ways = this.ways;
    for (let i = 0; i <= L; i++) ways[i] = this.noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      ways[base] = 0; // no block fits in an empty prefix (boundary the loop never writes)
      for (let i = 1; i <= L; i++) {
        let v = line[i - 1] !== FILLED ? ways[base + i - 1] : 0;
        const s = i - len;
        if (s >= 0 && this.noEmpty(s, i)) {
          let add = 0;
          if (j === 1) add = ways[s];
          else if (s >= 1 && line[s - 1] !== FILLED) add = ways[prev + s - 1];
          v += add;
        }
        ways[base + i] = v > cap ? cap : v;
      }
    }
    return ways[k * W1 + L];
  }

  /**
   * Every placement of the clue consistent with the line, as full lines
   * (FILLED where a block sits, EMPTY elsewhere). Call only when the count
   * is known small; at most `maxCount` are collected.
   */
  enumPlacements(line: Int8Array, clue: number[], maxCount: number): Int8Array[] {
    if (!this.tables(line, clue)) return [];
    const L = line.length;
    const k = clue.length;
    const W2 = L + 2;
    const bwd = this.bwd;
    const out: Int8Array[] = [];
    const cur = new Int8Array(L).fill(EMPTY);
    const rec = (j: number, pos: number): void => {
      if (out.length >= maxCount) return;
      if (j === k) {
        // pos can be L + 1 when the last block ends at L: nothing is left.
        if (pos > L || this.noFilled(pos, L)) out.push(cur.slice());
        return;
      }
      const len = clue[j];
      for (let s = pos; s + len <= L; s++) {
        if (!this.noEmpty(s, s + len)) continue;
        if (!this.noFilled(pos, s)) continue;
        const e = s + len;
        const rest = j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!rest) continue;
        for (let c = s; c < e; c++) cur[c] = FILLED;
        rec(j + 1, e + 1);
        for (let c = s; c < e; c++) cur[c] = EMPTY;
        if (out.length >= maxCount) return;
      }
    };
    rec(0, 0);
    return out;
  }
}

type Budget = { lineSolves: number; maxLineSolves: number; nodes: number; maxNodes: number; exhausted: boolean };

/** Per-puzzle scratch for propagation (shared across search levels: propagation is never re-entered). */
class Context {
  readonly line = new LineWork();
  readonly rowDirty: Uint8Array;
  readonly colDirty: Uint8Array;
  readonly rowBuf: Int8Array;
  readonly rowOut: Int8Array;
  readonly colBuf: Int8Array;
  readonly colOut: Int8Array;
  constructor(puzzle: Puzzle) {
    const { width: W, height: H } = puzzle;
    this.rowDirty = new Uint8Array(H);
    this.colDirty = new Uint8Array(W);
    this.rowBuf = new Int8Array(W);
    this.rowOut = new Int8Array(W);
    this.colBuf = new Int8Array(H);
    this.colOut = new Int8Array(H);
  }
}

/**
 * Line solving to a fixed point on `grid` (changed in place). With no seed,
 * every line starts dirty; with (seedRow, seedCol) only that row and column
 * do (a trial that changed one cell); seedCross 1 dirties every row as well,
 * 2 every column (a trial that changed a whole row / column). A seeded run
 * reaches the same fixed point as a full one: the parent grid was already
 * at a fixed point, so only lines touching the changed cells can move.
 * 'solved' | 'stuck' | 'contradiction' | 'budget' (work cap hit).
 */
function propagate(puzzle: Puzzle, grid: Int8Array, ctx: Context, budget: Budget, seedRow = -1, seedCol = -1, seedCross = 0): string {
  const { width: W, height: H, rows, cols } = puzzle;
  if (seedRow < 0 && seedCol < 0 && seedCross === 0) {
    ctx.rowDirty.fill(1);
    ctx.colDirty.fill(1);
  } else {
    ctx.rowDirty.fill(0);
    ctx.colDirty.fill(0);
    if (seedRow >= 0) ctx.rowDirty[seedRow] = 1;
    if (seedCol >= 0) ctx.colDirty[seedCol] = 1;
    if (seedCross === 1) ctx.rowDirty.fill(1);
    if (seedCross === 2) ctx.colDirty.fill(1);
  }
  for (;;) {
    let moved = false;
    for (let y = 0; y < H; y++) {
      if (!ctx.rowDirty[y]) continue;
      ctx.rowDirty[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        ctx.rowBuf[x] = grid[y * W + x];
        if (ctx.rowBuf[x] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++budget.lineSolves > budget.maxLineSolves) return 'budget';
      if (!ctx.line.solveLine(ctx.rowBuf, rows[y], ctx.rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (ctx.rowOut[x] !== ctx.rowBuf[x]) {
          grid[y * W + x] = ctx.rowOut[x];
          ctx.colDirty[x] = 1;
          moved = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!ctx.colDirty[x]) continue;
      ctx.colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        ctx.colBuf[y] = grid[y * W + x];
        if (ctx.colBuf[y] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++budget.lineSolves > budget.maxLineSolves) return 'budget';
      if (!ctx.line.solveLine(ctx.colBuf, cols[x], ctx.colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (ctx.colOut[y] !== ctx.colBuf[y]) {
          grid[y * W + x] = ctx.colOut[y];
          ctx.rowDirty[y] = 1;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(puzzle, grid) ? 'solved' : 'contradiction';
}

/** Line solving alone on an empty grid: 'solved' | 'stuck' | 'contradiction'. */
export function lineSolveStatus(puzzle: Puzzle): string {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const ctx = new Context(puzzle);
  const budget: Budget = { lineSolves: 0, maxLineSolves: 1e9, nodes: 0, maxNodes: 1e9, exhausted: false };
  return propagate(puzzle, grid, ctx, budget);
}

const COUNT_CAP = 64; // placements counted past this are all just "many"
const ENUM_MAX = 32; // branch on a line's placements only when this few or fewer

/** Depth-first search for a grid satisfying every clue; null when none found within budget. */
function dfs(puzzle: Puzzle, grid: Int8Array, ctx: Context, budget: Budget, seedRow = -1, seedCol = -1, seedCross = 0): Int8Array | null {
  if (budget.exhausted) return null;
  if (++budget.nodes > budget.maxNodes) { budget.exhausted = true; return null; }
  const status = propagate(puzzle, grid, ctx, budget, seedRow, seedCol, seedCross);
  if (status === 'solved') return grid;
  if (status === 'contradiction') return null;
  if (status === 'budget') { budget.exhausted = true; return null; }
  const { width: W, height: H, rows, cols } = puzzle;
  // Branch candidates: the fewest-unknown unsolved lines (cheap to find).
  // Placements are counted only for those few, and the branch goes to the
  // fewest placements of them.
  const cands: { isRow: boolean; idx: number; unk: number }[] = [];
  const consider = (isRow: boolean, idx: number, unk: number): void => {
    if (unk === 0) return;
    let at = cands.length;
    while (at > 0 && cands[at - 1].unk > unk) at--;
    if (at < 5) {
      cands.splice(at, 0, { isRow, idx, unk });
      if (cands.length > 5) cands.pop();
    }
  };
  for (let y = 0; y < H; y++) {
    let unk = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) unk++;
    consider(true, y, unk);
  }
  for (let x = 0; x < W; x++) {
    let unk = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) unk++;
    consider(false, x, unk);
  }
  let bestIsRow = true;
  let bestIdx = -1;
  let bestCount = Infinity;
  for (const c of cands) {
    const buf = c.isRow ? ctx.rowBuf : ctx.colBuf;
    if (c.isRow) {
      for (let x = 0; x < W; x++) buf[x] = grid[c.idx * W + x];
    } else {
      for (let y = 0; y < H; y++) buf[y] = grid[y * W + c.idx];
    }
    const n = ctx.line.countPlacements(buf, c.isRow ? rows[c.idx] : cols[c.idx], COUNT_CAP);
    if (n < bestCount) { bestCount = n; bestIsRow = c.isRow; bestIdx = c.idx; }
  }
  if (bestIdx < 0) return null; // should not happen: stuck means unknowns exist
  if (bestCount <= ENUM_MAX) {
    const line = bestIsRow ? ctx.rowBuf : ctx.colBuf;
    if (bestIsRow) {
      for (let x = 0; x < W; x++) line[x] = grid[bestIdx * W + x];
    } else {
      for (let y = 0; y < H; y++) line[y] = grid[y * W + bestIdx];
    }
    const clue = bestIsRow ? rows[bestIdx] : cols[bestIdx];
    const placements = ctx.line.enumPlacements(line, clue, ENUM_MAX);
    for (const pl of placements) {
      const g = grid.slice();
      if (bestIsRow) {
        for (let x = 0; x < W; x++) g[bestIdx * W + x] = pl[x];
      } else {
        for (let y = 0; y < H; y++) g[y * W + bestIdx] = pl[y];
      }
      const r = bestIsRow
        ? dfs(puzzle, g, ctx, budget, bestIdx, -1, 2)
        : dfs(puzzle, g, ctx, budget, -1, bestIdx, 1);
      if (r !== null) return r;
      if (budget.exhausted) return null;
    }
    return null;
  }
  // Too many placements to branch on the whole line: branch on one cell of it.
  let cell = -1;
  if (bestIsRow) {
    for (let x = 0; x < W; x++) {
      if (grid[bestIdx * W + x] === UNKNOWN) { cell = bestIdx * W + x; break; }
    }
  } else {
    for (let y = 0; y < H; y++) {
      if (grid[y * W + bestIdx] === UNKNOWN) { cell = y * W + bestIdx; break; }
    }
  }
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    const r = dfs(puzzle, g, ctx, budget, (cell / W) | 0, cell % W, 0);
    if (r !== null) return r;
    if (budget.exhausted) return null;
  }
  return null;
}

export type SolveResult = { grid: Int8Array; solved: boolean; lineSolves: number; nodes: number };

/** Solve one puzzle. On failure the grid is the line-solved partial grid (unknowns as '.'). */
export function solvePuzzle(puzzle: Puzzle, maxLineSolves = 400000, maxNodes = 100000): SolveResult {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const ctx = new Context(puzzle);
  const budget: Budget = { lineSolves: 0, maxLineSolves, nodes: 0, maxNodes, exhausted: false };
  const found = dfs(puzzle, grid, ctx, budget);
  return {
    grid: found ?? grid,
    solved: found !== null,
    lineSolves: budget.lineSolves,
    nodes: budget.nodes,
  };
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inputDir).sort()) {
    let puzzle: Puzzle;
    try {
      if (!statSync(join(inputDir, id)).isDirectory()) continue;
      puzzle = parsePuzzle(readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8'));
    } catch {
      continue;
    }
    // Work budget scales with the puzzle so the whole set stays far inside
    // the 60-second wall; it is a count of line solves, never the clock, so
    // two runs write the same bytes. The hard tiers (40-50, 60-70 at ~50%
    // density) are not solved by this search at any budget I could afford
    // inside the wall (see TRANSCRIPT.md), so their budget is only enough
    // to fail fast; the easy tiers solve in a few thousand line solves.
    const area = puzzle.width * puzzle.height;
    const maxLineSolves = area <= 1200 ? 60000 : area <= 2600 ? 120000 : 80000;
    const t0 = process.hrtime.bigint();
    const { grid, solved, lineSolves, nodes } = solvePuzzle(puzzle, maxLineSolves, 200000);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (process.env.NONO_DEBUG) {
      console.error(`${id} ${puzzle.width}x${puzzle.height} solved=${solved} lineSolves=${lineSolves} nodes=${nodes} ${ms.toFixed(0)}ms`);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), gridText(puzzle, grid), 'utf8');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
