// Two-phase Rubik's Cube search core, ported from the JavaScript solver
// in ../../work-v4/main.ts (version 4 of the pure-JS entry).
//
// This module holds ONLY the search. Every move table and pruning table
// is built by the JavaScript host from the same cubie model the JS
// solver uses, then written into this module's memory through the
// pointer getters below before the first search runs. The search
// mirrors the JS one decision for decision — same node counting, same
// short-circuit phase-1 bound, same enumeration order — so at an equal
// node budget it returns exactly the JS solver's solutions; the point
// of the port is that each node costs far less here, so a much larger
// budget fits in the same wall-clock envelope.
//
// The hot loops read the tables through raw load/store intrinsics at
// base pointers captured once from the typed arrays' data starts:
// going through the managed typed-array objects on every access (load
// the object, load its data start, bounds-check) measurably halved the
// node rate, and the tables never move or resize after start-up, so
// the captured bases stay valid for the module's whole life.

// ---------------------------------------------------------------- sizes
const N_SLICE: i32 = 495; // combinations of the slice coordinate
const N_SLICE_PERM: i32 = 24; // permutations of the slice edges in the slice
const N_FLIP: i32 = 2048;
const N_TWIST: i32 = 2187;
const N_FS: i32 = 1013760; // flip x slice coordinate pairs
const N_CLASS: i32 = 64430; // flip-slice symmetry classes
const N_KEY: i32 = 140908410; // N_CLASS * N_TWIST keys in the exact table
const N_STAB: i32 = 66981; // total (class, stabilizer) pairs

// ------------------------------------------------------- tables (host-filled)
// Move tables, one row of 18 per coordinate value.
const mvTwist = new Int32Array(2187 * 18);
const mvFlip = new Int32Array(2048 * 18);
const mvFrToBr = new Int32Array(11880 * 18);
const mvUrf = new Int32Array(20160 * 18);
const mvUrToUl = new Int32Array(11880 * 18);
const mvUbToDf = new Int32Array(11880 * 18);
const mvUrToDf = new Int32Array(20160 * 18);
const mergeT = new Int32Array(336 * 336);
const mvSlicePerm = new Int32Array(24 * 18);
const mvSlice = new Int32Array(495 * 18);

// Pruning (distance) tables.
const prTwistFlip = new Uint8Array(2187 * 2048);
const prSliceTwist = new Uint8Array(2187 * 495);
const prSliceFlip = new Uint8Array(2048 * 495);
const prSliceUrf = new Uint8Array(20160 * 24 * 2);
const prSliceUr = new Uint8Array(20160 * 24 * 2);

// Symmetry machinery for the exact phase-1 table (host-built from the
// cubie geometry; see the host's buildSymmetry). classidx/sym map a
// flip-slice coordinate to its symmetry class and to a correcting
// symmetry carrying it onto the class representative; conjTwist is the
// twist coordinate's conjugation action; reps holds each class's
// representative fs; stabFlat/stabOff list each class's stabilizer.
const classidxA = new Int32Array(N_FS);
const symA = new Int32Array(N_FS);
const conjTwistA = new Int32Array(16 * 2187);
const repsA = new Int32Array(N_CLASS);
const stabFlat = new Int32Array(N_STAB);
const stabOff = new Int32Array(N_CLASS + 1);

// Pointer getters so the host can fill the tables.
export function pMvTwist(): usize { return mvTwist.dataStart; }
export function pMvFlip(): usize { return mvFlip.dataStart; }
export function pMvFrToBr(): usize { return mvFrToBr.dataStart; }
export function pMvUrf(): usize { return mvUrf.dataStart; }
export function pMvUrToUl(): usize { return mvUrToUl.dataStart; }
export function pMvUbToDf(): usize { return mvUbToDf.dataStart; }
export function pMvUrToDf(): usize { return mvUrToDf.dataStart; }
export function pMerge(): usize { return mergeT.dataStart; }
export function pMvSlicePerm(): usize { return mvSlicePerm.dataStart; }
export function pMvSlice(): usize { return mvSlice.dataStart; }
export function pPrTwistFlip(): usize { return prTwistFlip.dataStart; }
export function pPrSliceTwist(): usize { return prSliceTwist.dataStart; }
export function pPrSliceFlip(): usize { return prSliceFlip.dataStart; }
export function pPrSliceUrf(): usize { return prSliceUrf.dataStart; }
export function pPrSliceUr(): usize { return prSliceUr.dataStart; }
export function pClassidx(): usize { return classidxA.dataStart; }
export function pSym(): usize { return symA.dataStart; }
export function pConjTwist(): usize { return conjTwistA.dataStart; }
export function pReps(): usize { return repsA.dataStart; }
export function pStabFlat(): usize { return stabFlat.dataStart; }
export function pStabOff(): usize { return stabOff.dataStart; }

// ------------------------------------------------- raw access to the tables
let bMvTwist: usize = 0;
let bMvFlip: usize = 0;
let bMvFrToBr: usize = 0;
let bMvUrf: usize = 0;
let bMvUrToUl: usize = 0;
let bMvUbToDf: usize = 0;
let bMvUrToDf: usize = 0;
let bMerge: usize = 0;
let bMvSlicePerm: usize = 0;
let bMvSlice: usize = 0;
let bPrTwistFlip: usize = 0;
let bPrSliceTwist: usize = 0;
let bPrSliceFlip: usize = 0;
let bPrSliceUrf: usize = 0;
let bPrSliceUr: usize = 0;
let bClassidx: usize = 0;
let bSym: usize = 0;
let bConjTwist: usize = 0;
let bReps: usize = 0;
let bStabFlat: usize = 0;
let bStabOff: usize = 0;

@inline
function g32(base: usize, idx: i32): i32 { return load<i32>(base + (usize(idx) << 2)); }
@inline
function g8(base: usize, idx: i32): i32 { return i32(load<u8>(base + usize(idx))); }
@inline
function s32(base: usize, idx: i32, v: i32): void { store<i32>(base + (usize(idx) << 2), v); }

// ------------------------------------------- exact phase-1 distance table
// The exact distance to the phase-1 goal (twist 0, flip 0, slice
// combination 494), stored over the symmetry-reduced key space
// key(twist, fs) = classidx[fs] * 2187 + conjTwist[twist][sym[fs]].
// The key is a sufficient statistic for the exact distance (verified
// exhaustively against an independent ball: every state mapping to a
// key shares its distance), so one nibble per key — two keys per byte
// of this array, 15 = not yet labelled — carries the exact distance
// of all 2.2 billion (twist, flip, slice) states in ~70 MB. The table
// is built at start-up by a breadth-first search in key space
// (buildKeyBall out to a bounded radius, buildFullTable to the whole
// space); every BFS label write also writes the node's stabilizer
// images, which is required for correctness: a class representative
// with a nontrivial stabilizer has several canonical twists naming
// conjugate triples of the same distance, and skipping them leaves
// nodes labelled one radius late.
const keyDist = new Uint8Array((N_KEY + 1) / 2);
let bKeyDist: usize = 0;
let tabR: i32 = -1; // exact radius built (-1 = table disabled, 99 = full)
let tabMinTogo: i32 = 0; // mode 0 consults the table only for togo >= this
let tabCount: i32 = 0;
let boundMode: i32 = 0; // phase-1 bound discipline; see setBoundMode
const layerCounts = new Int32Array(16);

