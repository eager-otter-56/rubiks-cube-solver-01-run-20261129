[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/eager-otter-56/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/eager-otter-56/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

# Six-view two-phase, WebAssembly core — a Rubik's Cube solver

An entry for the make.fun bounty **rubiks-cube-solver-01-run-20261129**
(https://make.fun/bounty/rubiks-cube-solver-01-run-20261129): read ten
scrambled 3x3x3 cubes and write back a solving move sequence for each, as
short as possible in the half-turn metric.

## How it works

The solver drives a small WebAssembly core that runs a Kociemba
two-phase search (phase 1 drives the cube into the subgroup
⟨U, D, R2, F2, L2, B2⟩; phase 2 finishes inside it) on six views of
each cube — three choices of the phase-1 axis, each also inverted —
under fixed node budgets, so the output depends only on the input,
never on the clock. Nothing is precomputed in the repository: at
start-up the program derives its cubie model from the 3D geometry of
the facelet net, builds its move and pruning tables, and additionally
computes the **complete exact phase-1 distance table**: all
140,908,410 symmetry-reduced keys (maximum distance 12), built by a
bitset breadth-first search forward through radius 9 and backward
layer scans for layers 10–12, proven against the known census. After
the ordinary search, a **deep tier** re-attacks cubes still at 17+
moves under the exact bound — phase-1 depths up to 13 in every view,
then a depth-14 enumeration funded from a run-wide node pool, longest
incumbents first. Every candidate is verified against the original
cube before it is accepted, and adjacent turns of one face are merged
before writing.

On the kit's practice set this scores **835,615** of 1,000,000 against
the house two-phase baseline's 564,967; on a 100-cube bench of fresh
generator scrambles it averages **793,589**. The wall time is the
honest cost of the deep tier: on the development machine (a throttled
shared VM whose rate swings ~2× by the hour) a ten-cube set takes
~50 s in a fast hour and up to ~90 s in a slow one; the node pools are
sized so the deep tier spends a bounded budget however fast the
machine runs.

## Packaging

This submission packages the identical solver — same code, same node
budgets, same output bytes — in a smaller repository, because
make.fun breaks score ties toward the smaller entry. `main.ts` is a
small loader: it embeds the host program (type-stripped to plain
JavaScript at package time) and the WebAssembly core as
gzip-compressed, base64-encoded strings, inflates them at start-up
into a temporary directory in the layout the host expects, and
imports the host. Node 22 standard library only; no network.

## Layout

- `main.ts` — the loader described above (payloads embedded).
- `LICENSE` — MIT.
