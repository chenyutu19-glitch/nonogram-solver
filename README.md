[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/chenyutu19-glitch/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/chenyutu19-glitch/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

# Nonogram solver

One program, `main.ts`, that answers a whole set of nonograms in one run.
Node 22 runs it as `node main.ts` (erasable TypeScript, standard library
only, no dependencies, no build step).

## How it works

- **Exact line solving** by forward/backward dynamic programming over each
  row's and column's block placements, iterated to a fixed point. The DP
  settles every cell all consistent placements agree on, and reports a
  contradiction when no placement fits.
- **Depth-first search** when line solving stalls: it branches on the
  unsolved line with the fewest consistent placements (counted by a capped
  DP), trying every placement of that line when there are few, or one cell
  of it filled, then empty. Propagation between branches re-solves only the
  lines the branch touched.
- **Deterministic work budget**: the search is capped by a count of line
  solves, never by the clock, so two runs write the same bytes. A puzzle
  the search cannot finish is still answered with its line-solved partial
  grid, so every instance is answered in the stated format.

## Input and output

- Reads `/input/<id>/puzzle.txt` for every instance id: `<width> <height>`,
  then one line of block lengths a row (top to bottom), then one a column
  (left to right); an empty line's clue is `0`.
- Writes `/output/<id>/solution.txt`: one line a row, `#` filled, `.` empty.
  (`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the directories for
  local runs, as the kit's starter does.)

## Local results (practice set, kit)

- Practice set: **5 of 10 solved, 500,000 of 1,000,000** (about 12 s for
  the whole set, far inside the 60 s wall). The house baseline line-guess
  1.0.0 scores 200,000 on the same set.
- Two freshly drawn sets (same generator, different seeds): 400,000 and
  500,000; the baseline scores 300,000 and 400,000 on those.

The 40–50 and 60–70 puzzles at ~50% density are not solved by this search:
line solving alone settles almost no cell there, and the search tree is too
wide for the wall budget. See TRANSCRIPT.md for the full honest record.