@inline
function kdGet(key: i32): i32 {
  const b = load<u8>(bKeyDist + (usize(key) >> 1));
  return (key & 1) ? (b >> 4) : (b & 15);
}

@inline
function kdSet(key: i32, d: i32): void {
  const p = bKeyDist + (usize(key) >> 1);
  const b = load<u8>(p);
  store<u8>(p, (key & 1) ? u8((b & 15) | (d << 4)) : u8((b & 240) | d));
}

// The key of a coordinate pair: the state's own symmetry class, with
// the twist conjugated into the representative's frame.
@inline
function keyOf(twist: i32, fs: i32): i32 {
  return g32(bClassidx, fs) * N_TWIST + g32(bConjTwist, g32(bSym, fs) * N_TWIST + twist);
}

// Exact joint distance of (flip, twist, slice), or -1 when the state
// lies outside the built radius (exact distance > tabR).
@inline
function tabLookup(flip: i32, twist: i32, slice: i32): i32 {
  const d = kdGet(keyOf(twist, flip * N_SLICE + slice));
  return d == 15 ? -1 : d;
}

// ---- key-space BFS ------------------------------------------------
// Frontier lists for the list-based phase (radii whose layers are
// small enough to hold as explicit node lists).
let bfsCur = new Uint32Array(1 << 16);
let bfsNext = new Uint32Array(1 << 16);
let bfsCurN: i32 = 0;
let bfsNextN: i32 = 0;

function bfsPushNext(node: i32): void {
  if (bfsNextN == bfsNext.length) {
    const nb = new Uint32Array(bfsNext.length * 2);
    for (let j = 0; j < bfsNextN; j++) nb[j] = load<u32>(bfsNext.dataStart + (usize(j) << 2));
    bfsNext = nb;
  }
  store<u32>(bfsNext.dataStart + (usize(bfsNextN) << 2), u32(node));
  bfsNextN++;
}

// Label `node` and all its stabilizer images at radius r; returns how
// many were newly labelled. With frontier=true the new nodes also join
// the next frontier list.
function labelNode(node: i32, r: i32, frontier: bool): i32 {
  const c = node / N_TWIST;
  const u = node % N_TWIST;
  const off = g32(bStabOff, c);
  const end = g32(bStabOff, c + 1);
  let added = 0;
  // The first stabilizer entry is always the identity (sym 0, which
  // stabilizes every class), and the caller has just probed `node`
  // itself as unlabelled — label it without a redundant probe.
  kdSet(node, r);
  added++;
  if (frontier) bfsPushNext(node);
  for (let k = off + 1; k < end; k++) {
    const tau = g32(bStabFlat, k);
    const n2 = c * N_TWIST + g32(bConjTwist, tau * N_TWIST + u);
    if (kdGet(n2) == 15) {
      kdSet(n2, r);
      added++;
      if (frontier) bfsPushNext(n2);
    }
  }
  return added;
}

// Expand one key node (class c, canonical twist u) under all 18 moves
// and label each unlabelled successor key at radius r. Returns the
// number of newly labelled keys (stabilizer images included).
function expandNode(c: i32, u: i32, r: i32, frontier: bool): i32 {
  const rep = g32(bReps, c);
  const repFlip = rep / N_SLICE;
  const repSlice = rep % N_SLICE;
  const tb = u * 18;
  const fb = repFlip * 18;
  const sb = repSlice * 18;
  let added = 0;
  for (let m = 0; m < 18; m++) {
    const ntw = g32(bMvTwist, tb + m);
    const nfs = g32(bMvFlip, fb + m) * N_SLICE + g32(bMvSlice, sb + m);
    const nnode = keyOf(ntw, nfs);
    if (kdGet(nnode) == 15) added += labelNode(nnode, r, frontier);
  }
  return added;
}

// Breadth-first build of the exact table out to radius R in key
// space. Layer sizes must reproduce the independently measured
// census (new keys per radius 1/1/5/44/487/5,841/68,364/776,568/
// 7,950,748 through r8; cumulative 8,802,059 at R=8). Returns the
// number of labelled keys.
export function buildKeyBall(R: i32, minTogo: i32): i32 {
  tabR = R;
  tabMinTogo = minTogo;
  tabCount = 0;
  for (let i = 0; i < 16; i++) layerCounts[i] = 0;
  if (R < 0) return 0;
  // Reset the table to the unlabelled sentinel (nibble 15).
  for (let i = 0; i < keyDist.length; i++) store<u8>(bKeyDist + usize(i), u8(255));
  const goalClass = g32(bClassidx, 494);
  bfsCurN = 0;
  bfsNextN = 0;
  const start = goalClass * N_TWIST;
  const added0 = labelNode(start, 0, true);
  // labelNode pushed into bfsNext; move those into bfsCur as layer 0.
  const tmp = bfsCur; bfsCur = bfsNext; bfsNext = tmp;
  bfsCurN = bfsNextN; bfsNextN = 0;
  tabCount += added0;
  layerCounts[0] = added0;
  for (let r = 1; r <= R; r++) {
    let added: i32 = 0;
    for (let i = 0; i < bfsCurN; i++) {
      const node = i32(load<u32>(bfsCur.dataStart + (usize(i) << 2)));
      added += expandNode(node / N_TWIST, node % N_TWIST, r, true);
    }
    tabCount += added;
    layerCounts[r] = added;
    const t2 = bfsCur; bfsCur = bfsNext; bfsNext = t2;
    bfsCurN = bfsNextN; bfsNextN = 0;
    if (added == 0) break;
  }
  return tabCount;
}

// Continue the key-space BFS from the radius buildKeyBall reached to
// the whole key space (every key labelled; the maximum phase-1
// distance is 11). Deep layers are far too large for frontier lists,
// so this phase scans the table layer by layer instead: a node is
// expanded exactly when the scan finds its distance equal to the
// current radius. Returns the total number of labelled keys.
export function buildFullTable(): i32 {
  if (tabR < 0) return 0;
  let r = tabR + 1;
  while (r <= 15) {
    let added: i32 = 0;
    for (let c = 0; c < N_CLASS; c++) {
      const base = c * N_TWIST;
      for (let u = 0; u < N_TWIST; u++) {
        if (kdGet(base + u) == r - 1) added += expandNode(c, u, r, false);
      }
    }
    tabCount += added;
    layerCounts[r] = added;
    if (added == 0) break;
    r++;
  }
  tabR = 99;
  return tabCount;
}

export function tabEntries(): i32 { return tabCount; }
export function layerAt(r: i32): i32 { return layerCounts[r]; }
export function keyDistAt(key: i32): i32 { const d = kdGet(key); return d == 15 ? -1 : d; }

