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
- **Complete exact phase-1 table (v8).** The core also computes the
  exact phase-1 distance of every state at start-up — but not per
  state. States are folded through Kociemba's symmetry reduction:
  each flip×slice coordinate belongs to one of 64,430 conjugacy
  classes under the 16 symmetries of the square group, and the key
  `class × 2187 + twist conjugated by the state's symmetry` is a
  sufficient statistic for the exact distance (verified exhaustively:
  zero conflicts over all 13.2M states within radius 7, and the
  conjugation machinery passes 85M equivariance checks). The whole
  key space — all 140,908,410 keys, maximum distance 12 — is stored
  as one nibble per key, about 70 MB, no hash, one array probe.
  Building it forward costs ~27 s, too much of the run, so it is
  built in two directions: a bitset breadth-first search forward
  through radius 9 (60,900,935 keys), then layers 10, 11 and 12
  backward — a key at distance t has a neighbour at distance t − 1
  and a key farther out has none, so scanning the unlabelled keys
  class by class and probing their neighbours in the fixed move
  order labels each layer exactly (384,232,196 probes for layer 10,
  matching the first-hit model to the digit). The build takes ~11 s
  and is proven, not sampled: layer counts reproduce the known
  census exactly, all 13.2M near-goal states agree with an
  independently built ball, and 1.8M consistency pairs and 300k
  conjugation checks pass clean.
- **Deep tier (v8).** After the ordinary six-view search, cubes
  still at 17 moves or more get a second tier under the exact bound:
  phase-1 depths up to 13 in every view, then an exact depth-14
  enumeration funded from a run-wide node pool, longest incumbents
  first. Its phase 1 tests the bound on the child inside the
  parent's move loop — at a depth-14 fringe that is ~8× fewer calls
  than testing on entry, for the same tree — and phase 2 opens with
  no restriction from phase 1's last move (the opposite-face
  ordering rule, sound inside a phase, silently blocks
  decompositions across the boundary: the practice set's hardest
  cube has a 17-move split that ends phase 1 with L and must open
  phase 2 with R′). Every candidate is verified against the original
  cube before it is accepted, like every other pass.
- **Six views.** The same search runs on three choices of the phase-1
  axis (the cube conjugated by a spatial rotation, colours relabelled by
  where their centres moved) and on the inverse of each view; the shortest
  verified solution wins, with adjacent turns of one face merged. Every
  candidate is verified against the original cube before it is accepted,
  and inputs that fail the cube's solvability laws are rejected up front.

On the kit's practice set this scores **835,615** of 1,000,000 against the
house two-phase baseline's 564,967. On a 100-cube bench of fresh
generator scrambles it averages **793,589** against the previous
version's 784,501, with no cube's solution longer (11 shorter, 89
equal). The wall time is the honest cost of the deep tier: on the
development machine (a throttled shared VM whose rate swings ~2× by
the hour) a ten-cube set takes ~50 s in a fast hour and up to ~90 s
in a slow one, against the previous version's ~31 s / ~50 s — the
node pools are sized so the deep tier spends a bounded budget
however fast the machine runs, and an uncapped deep tier reaches
822,083 on the same bench at roughly eight times the wall time.
(Earlier versions: v1, a pure-JavaScript two-phase search at 6M
nodes per view, 715,552; v2 added the twist×flip phase-1 table and
an 8M budget, 732,209; v4 profiled the per-node cost down and funded
12M per view, 745,064; the first WebAssembly version kept v4's
search and spent the saving on a 20M-node per-view budget, 793,368;
v5 added an exact radius-7 ball at 8M nodes per view, 809,553 on the
practice set; v6 replaced that ball with the symmetry-reduced
radius-8 ball at the same 8M budget and saturated the practice set
at 828,887. This version completes that table and spends it on the
deep tier instead of a bigger ordinary budget.)

## Layout

- `main.ts` — the host program: geometry, cubie model, table building,
  views, verification and input/output.
- `solver.wasm` — the compiled search core (AssemblyScript source written
  for this entry; it is developed alongside `main.ts` and the binary is
  what ships).
- `LICENSE` — MIT.
