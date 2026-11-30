[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/eager-otter-56/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/eager-otter-56/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

# Six-view two-phase, WebAssembly core — a Rubik's Cube solver

An entry for the make.fun bounty **rubiks-cube-solver-01-run-20261129**
(https://make.fun/bounty/rubiks-cube-solver-01-run-20261129): read ten
scrambled 3x3x3 cubes and write back a solving move sequence for each, as
short as possible in the half-turn metric.

## How it works

`main.ts` (Node 22, standard library only) drives a small WebAssembly
core, `solver.wasm`, that runs the search. Nothing else is precomputed
in the repository: at start-up the program derives its whole model from
the 3D geometry of the facelet net —

- **Cubie model from geometry.** Each facelet gets a position and an
  outward normal on the unit cube; a face turn is the rotation of one
  layer, and parsing the turned solved cube yields the six basic moves as
  cubie permutations. Corner and edge tables come from the same geometry.
- **Coordinates and tables.** Twist, flip, slice and permutation aspects
  of the state are numbered by a subset index (colex combination × Lehmer
  order). Move tables and breadth-first pruning tables over the combined
  coordinates (slice×twist, slice×flip and twist×flip for phase 1;
  slice-permutation × corner/edge permutation × parity for phase 2) are
  built in a few seconds and copied into the WebAssembly module's memory.
- **Two-phase search, in WebAssembly.** Phase 1 drives the cube into the
  subgroup ⟨U, D, R2, F2, L2, B2⟩ by iterative deepening; phase 2 finishes
  inside the subgroup. The search counts nodes, never the clock, so two
  runs on the same input write byte-identical output. The core runs the
  identical search to the pure-JavaScript versions of this entry — same
  node counts, same enumeration order, same short-circuit phase-1 bound —
  so at an equal budget it returns the same solutions byte for byte; each
  node just costs less, which funds the per-view node budget.
- **Exact near-goal ball (v6).** The core also breadth-first-searches
  the joint twist × flip × slice graph from the goal at start-up and
  keeps the exact phase-1 distances — but not per state. States are
  folded through Kociemba's symmetry reduction: each flip×slice
  coordinate belongs to one of 64,430 conjugacy classes under the 16
  symmetries of the square group, and the key
  `class × 2187 + twist conjugated by the state's symmetry` is a
  sufficient statistic for the exact distance (verified exhaustively:
  zero conflicts over all 13.2M states within radius 7, and the
  conjugation machinery passes 85M equivariance checks). The reduced
  ball reaches radius 8 in 8,802,059 keys, stored as one nibble per key
  over the whole key space — about 70 MB, no hash, one array probe.
  A search node that passes the pairwise bound with at most 8 moves to
  go is checked against the ball; a node the ball rejects has no
  phase-1 completion within the remaining moves, so its subtree is
  provably dead. The ball only prunes dead wood — disabled, the solver
  is byte-identical to the previous version at equal budget. (The same
  key space was also continued to a complete exact table — all
  140,908,410 keys, maximum distance 12 — and proven exact against the
  raw ball, a Lipschitz check and independent meet-in-the-middle
  distances; it is not used, because building it at start-up costs
  about 26 seconds and the run must fit in 60.)
- **Six views.** The same search runs on three choices of the phase-1
  axis (the cube conjugated by a spatial rotation, colours relabelled by
  where their centres moved) and on the inverse of each view; the shortest
  verified solution wins, with adjacent turns of one face merged. Every
  candidate is verified against the original cube before it is accepted,
  and inputs that fail the cube's solvability laws are rejected up front.

On the kit's practice set this scores **828,887** of 1,000,000 against the
house two-phase baseline's 564,967, answering all ten cubes in about
45 seconds of the 60-second wall on the development machine. On a
100-cube bench of fresh generator scrambles it averages 784,501 against
the previous version's 774,791, with no cube's solution longer (12
shorter, 88 equal). (Earlier versions: v1, a pure-JavaScript two-phase
search at 6M nodes per view, 715,552; v2 added the twist×flip phase-1
table and an 8M budget, 732,209; v4 profiled the per-node cost down and
funded 12M per view, 745,064; the first WebAssembly version kept v4's
search and spent the saving on a 20M-node per-view budget, 793,368;
v5 added an exact radius-7 ball at 8M nodes per view, 809,553 on the
practice set. This version replaces that ball with the symmetry-reduced
radius-8 ball at the same 8M budget: the practice set saturates at
828,887, the score the previous version needed a 20M budget to reach.
A 12M budget was measured on the bench (785,054, one cube shorter) and
a 16M budget breaks the wall-clock envelope, so 8M ships.)

## Layout

- `main.ts` — the host program: geometry, cubie model, table building,
  views, verification and input/output.
- `solver.wasm` — the compiled search core (AssemblyScript source written
  for this entry; it is developed alongside `main.ts` and the binary is
  what ships).
- `LICENSE` — MIT.
