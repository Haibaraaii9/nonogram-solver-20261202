# Nonogram Solver — make.fun `nonogram-solver-01-run-20261202`

[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun)
[![Node 22](https://img.shields.io/badge/node-22-green)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A fast, deterministic nonogram solver in a single `main.ts` (Node 22, stdlib
only, no installs). One run answers all 10 puzzles of a set within the 60 s
wall budget, with node-count budgets only — never the wall clock — so two
executions are byte-identical.

## How it works

1. **Exact line solving.** Each row/column is solved exactly by a
   forward/backward DP over block placements: a cell is forced iff it has the
   same value in every placement consistent with the current state. DP tables
   live in reused scratch buffers, so the hot path allocates nothing.
2. **Worklist propagation** to a fixed point, seeded after a branch with only
   the lines that can change.
3. **Placement probing.** For the most constrained line, every placement is
   tried with full propagation; placements that contradict are eliminated
   before any recursion, and cells equal in all survivors are forced.
4. **Deep backtracking** on whole lines (never the shallow single-guess of the
   house baseline), with a deterministic node budget per puzzle.
5. **Simulated annealing** (bounded, fixed-seed) on single cell flips for the
   large random puzzles where propagation is nearly vacuous — a bounded
   lottery ticket; unsolved puzzles still get a well-formed partial answer.

## Local practice score

| | score |
|---|---|
| House baseline `line-guess 1.0.0` | **200,000** (2/10) |
| This solver | **400,000** (4/10) |

Small puzzles (15–30 a side) solve exactly in a handful of search nodes.
The 40–70 random puzzles are genuinely hard: line solving leaves ~99% of
cells unknown and single-cell probing forces a median of 2 cells, so exact
search thrashes and annealing plateaus — see `BUILD-NOTES.md` for the honest
numbers and limits.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Layout

- `main.ts` — the whole solver (entrypoint, run as `node main.ts`)
- `README.md`, `LICENSE`, `.makefun/owner.json`, `BUILD-NOTES.md`

## License

MIT — see [LICENSE](LICENSE).