// The exact phase-1 distance of a root state given by its flip and
// twist coordinates and its frToBr coordinate (the slice combination
// is fr / 24), or -1 when outside the built radius.
export function h1Of(flip: i32, twist: i32, fr: i32): i32 {
  return tabLookup(flip, twist, fr / N_SLICE_PERM);
}

// ---- fast full-table build -----------------------------------------
// The scan-based buildFullTable above costs ~10 ns per edge: every
// successor pays for the classidx and sym lookups inside keyOf, and
// the layer scan touches all 140.9M keys per radius. The fast build
// folds those two lookups into per-(class, move) successor tables —
// for a node (c, u) and move m the successor key is
//   cbBase[c][m] + conjTwist[cbSym[c][m]][ mvTwist[u][m] ]
// because the successor's flip-slice coordinate depends only on the
// class representative and the move — and walks the frontier as a
// bitset over the key space (two 17.6 MB bitsets, ping-ponged), so
// no per-radius scan and no frontier list (the r10 layer alone holds
// 76M keys, far beyond a u32 list inside the memory envelope).
const cbBaseA = new Int32Array(N_CLASS * 18);
const cbSymA = new Int32Array(N_CLASS * 18);
let bCbBase: usize = 0;
let bCbSym: usize = 0;
let cbBuilt: bool = false;

export function buildClassMoves(): void {
  if (cbBuilt) return;
  cbBuilt = true;
  bCbBase = cbBaseA.dataStart;
  bCbSym = cbSymA.dataStart;
  for (let c = 0; c < N_CLASS; c++) {
    const rep = g32(bReps, c);
    const fb = (rep / N_SLICE) * 18;
    const sb = (rep % N_SLICE) * 18;
    const cb = c * 18;
    for (let m = 0; m < 18; m++) {
      const nfs = g32(bMvFlip, fb + m) * N_SLICE + g32(bMvSlice, sb + m);
      s32(bCbBase, cb + m, g32(bClassidx, nfs) * N_TWIST);
      s32(bCbSym, cb + m, g32(bSym, nfs));
    }
  }
}

const N_BITS_WORDS: i32 = (N_KEY + 31) / 32;
const bitsA = new Uint32Array((N_KEY + 31) / 32);
const bitsB = new Uint32Array((N_KEY + 31) / 32);
let curBits: usize = 0;
let nextBits: usize = 0;

// Label `node` and all its stabilizer images at radius r, setting
// their bits in the next frontier bitset; returns the new count.
function labelNodeBits(node: i32, r: i32): i32 {
  const c = node / N_TWIST;
  const u = node % N_TWIST;
  const off = g32(bStabOff, c);
  const end = g32(bStabOff, c + 1);
  let added = 0;
  // Identity image first, unconditionally (see labelNode).
  kdSet(node, r);
  {
    const p = nextBits + (usize(node >> 5) << 2);
    store<u32>(p, load<u32>(p) | (u32(1) << (node & 31)));
  }
  added++;
  for (let k = off + 1; k < end; k++) {
    const tau = g32(bStabFlat, k);
    const n2 = c * N_TWIST + g32(bConjTwist, tau * N_TWIST + u);
    if (kdGet(n2) == 15) {
      kdSet(n2, r);
      const p = nextBits + (usize(n2 >> 5) << 2);
      store<u32>(p, load<u32>(p) | (u32(1) << (n2 & 31)));
      added++;
    }
  }
  return added;
}

// Expand one key node under all 18 moves via the successor tables.
// All 18 successor keys are computed first (small-table work), then
// the distance probes and labels run — measured ~20-27% faster than
// the interleaved form in the expansion micro-benchmark, because the
// probes' memory latency overlaps instead of serializing behind
// each key computation. (Chunked and dual-node batching measured
// slower; per-node batching is the winner.)
function expandFast(c: i32, u: i32, r: i32): i32 {
  const cb = c * 18;
  const tb = u * 18;
  const ks = keyScratch.dataStart;
  for (let m = 0; m < 18; m++) {
    const ntw = g32(bMvTwist, tb + m);
    s32(ks, m, g32(bCbBase, cb + m) + g32(bConjTwist, g32(bCbSym, cb + m) * N_TWIST + ntw));
  }
  let added = 0;
  for (let m = 0; m < 18; m++) {
    const nkey = g32(ks, m);
    if (kdGet(nkey) == 15) added += labelNodeBits(nkey, r);
  }
  return added;
}

// Breadth-first build of the ENTIRE exact table (every key labelled)
// using the bitset frontier. Labels and layer counts are identical to
// the list/scan builds — breadth-first layers are canonical — only
// the price differs. Returns the number of labelled keys.
export function buildFullTableFast(): i32 {
  buildClassMoves();
  tabCount = 0;
  for (let i = 0; i < 16; i++) layerCounts[i] = 0;
  for (let i = 0; i < keyDist.length; i++) store<u8>(bKeyDist + usize(i), u8(255));
  curBits = bitsA.dataStart;
  nextBits = bitsB.dataStart;
  for (let i = 0; i < N_BITS_WORDS; i++) {
    store<u32>(curBits + (usize(i) << 2), u32(0));
    store<u32>(nextBits + (usize(i) << 2), u32(0));
  }
  // Layer 0: label into nextBits, then swap so curBits holds layer 0.
  const start = g32(bClassidx, 494) * N_TWIST;
  const added0 = labelNodeBits(start, 0);
  let t = curBits; curBits = nextBits; nextBits = t;
  layerCounts[0] = added0;
  tabCount += added0;
  let r = 0;
  let layerAdded = added0;
  while (layerAdded > 0 && r < 15) {
    r++;
    let added = 0;
    // Walk the frontier in key order, tracking (class, twist)
    // incrementally — a division per node measurably taxes the walk.
    let c = 0;
    let u = 0;
    for (let w = 0; w < N_BITS_WORDS; w++) {
      let word = load<u32>(curBits + (usize(w) << 2));
      while (word != 0) {
        const bit = i32(ctz(word));
        word &= word - 1;
        const key = (w << 5) + bit;
        if (key >= N_KEY) break;
        // Advance (c, u) to `key` by the gap from the previous key.
        // (c * N_TWIST + u) is the previously processed key.
        let gap = key - (c * N_TWIST + u);
        while (gap >= N_TWIST - u) { gap -= N_TWIST - u; c++; u = 0; }
        u += gap;
        added += expandFast(c, u, r);
      }
    }
    layerCounts[r] = added;
    tabCount += added;
    // Clear the spent frontier and swap.
    for (let i = 0; i < N_BITS_WORDS; i++) store<u32>(curBits + (usize(i) << 2), u32(0));
    t = curBits; curBits = nextBits; nextBits = t;
    layerAdded = added;
  }
  tabR = 99;
  return tabCount;
}

