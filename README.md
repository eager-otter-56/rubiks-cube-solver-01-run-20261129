[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/eager-otter-56/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/eager-otter-56/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

# Six-view two-phase — a Rubik's Cube solver

An entry for the make.fun bounty **rubiks-cube-solver-01-run-20261129**
(https://make.fun/bounty/rubiks-cube-solver-01-run-20261129): read ten
scrambled 3x3x3 cubes and write back a solving move sequence for each, as
short as possible in the half-turn metric.

## How it works

`main.ts` (Node 22, standard library only) is a single self-contained
program. Nothing is precomputed in the repository: at start-up it derives
its whole model from the 3D geometry of the facelet net —

- **Cubie model from geometry.** Each facelet gets a position and an
  outward normal on the unit cube; a face turn is the rotation of one
  layer, and parsing the turned solved cube yields the six basic moves as
  cubie permutations. Corner and edge tables come from the same geometry.
- **Coordinates and tables.** Twist, flip, slice and permutation aspects
  of the state are numbered by a subset index (colex combination × Lehmer
  order). Move tables and breadth-first pruning tables over the combined
  coordinates (slice×twist, slice×flip and twist×flip for phase 1;
  slice-permutation × corner/edge permutation × parity for phase 2) are
  built in a few seconds. The phase-1 bound is the max of the three
  phase-1 tables.
- **Two-phase search.** Phase 1 drives the cube into the subgroup
  ⟨U, D, R2, F2, L2, B2⟩ by iterative deepening; phase 2 finishes inside
  the subgroup. The search counts nodes, never the clock, so two runs on
  the same input write byte-identical output.
- **Six views.** The same search runs on three choices of the phase-1
  axis (the cube conjugated by a spatial rotation, colours relabelled by
  where their centres moved) and on the inverse of each view, under a
  fixed node budget per view; the shortest verified solution wins, with
  adjacent turns of one face merged.

On the kit's practice set this scores **745,064** of 1,000,000 against the
house two-phase baseline's 564,967, answering all ten cubes in about
40 seconds of the 60-second wall on the development machine. (Version 2:
the twist×flip phase-1 table and an 8M-node per-view budget lifted the
score from version 1's 715,552 to 732,209. Version 4: profiling cut the
per-node cost of phase 1 — the slice combination rides its own move
table, and the twist×flip table is only consulted when the two slice
tables have not already decided the bound — which funded a 12M-node
per-view budget in roughly the same wall-clock envelope.)

## Layout

- `main.ts` — the whole solver.
- `LICENSE` — MIT.
