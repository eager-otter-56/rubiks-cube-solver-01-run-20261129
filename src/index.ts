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
  for (let k = off; k < end; k++) {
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
  const last = d1 == 0 ? 6 : g32(bPath, d1 - 1) / 3;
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
      if (ok && (depth == 0 || g32(bInMoves2, g32(bPath, depth - 1)) == 0)) {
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
      if (dist1(flip, twist, slice, 0) == 0 && (depth == 0 || g32(bInMoves2, g32(bPath, depth - 1)) == 0)) {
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
      if (dist1(flip, twist, slice, 0) == 0 && (depth == 0 || g32(bInMoves2, g32(bPath, depth - 1)) == 0)) {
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
export function search(
  flip0: i32, twist0: i32, fr0: i32, urf0: i32, ul0: i32, ub0: i32, parity0: i32,
  budget: i32, maxLen: i32, d1Cap: i32, first: i32,
): i32 {
  gFlip0 = flip0;
  gTwist0 = twist0;
  gFr0 = fr0;
  gUrf0 = urf0;
  gUl0 = ul0;
  gUb0 = ub0;
  gParity0 = parity0;
  budgetG = budget;
  firstFlag = first != 0;
  bestLen = maxLen + 1;
  hasBest = false;
  spent = 0;
  stopFlag = false;
  const slice0 = fr0 / N_SLICE_PERM;
  let cap = d1Cap < maxLen ? d1Cap : maxLen;
  for (let d1 = 0; d1 <= cap && d1 < bestLen && !stopFlag; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6, -1);
  }
  return hasBest ? bestLen : -1;
}

export function bestAt(i: i32): i32 { return g32(bBestPath, i); }
export function nodesUsed(): i32 { return spent; }