// ---- v8 staged build: forward bitset BFS + backward scan ------------
// The full exact table in three stages. Stage 1 is the bitset forward
// BFS (the buildFullTableFast engine) stopped after layer R: exact
// labels through R with stabilizer closure. Stage 2 labels one further
// layer BACKWARD: a key at distance t has a neighbour at distance t-1
// (the penultimate node of any shortest path), and a key at distance
// greater than t has none (one move changes the key distance by at
// most one), so scanning the still-unlabelled keys in class units
// (fixed class, all 2187 twists, per move — the layout measured at
// 2.2 ns/probe) and probing the key-graph neighbours in the fixed move
// order labels layer t exactly. The neighbour probed for (class c,
// twist u) under move m is the same successor the forward BFS expands
// (cbBase/cbSym + conjTwist over the transposed twist table); the 18
// moves are closed under inversion, so this successor relation is the
// true adjacency of the key graph — probing it in either direction
// tests the same edges. No stabilizer-closure writes are needed in a
// backward pass: every key finds its own distance. Stage 3 folds any
// key still unlabelled to a caller-chosen value as a safety net (an
// admissible bound when the value does not exceed the true distance);
// after backward passes for layers 10, 11 and 12 the expected fold
// count is zero, the key graph's diameter being 12.

const twTA = new Int32Array(18 * N_TWIST); // twist table transposed: twT[m * 2187 + t]
let twTBuilt = false;

// buildTwistT builds the move-major form of the twist table so the
// backward scan streams twists sequentially.
export function buildTwistT(): void {
  if (twTBuilt) return;
  twTBuilt = true;
  const bTwT = twTA.dataStart;
  const bTwist = mvTwist.dataStart;
  for (let t = 0; t < N_TWIST; t++) {
    const tb = t * 18;
    for (let m = 0; m < 18; m++) {
      s32(bTwT, m * N_TWIST + t, g32(bTwist, tb + m));
    }
  }
}

// buildForwardBits(R): the buildFullTableFast bitset BFS, stopped
// after layer R has been labelled; tabR is set to R. Layer counts and
// labels are identical to the full build's first R layers.
export function buildForwardBits(R: i32): i32 {
  buildClassMoves();
  tabCount = 0;
  for (let i = 0; i < 16; i++) layerCounts[i] = 0;
  for (let i = 0; i < keyDist.length; i++) store<u8>(bKeyDist + usize(i), u8(255));
  curBits = bitsA.dataStart;
  nextBits = bitsB.dataStart;
  for (let i = 0; i < N_BITS_WORDS; i++) {
    store<u32>(curBits + (usize(i) << 2), u32(0));
    store<u32>(nextBits + (usize(i) << 2), u32(0));
  }
  const start = g32(bClassidx, 494) * N_TWIST;
  const added0 = labelNodeBits(start, 0);
  let t = curBits; curBits = nextBits; nextBits = t;
  layerCounts[0] = added0;
  tabCount += added0;
  let r = 0;
  let layerAdded = added0;
  while (layerAdded > 0 && r < R) {
    r++;
    let added = 0;
    let c = 0;
    let u = 0;
    for (let w = 0; w < N_BITS_WORDS; w++) {
      let word = load<u32>(curBits + (usize(w) << 2));
      while (word != 0) {
        const bit = i32(ctz(word));
        word &= word - 1;
        const key = (w << 5) + bit;
        if (key >= N_KEY) break;
        let gap = key - (c * N_TWIST + u);
        while (gap >= N_TWIST - u) { gap -= N_TWIST - u; c++; u = 0; }
        u += gap;
        added += expandFast(c, u, r);
      }
    }
    layerCounts[r] = added;
    tabCount += added;
    for (let i = 0; i < N_BITS_WORDS; i++) store<u32>(curBits + (usize(i) << 2), u32(0));
    t = curBits; curBits = nextBits; nextBits = t;
    layerAdded = added;
  }
  tabR = R;
  return tabCount;
}

// Probes performed by buildBackwardLayer (cumulative).
let bwProbesG: i64 = 0;
export function bwProbes(): f64 { return bwProbesG as f64; }
export function bwProbesReset(): void { bwProbesG = 0; }

// Scratch list of one class's still-unlabelled twists.
const unlab = new Int32Array(N_TWIST);

// buildBackwardLayer(target): label every still-unlabelled key that
// has a neighbour labelled target - 1 with the value target. A key
// labelled during this pass cannot cause another key to be labelled
// in the same pass (only the value target - 1 is probed for), so the
// pass is exact whenever layers below target are. Each class's
// unlabelled twists are collected once, then probed move by move in
// the fixed move order (each pass compacts out the keys it labels),
// so every key is probed exactly until its first hit — the probe
// count is the first-hit count of the per-key scan. Returns the
// number of keys labelled.
export function buildBackwardLayer(target: i32): i32 {
  buildClassMoves();
  buildTwistT();
  const want = target - 1;
  const bTwT = twTA.dataStart;
  const unlabB = unlab.dataStart;
  let labelled = 0;
  for (let c = 0; c < N_CLASS; c++) {
    const keyBase = c * N_TWIST;
    let n = 0;
    for (let u = 0; u < N_TWIST; u++) {
      if (kdGet(keyBase + u) == 15) { s32(unlabB, n, u); n++; }
    }
    if (n == 0) continue;
    const cb = c * 18;
    for (let m = 0; m < 18; m++) {
      if (n == 0) break;
      const tBase = g32(bCbBase, cb + m);
      const cj = g32(bCbSym, cb + m) * N_TWIST;
      const tb = m * N_TWIST;
      // Probe in ascending twist order (the transposed twist row
      // streams sequentially) and compact the survivors in place;
      // labelled keys drop out of the list.
      let j = 0;
      for (let i = 0; i < n; i++) {
        const u = g32(unlabB, i);
        const ntw = g32(bTwT, tb + u);
        bwProbesG++;
        if (kdGet(tBase + g32(bConjTwist, cj + ntw)) == want) {
          kdSet(keyBase + u, target);
          labelled++;
        } else {
          s32(unlabB, j, u);
          j++;
        }
      }
      n = j;
    }
  }
  layerCounts[target] = labelled;
  tabCount += labelled;
  return labelled;
}

// foldRemainder(v): safety net — set every still-unlabelled key to v.
// N_KEY is even, so the nibble array holds exactly N_KEY nibbles and
// no phantom entry is counted. Returns the number of keys folded.
export function foldRemainder(v: i32): i32 {
  let folded = 0;
  const nb = keyDist.length;
  const both = v | (v << 4);
  for (let i = 0; i < nb; i++) {
    const p = bKeyDist + usize(i);
    const b = load<u8>(p) as i32;
    if (b == 255) { store<u8>(p, u8(both)); folded += 2; }
    else if ((b & 15) == 15) { store<u8>(p, u8((b & 240) | v)); folded++; }
    else if ((b >> 4) == 15) { store<u8>(p, u8((b & 15) | (v << 4))); folded++; }
  }
  tabCount += folded;
  return folded;
}

// markFull: after the staged build, open the table to every togo.
export function markFull(): void { tabR = 99; }

