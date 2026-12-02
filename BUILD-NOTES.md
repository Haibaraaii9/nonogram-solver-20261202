# BUILD-NOTES — nonogram-solver-01 v1

## Strategy
Single-file `main.ts` (Node 22, stdlib only), written from scratch:
1. **Exact line solving** — forward/backward DP over block placements; a cell
   is forced iff it agrees across all consistent placements. DP tables live
   in reused scratch buffers (zero allocation in the hot path). Property-tested
   against brute-force enumeration on 300 random small lines: 0 mismatches
   (solver and placement counter).
2. **Worklist propagation** to a fixed point, seeded after a branch with only
   the lines that can change.
3. **Placement probing** (≤40 placements, depth ≤4): try every placement of
   the most constrained line with full propagation; contradictory placements
   are eliminated before recursing, and cells equal in all survivors are
   forced.
4. **Deep backtracking** on whole lines (min-placement line first), falling
   back to a single-cell branch only when a line has >512 placements.
   Deterministic node-count budgets only — no wall-clock reads anywhere.
5. **Simulated annealing** (bounded, fixed-seed xorshift, geometric cooling)
   on single cell flips for large puzzles, cost = total min-flips over all
   rows+columns. A bounded lottery ticket; unsolved puzzles still get a
   well-formed partial answer (known cells + `.`).

## Local practice score (grade-local, --driver process, 2 executions)

| | score | solved |
|---|---|---|
| House baseline `line-guess 1.0.0` | 200,000 | i001, i003 (2/10) |
| **This solver v1** | **400,000** | i001–i004 (4/10) |

Per-puzzle (practice): i001 ✓, i002 ✓, i003 ✓, i004 ✓, i005 ✗, i006 ✗,
i007 ✗, i008 ✗, i009 ✗, i010 ✗. `answered: 10`, `passed: 1`.
Runtime: execution 1 **13.7 s**, execution 2 **13.6 s** of the 60 s wall
(23%, inside a third). L1 regrade: **reproduced byte for byte**
(determinism confirmed). Entry size: **30,317 bytes** over 6 files
(limit 1 MiB).

## Honest limits (measured, not guessed)
- The practice set's 40–70 puzzles are uniformly random planted grids
  (density 0.49–0.66, per the kit generator). After root propagation,
  i005 still has **1,874 of 1,892 cells unknown**; its best line has **1,740**
  consistent placements. Single-cell probing forces a median of **2 cells**
  and produced **0 contradictions in 80 probes**; a full line placement
  forces only ~2 cells outside the line. Exact search therefore thrashes:
  26k nodes without solving i005.
- Min-conflicts on row placements (tried, then removed) plateaus at cost
  ~612 (block distance) — the landscape is too coarse.
- Flip annealing (min-flips cost) improves steadily (906 → ~26 best on i005
  in 2M flips) but plateaus at cost ~26–32; swap annealing and reheat
  variants plateau the same way. No big puzzle was solved by any stochastic
  method tried within the time budget.
- Small puzzles (15–30 a side) solve exactly in 1–5 search nodes each.

## Files
- `main.ts` (entrypoint), `README.md`, `LICENSE` (MIT, SPDX line),
  `.makefun/owner.json` (wallet `DdBSq1...`), `BUILD-NOTES.md`,
  `prompt.txt` (user's verbatim prompt), `.gitignore`
  (excludes `makefun-keypair.json`, `sim/`, `bundle.tar.gz`,
  `muse-usage.json`, `out/`). The keypair was copied into the workdir for
  signing only and is **never committed** (verified via `git ls-files`).

## Determinism
Budgets are node counts (DFS) and flip counts (annealing) with fixed PRNG
seeds; the program reads no clock and no randomness from the environment.
Two local runs and the grader's two executions all agree byte for byte.