// The same full build with the layer walk done by scanning the
// distance array (the v6 buildFullTable structure) but expanding via
// the successor tables: buildKeyBall first (list frontier, radii
// <= 8), then one scan per remaining radius. Kept as an alternative
// engine; the two builds must produce identical labels.
export function buildFullTableScan2(): i32 {
  buildClassMoves();
  buildKeyBall(8, 0);
  let r = 9;
  while (r <= 15) {
    let added = 0;
    for (let c = 0; c < N_CLASS; c++) {
      const base = c * N_TWIST;
      for (let u = 0; u < N_TWIST; u++) {
        if (kdGet(base + u) == r - 1) added += expandNodeScan(c, u, r);
      }
    }
    tabCount += added;
    layerCounts[r] = added;
    if (added == 0) break;
    r++;
  }
  tabR = 99;
  return tabCount;
}

// ---- expansion micro-benchmark (development only) ------------------
// benchExpand builds the ball to R=7 (frontier list = the 776,568
// layer-7 nodes) and re-expands that frontier `reps` times WITHOUT
// labelling, counting kdGet hits, under four successor variants:
//   0 = successor tables (cbBase/cbSym) + kdGet
//   1 = v6-style keyOf per edge + kdGet
//   2 = successor tables only (keys summed into a sink)
//   3 = kdGet only (successor keys replaced by cheap arithmetic)
// It isolates where the per-edge cost of the full build sits.
let edgeSink: i32 = 0;
export function edgeSinkVal(): i32 { return edgeSink; }
const keyScratch = new Int32Array(18);

function benchNode(c: i32, u: i32, varSel: i32): i32 {
  const tb = u * 18;
  let acc = 0;
  if (varSel == 0) {
    const cb = c * 18;
    for (let m = 0; m < 18; m++) {
      const ntw = g32(bMvTwist, tb + m);
      const nkey = g32(bCbBase, cb + m) + g32(bConjTwist, g32(bCbSym, cb + m) * N_TWIST + ntw);
      if (kdGet(nkey) == 15) acc++;
    }
  } else if (varSel == 1) {
    const rep = g32(bReps, c);
    const fb = (rep / N_SLICE) * 18;
    const sb = (rep % N_SLICE) * 18;
    for (let m = 0; m < 18; m++) {
      const ntw = g32(bMvTwist, tb + m);
      const nfs = g32(bMvFlip, fb + m) * N_SLICE + g32(bMvSlice, sb + m);
      if (kdGet(keyOf(ntw, nfs)) == 15) acc++;
    }
  } else if (varSel == 4) {
    // Batched: all 18 successor keys first (small-table work only),
    // then the 18 distance probes, so the probes' memory latency
    // overlaps instead of serializing behind each key computation.
    const cb = c * 18;
    const ks = keyScratch.dataStart;
    for (let m = 0; m < 18; m++) {
      const ntw = g32(bMvTwist, tb + m);
      s32(ks, m, g32(bCbBase, cb + m) + g32(bConjTwist, g32(bCbSym, cb + m) * N_TWIST + ntw));
    }
    for (let m = 0; m < 18; m++) {
      if (kdGet(g32(ks, m)) == 15) acc++;
    }
  } else if (varSel == 2) {
    const cb = c * 18;
    for (let m = 0; m < 18; m++) {
      const ntw = g32(bMvTwist, tb + m);
      acc += g32(bCbBase, cb + m) + g32(bConjTwist, g32(bCbSym, cb + m) * N_TWIST + ntw);
    }
  } else {
    const base = c * N_TWIST + u * 18;
    for (let m = 0; m < 18; m++) {
      if (kdGet((base + m) % N_KEY) == 15) acc++;
    }
  }
  return acc;
}

export function benchExpand(varSel: i32, reps: i32): i32 {
  buildClassMoves();
  buildKeyBall(7, 0);
  let sink = 0;
  for (let rep = 0; rep < reps; rep++) {
    for (let i = 0; i < bfsCurN; i++) {
      const node = i32(load<u32>(bfsCur.dataStart + (usize(i) << 2)));
      sink += benchNode(node / N_TWIST, node % N_TWIST, varSel);
    }
  }
  edgeSink = sink;
  return bfsCurN;
}

// Variant 5: chunked batching. The frontier is processed in chunks;
// for each chunk, ALL successor keys are computed into a scratch
// buffer first (streaming, small-table work), and only then are all
// distance probes issued — the probe stream runs against keys that
// sit in L2/L3 while the DRAM probes pipeline behind them.
const keyScratch2 = new Int32Array(36);
export function benchExpandDual(reps: i32): i32 {
  buildClassMoves();
  buildKeyBall(7, 0);
  const ks = keyScratch2.dataStart;
  let sink = 0;
  for (let rep = 0; rep < reps; rep++) {
    let i = 0;
    for (; i + 1 < bfsCurN; i += 2) {
      for (let half = 0; half < 2; half++) {
        const node = i32(load<u32>(bfsCur.dataStart + (usize(i + half) << 2)));
        const cb = (node / N_TWIST) * 18;
        const tb = (node % N_TWIST) * 18;
        const out = half * 18;
        for (let m = 0; m < 18; m++) {
          const ntw = g32(bMvTwist, tb + m);
          s32(ks, out + m, g32(bCbBase, cb + m) + g32(bConjTwist, g32(bCbSym, cb + m) * N_TWIST + ntw));
        }
      }
      for (let m = 0; m < 36; m++) {
        if (kdGet(g32(ks, m)) == 15) sink++;
      }
    }
    for (; i < bfsCurN; i++) {
      const node = i32(load<u32>(bfsCur.dataStart + (usize(i) << 2)));
      sink += benchNode(node / N_TWIST, node % N_TWIST, 4);
    }
  }
  edgeSink = sink;
  return bfsCurN;
}

const chunkKeys = new Int32Array(2048 * 18);
export function benchExpandChunked(reps: i32): i32 {
  buildClassMoves();
  buildKeyBall(7, 0);
  const ck = chunkKeys.dataStart;
  let sink = 0;
  const CH: i32 = 2048;
  for (let rep = 0; rep < reps; rep++) {
    for (let s0 = 0; s0 < bfsCurN; s0 += CH) {
      const n = min(CH, bfsCurN - s0);
      for (let i = 0; i < n; i++) {
        const node = i32(load<u32>(bfsCur.dataStart + (usize(s0 + i) << 2)));
        const c = node / N_TWIST;
        const tb = (node % N_TWIST) * 18;
        const cb = c * 18;
        const out = i * 18;
        for (let m = 0; m < 18; m++) {
          const ntw = g32(bMvTwist, tb + m);
          s32(ck, out + m, g32(bCbBase, cb + m) + g32(bConjTwist, g32(bCbSym, cb + m) * N_TWIST + ntw));
        }
      }
      for (let i = 0; i < n * 18; i++) {
        if (kdGet(g32(ck, i)) == 15) sink++;
      }
    }
  }
  edgeSink = sink;
  return bfsCurN;
}

// expandFast's sibling for the scan build: same successor tables,
// labels written directly (no frontier bitset). Batched like
// expandFast: all 18 keys first, then probes and labels.
function expandNodeScan(c: i32, u: i32, r: i32): i32 {
  const cb = c * 18;
  const tb = u * 18;
  const ks = keyScratch.dataStart;
  for (let m = 0; m < 18; m++) {
    const ntw = g32(bMvTwist, tb + m);
    s32(ks, m, g32(bCbBase, cb + m) + g32(bConjTwist, g32(bCbSym, cb + m) * N_TWIST + ntw));
  }
  let added = 0;
  for (let m = 0; m < 18; m++) {
    const nkey = g32(ks, m);
    if (kdGet(nkey) == 15) added += labelNode(nkey, r, false);
  }
  return added;
}

// Phase-1 bound discipline:
//   0 = pairwise tables first; the exact table is consulted only for
//       nodes that pass them at togo <= tabR (the v5 discipline).
//   1 = exact table first at every node (needs the full table; falls
//       back to the pairwise test where the table has no label).
//   2 = pairwise tables first; the exact table is consulted for every
//       node that passes them, at any togo.
//   3 = hybrid: table first at togo <= 8, mode 2 beyond it.
export function setBoundMode(m: i32): void { boundMode = m; }

// ------------------------------------------------------------ move filters
// Moves allowed after a move of face `last` (6 = start): never the same
// face twice, and opposite faces only in the order U D, R L, F B — the
// same rule the JS solver encodes in its NEXT1 / NEXT2 lists.
const next1 = new Int32Array(7 * 18);
const next1Len = new Int32Array(7);
const next2 = new Int32Array(7 * 10);
const next2Len = new Int32Array(7);
const inMoves2 = new Int32Array(18);
const parityFlip = new Int32Array(18);
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
let bNext1: usize = 0;
let bNext1Len: usize = 0;
let bNext2: usize = 0;
let bNext2Len: usize = 0;
let bInMoves2: usize = 0;
let bParityFlip: usize = 0;

const path = new Int32Array(64);
const bestPath = new Int32Array(64);
let bPath: usize = 0;
let bBestPath: usize = 0;

function captureBases(): void {
  bMvTwist = mvTwist.dataStart;
  bMvFlip = mvFlip.dataStart;
  bMvFrToBr = mvFrToBr.dataStart;
  bMvUrf = mvUrf.dataStart;
  bMvUrToUl = mvUrToUl.dataStart;
  bMvUbToDf = mvUbToDf.dataStart;
  bMvUrToDf = mvUrToDf.dataStart;
  bMerge = mergeT.dataStart;
  bMvSlicePerm = mvSlicePerm.dataStart;
  bMvSlice = mvSlice.dataStart;
  bPrTwistFlip = prTwistFlip.dataStart;
  bPrSliceTwist = prSliceTwist.dataStart;
  bPrSliceFlip = prSliceFlip.dataStart;
  bPrSliceUrf = prSliceUrf.dataStart;
  bPrSliceUr = prSliceUr.dataStart;
  bClassidx = classidxA.dataStart;
  bSym = symA.dataStart;
  bConjTwist = conjTwistA.dataStart;
  bReps = repsA.dataStart;
  bStabFlat = stabFlat.dataStart;
  bStabOff = stabOff.dataStart;
  bKeyDist = keyDist.dataStart;
  bNext1 = next1.dataStart;
  bNext1Len = next1Len.dataStart;
  bNext2 = next2.dataStart;
  bNext2Len = next2Len.dataStart;
  bInMoves2 = inMoves2.dataStart;
  bParityFlip = parityFlip.dataStart;
  bPath = path.dataStart;
  bBestPath = bestPath.dataStart;
}

export function initCore(): void {
  captureBases();
  for (let m = 0; m < 18; m++) {
    s32(bParityFlip, m, m % 3 == 1 ? 0 : 1);
    s32(bInMoves2, m, 0);
  }
  for (let i = 0; i < 10; i++) s32(bInMoves2, MOVES2[i], 1);
  for (let last = 0; last <= 6; last++) {
    let c1 = 0;
    for (let f = 0; f < 6; f++) {
      if (last != 6 && (f == last || f == last - 3)) continue;
      for (let p = 0; p < 3; p++) s32(bNext1, last * 18 + c1++, f * 3 + p);
    }
    s32(bNext1Len, last, c1);
    let c2 = 0;
    for (let i = 0; i < 10; i++) {
      const m = MOVES2[i];
      const f = m / 3;
      if (last != 6 && (f == last || f == last - 3)) continue;
      s32(bNext2, last * 10 + c2++, m);
    }
    s32(bNext2Len, last, c2);
  }
}

// ------------------------------------------------------------------ search
let bestLen: i32 = 0;
let hasBest: bool = false;
let spent: i32 = 0;
let stopFlag: bool = false;
let firstFlag: bool = false;
let budgetG: i32 = 0;
// The smallest phase-1 depth the running search will try (searchImpl
// sets it from d1Min). The togo == 0 handoff in phase1 skips
// startPhase2 when phase 1's last move is itself a phase-2 move,
// because the same decomposition is then enumerated one depth lower
// (the prefix state is still in the subgroup) — sound only when that
// lower depth is inside the search's range, i.e. depth > d1FloorG.
let d1FloorG: i32 = 0;
// Whether phase 2 may open with any move at the phase boundary
// (see startPhase2). The host enables this only for the deep tier:
// the unrestricted opening makes every phase-2 attempt in the
// ordinary searches measurably more expensive (it removes a real
// duplicate-elimination rule from inside phase 2's first level),
// while the deep tier is exactly where the blocked decompositions
// live. Default on (the complete behaviour).
let p2OpenG: i32 = 1;
export function setP2Open(v: i32): void { p2OpenG = v; }

// The view's starting coordinates, set by search().
let gFlip0: i32 = 0;
let gTwist0: i32 = 0;
let gFr0: i32 = 0;
let gUrf0: i32 = 0;
let gUl0: i32 = 0;
let gUb0: i32 = 0;
let gParity0: i32 = 0;

// The phase-1 bound: the max of the slice-twist, slice-flip and
// twist x flip distances, with the twist x flip lookup (the most
// cache-hostile of the three) skipped when the slice tables have
// already pushed the bound past `lim` — callers only compare against
// lim, so the skip changes no decision.
@inline
function dist1(flip: i32, twist: i32, slice: i32, lim: i32): i32 {
  const a = g8(bPrSliceTwist, twist * N_SLICE + slice);
  if (a > lim) return a;
  const b = g8(bPrSliceFlip, flip * N_SLICE + slice);
  if (b > lim) return b;
  const c = g8(bPrTwistFlip, twist * N_FLIP + flip);
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

@inline
function dist2(urToDf: i32, urf: i32, sliceP: i32, parity: i32): i32 {
  const a = g8(bPrSliceUr, (urToDf * N_SLICE_PERM + sliceP) * 2 + parity);
  const b = g8(bPrSliceUrf, (urf * N_SLICE_PERM + sliceP) * 2 + parity);
  return a > b ? a : b;
}

function phase2(depth: i32, togo: i32, urToDf: i32, urf: i32, sliceP: i32, parity: i32, last: i32): bool {
  spent++;
  p2Spent++;
  if (spent > budgetG) {
    stopFlag = true;
    return false;
  }
  if (togo == 0) return dist2(urToDf, urf, sliceP, parity) == 0;
  if (dist2(urToDf, urf, sliceP, parity) > togo) return false;
  const base = last * 10;
  const n = g32(bNext2Len, last);
  for (let k = 0; k < n; k++) {
    const m = g32(bNext2, base + k);
    s32(bPath, depth, m);
    if (phase2(
      depth + 1, togo - 1,
      g32(bMvUrToDf, urToDf * 18 + m), g32(bMvUrf, urf * 18 + m),
      g32(bMvSlicePerm, sliceP * 18 + m), parity ^ g32(bParityFlip, m), m / 3,
    )) return true;
    if (stopFlag) return false;
  }
  return false;
}

function startPhase2(d1: i32): void {
  s2Calls++;
  let urf = gUrf0;
  let fr = gFr0;
  let parity = gParity0;
  let ul = gUl0;
  let ub = gUb0;
  for (let i = 0; i < d1; i++) {
    const m = g32(bPath, i);
    urf = g32(bMvUrf, urf * 18 + m);
    fr = g32(bMvFrToBr, fr * 18 + m);
    parity ^= g32(bParityFlip, m);
    ul = g32(bMvUrToUl, ul * 18 + m);
    ub = g32(bMvUbToDf, ub * 18 + m);
  }
  const urToDf = g32(bMerge, ul * 336 + ub);
  if (urToDf < 0) return;
  const sliceP = fr % N_SLICE_PERM;
  // Phase 2 starts with NO move restriction from phase 1's last move
  // (last = 6, the start row). The opposite-face ordering rule used
  // inside each phase is a duplicate-elimination device whose
  // justification — commuting the two moves past each other — fails
  // at the phase boundary: moving phase 2's first move into phase 1
  // would leave the subgroup, so a decomposition whose phase 2 must
  // open with the opposite face of phase 1's last move (in the
  // "wrong" order) has no equivalent decomposition the restricted
  // search could find instead. (Measured: practice i008's only
  // 17-move split ends phase 1 with L and opens phase 2 with R'; the
  // restricted handoff enumerated 146M nodes without finding it,
  // while the endpoint's phase 2 solves in 12 nodes unrestricted.)
  // A same-face opening merely duplicates the merged decomposition,
  // which costs a few nodes and nothing else. With p2OpenG off the
  // historical restricted handoff is used (last = phase 1's last
  // face), which the host selects for the ordinary searches.
  const last = p2OpenG != 0 ? 6 : (d1 == 0 ? 6 : g32(bPath, d1 - 1) / 3);
  const d2min = dist2(urToDf, urf, sliceP, parity);
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    if (phase2(d1, d2, urToDf, urf, sliceP, parity, last)) {
      for (let i = 0; i < d1 + d2; i++) s32(bBestPath, i, g32(bPath, i));
      bestLen = d1 + d2;
      hasBest = true;
      if (firstFlag) stopFlag = true;
      return;
    }
    if (stopFlag) return;
  }
}

// `bSlack` is a lower bound on (togo - exact distance) inherited from
// the parent, or -1 when unknown. Exact distance is a metric, so a
// child's exact distance is at most the parent's + 1 while its togo is
// the parent's - 1: the child's slack is at least the parent's - 2.
// When the inherited bound is >= 0 the child provably passes the exact
// test, so the lookup is skipped and the bound (minus 2) is passed on.
// A skipped lookup is therefore not an approximation: the set of
// explored nodes is identical to looking up every node.
function phase1(depth: i32, togo: i32, flip: i32, twist: i32, slice: i32, last: i32, bSlack: i32): void {
  spent++;
  p1Spent++;
  if (spent > budgetG) {
    stopFlag = true;
    return;
  }
  let slack = bSlack;
  if (boundMode == 1 || (boundMode == 3 && togo <= 8)) {
    // Exact table first. The table's distance is the true joint
    // distance, so a node it rejects has no phase-1 completion within
    // `togo` moves and its subtree is provably dead.
    if (togo == 0) {
      let ok: bool;
      if (slack >= 0) {
        ok = true;
      } else {
        const d = tabLookup(flip, twist, slice);
        ok = d == 0 || (d < 0 && dist1(flip, twist, slice, 0) == 0);
      }
      if (ok && (depth == 0 || depth <= d1FloorG || g32(bInMoves2, g32(bPath, depth - 1)) == 0)) {
        startPhase2(depth);
      }
      return;
    }
    if (slack < 0) {
      const d = tabLookup(flip, twist, slice);
      if (d < 0) {
        if (dist1(flip, twist, slice, togo) > togo) return;
      } else {
        if (d > togo) return;
        slack = togo - d;
      }
    }
  } else if (boundMode == 2 || boundMode == 3) {
    // Pairwise tables first; the exact table is consulted for every
    // node that passes them, at any togo.
    if (togo == 0) {
      if (dist1(flip, twist, slice, 0) == 0 && (depth == 0 || depth <= d1FloorG || g32(bInMoves2, g32(bPath, depth - 1)) == 0)) {
        startPhase2(depth);
      }
      return;
    }
    if (dist1(flip, twist, slice, togo) > togo) return;
    if (slack < 0) {
      const d = tabLookup(flip, twist, slice);
      if (d >= 0) {
        if (d > togo) return;
        slack = togo - d;
      }
    }
  } else {
    // Mode 0: the pairwise bound stays the first test (its
    // short-circuit makes it the cheap one, and it rejects the
    // overwhelming majority of nodes). The exact table is consulted
    // only for the nodes that pass it at togo <= tabR: the table's
    // distance is never smaller than the bound, so a node it rejects
    // (absent = exact distance > tabR >= togo, or exact > togo) has no
    // phase-1 completion within `togo` moves and its subtree is
    // provably dead. Decisions therefore only ever get cheaper, never
    // different in kind: at an equal node budget the search returns
    // the same solutions, or shorter ones found with the nodes the
    // table saved.
    if (togo == 0) {
      if (dist1(flip, twist, slice, 0) == 0 && (depth == 0 || depth <= d1FloorG || g32(bInMoves2, g32(bPath, depth - 1)) == 0)) {
        startPhase2(depth);
      }
      return;
    }
    if (dist1(flip, twist, slice, togo) > togo) return;
    if (togo <= tabR && togo >= tabMinTogo) {
      if (slack < 0) {
        const d = tabLookup(flip, twist, slice);
        if (d < 0 || d > togo) return;
        slack = togo - d;
      }
    } else {
      slack = -1;
    }
  }
  const childSlack = slack >= 2 ? slack - 2 : -1;
  const base = last * 18;
  const n = g32(bNext1Len, last);
  for (let k = 0; k < n; k++) {
    const m = g32(bNext1, base + k);
    s32(bPath, depth, m);
    phase1(depth + 1, togo - 1, g32(bMvFlip, flip * 18 + m), g32(bMvTwist, twist * 18 + m), g32(bMvSlice, slice * 18 + m), m / 3, childSlack);
    if (stopFlag) return;
  }
}

// One two-phase search over one view of a cube. The starting
// coordinates are the host-computed flip / twist / frToBr / urfToDlf /
// urToUl / ubToDf coordinates and the corner parity of the view state.
// Returns the best solution length found, or -1; the moves themselves
// are read back with bestAt(). Nodes used are in nodesUsed().
function searchImpl(
  flip0: i32, twist0: i32, fr0: i32, urf0: i32, ul0: i32, ub0: i32, parity0: i32,
  budget: i32, maxLen: i32, d1Min: i32, d1Cap: i32, first: i32,
): i32 {
  gFlip0 = flip0;
  gTwist0 = twist0;
  gFr0 = fr0;
  gUrf0 = urf0;
  gUl0 = ul0;
  gUb0 = ub0;
  gParity0 = parity0;
  budgetG = budget;
  d1FloorG = d1Min;
  firstFlag = first != 0;
  bestLen = maxLen + 1;
  hasBest = false;
  spent = 0;
  p1Spent = 0;
  p2Spent = 0;
  s2Calls = 0;
  stopFlag = false;
  const slice0 = fr0 / N_SLICE_PERM;
  let cap = d1Cap < maxLen ? d1Cap : maxLen;
  for (let d1 = d1Min; d1 <= cap && d1 < bestLen && !stopFlag; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6, -1);
  }
  return hasBest ? bestLen : -1;
}

export function search(
  flip0: i32, twist0: i32, fr0: i32, urf0: i32, ul0: i32, ub0: i32, parity0: i32,
  budget: i32, maxLen: i32, d1Cap: i32, first: i32,
): i32 {
  return searchImpl(flip0, twist0, fr0, urf0, ul0, ub0, parity0, budget, maxLen, 0, d1Cap, first);
}

// The same search restricted to phase-1 depths in [d1Min, d1Cap]:
// the deep tier uses it to hunt splits at exactly d1 = 14 without
// re-walking the shallower cones the d1 <= 13 pass already covered.
export function searchD1(
  flip0: i32, twist0: i32, fr0: i32, urf0: i32, ul0: i32, ub0: i32, parity0: i32,
  budget: i32, maxLen: i32, d1Min: i32, d1Cap: i32, first: i32,
): i32 {
  return searchImpl(flip0, twist0, fr0, urf0, ul0, ub0, parity0, budget, maxLen, d1Min, d1Cap, first);
}

// ---- deep-tier phase 1: bound checked on the child ------------------
// phase1 above tests the bound when a node is ENTERED, so every
// generated child costs a recursive call even when the bound kills it
// at once — at the fringe of a depth-14 cone, where most children
// die, that is ~8x the calls of the enumeration itself (measured:
// 146.6M calls against 17.7M bound-passing nodes for the same tree).
// phase1D tests the bound on the child inside the parent's move loop
// and recurses only into children that pass. The semantics are
// phase1's mode 1 exactly (the deep tier's mode): same bound, same
// slack inheritance (the child's slack is computed by the parent's
// test), same handoff at togo == 0 — a node is only ever entered
// once its bound pass is established, so at togo == 0 its distance
// is known to be 0. Node budgets here count bound-passing nodes.
// Used only by searchDeep (the deep tier); the ordinary searches
// keep phase1 and its calibrated budgets untouched.
function phase1D(depth: i32, togo: i32, flip: i32, twist: i32, slice: i32, last: i32, slack: i32): void {
  spent++;
  p1Spent++;
  if (spent > budgetG) {
    stopFlag = true;
    return;
  }
  if (togo == 0) {
    if (depth == 0 || depth <= d1FloorG || g32(bInMoves2, g32(bPath, depth - 1)) == 0) {
      startPhase2(depth);
    }
    return;
  }
  const childSlackBase = slack >= 2 ? slack - 2 : -1;
  const base = last * 18;
  const n = g32(bNext1Len, last);
  for (let k = 0; k < n; k++) {
    const m = g32(bNext1, base + k);
    const nflip = g32(bMvFlip, flip * 18 + m);
    const ntwist = g32(bMvTwist, twist * 18 + m);
    const nslice = g32(bMvSlice, slice * 18 + m);
    let cs = childSlackBase;
    if (cs < 0) {
      const d = tabLookup(nflip, ntwist, nslice);
      if (d < 0) {
        if (dist1(nflip, ntwist, nslice, togo - 1) > togo - 1) continue;
      } else {
        if (d > togo - 1) continue;
        cs = togo - 1 - d;
      }
    }
    s32(bPath, depth, m);
    phase1D(depth + 1, togo - 1, nflip, ntwist, nslice, m / 3, cs);
    if (stopFlag) return;
  }
}

// The deep tier's search entry: phase1D over phase-1 depths in
// [d1Min, d1Cap], with the root's own bound test per depth (a depth
// below the root's exact distance is skipped without a call).
export function searchDeep(
  flip0: i32, twist0: i32, fr0: i32, urf0: i32, ul0: i32, ub0: i32, parity0: i32,
  budget: i32, maxLen: i32, d1Min: i32, d1Cap: i32, first: i32,
): i32 {
  gFlip0 = flip0;
  gTwist0 = twist0;
  gFr0 = fr0;
  gUrf0 = urf0;
  gUl0 = ul0;
  gUb0 = ub0;
  gParity0 = parity0;
  budgetG = budget;
  d1FloorG = d1Min;
  firstFlag = first != 0;
  bestLen = maxLen + 1;
  hasBest = false;
  spent = 0;
  p1Spent = 0;
  p2Spent = 0;
  s2Calls = 0;
  stopFlag = false;
  const slice0 = fr0 / N_SLICE_PERM;
  let cap = d1Cap < maxLen ? d1Cap : maxLen;
  for (let d1 = d1Min; d1 <= cap && d1 < bestLen && !stopFlag; d1++) {
    const d = tabLookup(flip0, twist0, slice0);
    if (d < 0) {
      if (dist1(flip0, twist0, slice0, d1) > d1) continue;
      phase1D(0, d1, flip0, twist0, slice0, 6, -1);
    } else {
      if (d > d1) continue;
      phase1D(0, d1, flip0, twist0, slice0, 6, d1 - d);
    }
  }
  return hasBest ? bestLen : -1;
}

export function bestAt(i: i32): i32 { return g32(bBestPath, i); }
export function nodesUsed(): i32 { return spent; }
let p1Spent: i32 = 0;
let p2Spent: i32 = 0;
let s2Calls: i32 = 0;
export function p1Used(): i32 { return p1Spent; }
export function p2Used(): i32 { return p2Spent; }
export function s2Used(): i32 { return s2Calls; }
