import { describe, expect, test } from 'vitest'
import {
  anchorAt,
  applyBatchToPieceTable,
  createPieceTableSnapshot,
  deleteFromPieceTable,
  insertIntoPieceTable,
  materializePieceTableFullText,
  resolveAnchor,
  resolveAnchorLinear,
} from './index'
import { compactPieceTableTombstones, compactTombstones } from './compaction'
import { BUFFER_CHUNK_SIZE } from './buffers'
import { validatePieceTreeInvariants } from './inspection'
import type {
  Piece,
  PieceTableEdit,
  PieceTableReverseIndex,
  PieceTableReverseSlot,
  PieceTableSnapshot,
  PieceTreeNode,
  RealAnchor,
} from './pieceTableTypes'
import { createNode, firstOrder, isStandIn } from './node'
import { buildReverseIndex, reverseIndexSlot } from './reverseIndex'
import { createSnapshot } from './snapshot'
import { flattenNodes, flattenPieces } from './tree'

const randomSource = (seed: number) => {
  let state = seed >>> 0
  return (limit: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % limit
  }
}

const tokens = ['x', 'hello ', '\n', '😀', 'paste me in here ', 'ab\ncd', '\ud83d']

const expectValid = (snapshot: PieceTableSnapshot): void => {
  expect(validatePieceTreeInvariants(snapshot).issues).toEqual([])
}

type Job = ReturnType<typeof compactTombstones>

// Steps a pass partway, as maintenance does between slices.
const startCompaction = (snapshot: PieceTableSnapshot, steps: number): Job | null => {
  const job = compactTombstones(snapshot)
  for (let step = 0; step < steps; step++) {
    const next = job.next()
    if (!next.done) continue
    expect(next.value.unverified).toBe(0)
    return null
  }
  return job
}

const finishCompaction = (job: Job | null): void => {
  if (!job) return
  for (let next = job.next(); ; next = job.next()) {
    if (!next.done) continue
    expect(next.value.unverified).toBe(0)
    return
  }
}

const compact = (snapshot: PieceTableSnapshot) => {
  const result = compactPieceTableTombstones(snapshot)
  expect(result.unverified).toBe(0)
  return result
}

const churn = (snapshot: PieceTableSnapshot, at: number, text: string): PieceTableSnapshot =>
  deleteFromPieceTable(insertIntoPieceTable(snapshot, at, text), at, text.length)

describe('compacting a run of tombstones', () => {
  test('one paragraph replaced over and over leaves a bounded run', () => {
    let snapshot = createPieceTableSnapshot('prefix suffix')
    const anchors: RealAnchor[] = []
    for (let cycle = 0; cycle < 400; cycle++) {
      snapshot = insertIntoPieceTable(snapshot, 7, `paragraph ${cycle}\n`)
      anchors.push(anchorAt(snapshot, 9, 'left'), anchorAt(snapshot, 9, 'right'))
      snapshot = deleteFromPieceTable(snapshot, 7, `paragraph ${cycle}\n`.length)
    }
    const before = anchors.map((anchor) => resolveAnchor(snapshot, anchor))
    expect(snapshot.pieceCount).toBe(402)

    const result = compact(snapshot)
    expect(result.runs).toBe(1)
    expect(snapshot.pieceCount).toBeLessThanOrEqual(4)
    expect(anchors.map((anchor) => resolveAnchor(snapshot, anchor))).toEqual(before)
    expect(materializePieceTableFullText(snapshot)).toBe('prefix suffix')
    expectValid(snapshot)

    // New text in the gap still lands where bias says, for anchors of every age.
    const typed = insertIntoPieceTable(snapshot, 7, 'NEW')
    for (const [at, anchor] of anchors.entries()) {
      expect(resolveAnchor(typed, anchor)).toEqual({
        offset: at % 2 === 0 ? 7 : 10,
        liveness: 'deleted',
      })
    }
  })

  test('keeps the snapshot object, its text and every visible piece', () => {
    let snapshot = createPieceTableSnapshot('one two three four')
    for (let cycle = 0; cycle < 20; cycle++) snapshot = churn(snapshot, 4, 'abc')
    const identity = snapshot
    const length = snapshot.length
    compact(snapshot)
    expect(snapshot).toBe(identity)
    expect(snapshot.length).toBe(length)
    expect(materializePieceTableFullText(snapshot)).toBe('one two three four')
    expectValid(snapshot)
  })

  test('deleted original text keeps original offsets resolving', () => {
    let snapshot = createPieceTableSnapshot('0123456789abcdefghij')
    const anchors = [3, 4, 5, 6, 7, 8, 12].flatMap((at) => [
      anchorAt(snapshot, at, 'left'),
      anchorAt(snapshot, at, 'right'),
    ])
    snapshot = deleteFromPieceTable(snapshot, 3, 2)
    snapshot = insertIntoPieceTable(snapshot, 3, 'X')
    snapshot = deleteFromPieceTable(snapshot, 3, 1)
    snapshot = deleteFromPieceTable(snapshot, 3, 3)
    snapshot = insertIntoPieceTable(snapshot, 3, 'YY')
    snapshot = deleteFromPieceTable(snapshot, 3, 2)
    const before = anchors.map((anchor) => resolveAnchor(snapshot, anchor))
    compact(snapshot)
    expect(anchors.map((anchor) => resolveAnchor(snapshot, anchor))).toEqual(before)
    expectValid(snapshot)
  })
})

describe('where text lands', () => {
  // The same pieces under every root: an insert must land in one place and
  // every deleted anchor must resolve alike, whatever the tree's shape.
  test('an insert beside two tombstones does not depend on the tree shape', () => {
    let snapshot = createPieceTableSnapshot('prefix suffix')
    snapshot = insertIntoPieceTable(snapshot, 7, 'AAA')
    const anchors = [anchorAt(snapshot, 8, 'left'), anchorAt(snapshot, 8, 'right')]
    snapshot = deleteFromPieceTable(snapshot, 7, 3)
    snapshot = insertIntoPieceTable(snapshot, 7, 'BBB')
    anchors.push(anchorAt(snapshot, 8, 'left'), anchorAt(snapshot, 8, 'right'))
    snapshot = deleteFromPieceTable(snapshot, 7, 3)
    const pieces = flattenPieces(snapshot.root, [])
    const results = new Set<string>()
    for (let rootAt = 0; rootAt < pieces.length; rootAt++) {
      const chain = (from: number, to: number): PieceTreeNode | null => {
        if (from >= to) return null
        const at = from === 0 && to === pieces.length ? rootAt : (from + to) >>> 1
        return createNode(pieces[at]!, chain(from, at), chain(at + 1, to))
      }
      const root = chain(0, pieces.length)
      const shaped = createSnapshot(snapshot.buffers, root, buildReverseIndex(root))
      const typed = insertIntoPieceTable(shaped, 7, 'N')
      const sequence = flattenPieces(typed.root, []).map((piece) => piece.buffer)
      results.add(JSON.stringify([sequence, anchors.map((anchor) => resolveAnchor(typed, anchor))]))
    }
    expect(results.size).toBe(1)
    expect([...results][0]).toContain('"offset":7')
  })
})

describe('compaction between edits', () => {
  test('order normalization next to stand-ins keeps their entries', () => {
    // Anchors inside each churned insert, taken before it is deleted, can only
    // resolve through the entries that lead to stand-ins.
    const anchors: RealAnchor[] = []
    const build = (hold: boolean) => {
      let snapshot = createPieceTableSnapshot('ab')
      for (let cycle = 0; cycle < 36; cycle++) {
        const text = `deleted ${cycle}`
        snapshot = insertIntoPieceTable(snapshot, 1, text)
        if (hold) anchors.push(anchorAt(snapshot, 4, 'left'), anchorAt(snapshot, 4, 'right'))
        snapshot = deleteFromPieceTable(snapshot, 1, text.length)
      }
      // Leave a suffix outside the repair window.
      for (let i = 0; i < 20; i++) snapshot = insertIntoPieceTable(snapshot, 2, 'z')
      return snapshot
    }
    let control = build(true)
    let candidate = build(false)
    compact(candidate)
    const standIn = flattenPieces(candidate.root, []).find(isStandIn)!
    for (let edit = 0; edit < 200; edit++) {
      control = insertIntoPieceTable(control, 1, `${edit % 10}`)
      candidate = insertIntoPieceTable(candidate, 1, `${edit % 10}`)
      if (edit % 50 === 49) compact(candidate)
    }
    const moved = flattenPieces(candidate.root, []).find(isStandIn)!
    expect(moved.start).toBe(standIn.start)
    expect(moved.order).not.toBe(standIn.order)
    for (const anchor of anchors) {
      const resolved = resolveAnchor(candidate, anchor)
      expect(resolved.liveness).toBe('deleted')
      expect(resolved).toEqual(resolveAnchor(control, anchor))
    }
    expectValid(candidate)
  })

  test('a transient lineage edits a compacted snapshot by copying its nodes', () => {
    const options = { transient: true }
    let control = createPieceTableSnapshot('transient text here', options)
    let candidate = createPieceTableSnapshot('transient text here', options)
    const anchors: RealAnchor[] = []
    for (let cycle = 0; cycle < 60; cycle++) {
      control = insertIntoPieceTable(control, 10, `t${cycle}`)
      candidate = insertIntoPieceTable(candidate, 10, `t${cycle}`)
      anchors.push(anchorAt(control, 11, 'left'), anchorAt(control, 11, 'right'))
      control = deleteFromPieceTable(control, 10, `t${cycle}`.length)
      candidate = deleteFromPieceTable(candidate, 10, `t${cycle}`.length)
      if (cycle % 7 === 6) compact(candidate)
    }
    for (const anchor of anchors) {
      expect(resolveAnchor(candidate, anchor)).toEqual(resolveAnchor(control, anchor))
    }
    expectValid(candidate)
  })

  test('churn at several spots stays bounded by the spots, not the cycles', () => {
    let snapshot = createPieceTableSnapshot('alpha beta gamma delta epsilon\n'.repeat(8))
    const counts: number[] = []
    for (let cycle = 0; cycle < 2000; cycle++) {
      const at = [3, 40, 90, 150, 200][cycle % 5]!
      snapshot = churn(snapshot, at, cycle % 3 ? 'word ' : 'a whole line\n')
      if (cycle % 100 === 99) {
        compact(snapshot)
        counts.push(snapshot.pieceCount)
      }
    }
    expect(Math.max(...counts)).toBeLessThanOrEqual(counts[0]!)
    expect(Math.max(...counts)).toBeLessThan(40)
  })
})

// Work is counted as reads through proxies, the way diff.test.ts counts node
// visits: no clock, so a busy machine cannot fail a test and a slow regression
// cannot pass one. Each wrapper is made once per object, so identity holds.
const memoized = <Target extends object>(wrap: (target: Target) => Target) => {
  const made = new WeakMap<Target, Target>()
  return (target: Target): Target => {
    const found = made.get(target)
    if (found) return found
    const wrapper = wrap(target)
    made.set(target, wrapper)
    return wrapper
  }
}

// Every field a pass reads off a node or a piece of the tree it is handed.
const observedTree = (root: PieceTreeNode | null, counter: { reads: number }) => {
  const piece = memoized<Piece>(
    (target) =>
      new Proxy(target, {
        get(target, key) {
          counter.reads++
          return Reflect.get(target, key)
        },
      }),
  )
  const node = memoized<PieceTreeNode>(
    (target) =>
      new Proxy(target, {
        get(target, key) {
          const value = Reflect.get(target, key)
          if (key === 'piece') return piece(value)
          if (key !== 'left' && key !== 'right') return value
          counter.reads++
          return value && node(value)
        },
      }),
  )
  return root && node(root)
}

// An entry is a field of a buffer's split node, or a slot taken from a leaf
// of the index's vector: not a child vector node, a length or a method.
const readsEntry = (target: object, key: string | symbol, value: unknown): boolean => {
  if (!Array.isArray(target)) return true
  if (typeof key !== 'string' || key === 'length') return false
  return typeof value !== 'function' && !Array.isArray(value)
}

// `onEntry` sees each entry read off the index or anything copied from it.
const observedIndex = (
  index: PieceTableReverseIndex,
  onEntry: (holder: object) => void,
): PieceTableReverseIndex => {
  const wrap = memoized<object>(
    (target) =>
      new Proxy(target, {
        get(target, key) {
          const value = Reflect.get(target, key)
          if (readsEntry(target, key, value)) onEntry(target)
          return typeof value === 'object' && value !== null ? wrap(value) : value
        },
      }),
  )
  const root = index.root && (wrap(index.root) as PieceTableReverseIndex['root'])
  const slots = wrap(index.tail.slots) as PieceTableReverseSlot[]
  return {
    ...index,
    root,
    tail: { slots, used: index.tail.used },
  }
}

const splitNodesOf = (node: PieceTableReverseSlot | null, into: Set<object>): Set<object> => {
  if (typeof node !== 'object' || node === null) return into
  into.add(node)
  splitNodesOf(node.left, into)
  return splitNodesOf(node.right, into)
}

const insert = (from: number, text = 'x'): PieceTableEdit => ({ from, to: from, text })

test('two exhausted gaps copy and read only a neighbourhood of a fragmented tree', () => {
  let snapshot = applyBatchToPieceTable(
    createPieceTableSnapshot('a\n'.repeat(1000)),
    Array.from({ length: 1000 }, (_, line) => insert(2 * line + 1, '+')),
  )
  const edits = (step: number) => [insert(2995 + step), insert(2998 + 2 * step)]
  for (let step = 0; step < 39; step++) snapshot = applyBatchToPieceTable(snapshot, edits(step))

  const tree = { reads: 0 }
  let entries = 0
  const root = observedTree(snapshot.root, tree)
  const index = observedIndex(snapshot.reverseIndex, () => entries++)
  const before = createSnapshot(snapshot.buffers, root, index)
  const nodes = new Set(flattenNodes(root, []))
  const left = anchorAt(before, 3034, 'left')
  const right = anchorAt(before, 3034, 'right')
  tree.reads = 0
  entries = 0
  const after = applyBatchToPieceTable(before, edits(39))
  expect(tree.reads).toBeLessThan(1000)
  expect(entries).toBeLessThan(160)
  expect(after.pieceCount).toBe(2081)
  expect(flattenNodes(after.root, []).filter((node) => !nodes.has(node)).length).toBeLessThan(64)
  expect(resolveAnchor(after, left)).toEqual({ offset: 3034, liveness: 'live' })
  expect(resolveAnchor(after, right)).toEqual({ offset: 3035, liveness: 'live' })
  expect(resolveAnchor(before, right)).toEqual({ offset: 3034, liveness: 'live' })
  expectValid(before)
  expectValid(after)
})

describe('work proportional to the tree, not the history', () => {
  const churnAtOneSpot = (cycles: number, passEvery: number) => {
    let snapshot = createPieceTableSnapshot('ab')
    const passSteps: number[] = []
    for (let cycle = 1; cycle <= cycles; cycle++) {
      snapshot = deleteFromPieceTable(
        insertIntoPieceTable(snapshot, 1, `p${cycle}`),
        1,
        `p${cycle}`.length,
      )
      if (cycle % passEvery !== 0) continue
      const job = compactTombstones(snapshot)
      let steps = 0
      while (!job.next().done) steps++
      passSteps.push(steps)
    }
    return { snapshot, passSteps }
  }

  // Relabelling runs inside an edit. After a long compacted history it once
  // rebuilt an entry per insertion ever made: 45 ms at 100,000 of them.
  test('a relabel after a long history touches only the live tree', () => {
    const history = churnAtOneSpot(50_000, 2000).snapshot
    expect(history.pieceCount).toBeLessThan(200)
    expect(history.reverseIndex.count).toBeGreaterThan(50_000)
    let reads = 0
    const index = observedIndex(history.reverseIndex, () => reads++)
    let snapshot = createSnapshot(history.buffers, history.root, index) as PieceTableSnapshot
    const originalOrder = firstOrder(snapshot.root!)
    let mostReads = 0
    for (let edit = 0; edit < 120; edit++) {
      reads = 0
      snapshot = insertIntoPieceTable(snapshot, 1, `${edit % 10}`)
      mostReads = Math.max(mostReads, reads)
    }
    expect(firstOrder(snapshot.root!)).not.toBe(originalOrder)
    // At most a whole leaf of the vector per piece in the tree.
    expect(mostReads).toBeLessThan(16 * snapshot.pieceCount)
    expectValid(snapshot)
  }, 60_000)

  // Maintenance runs every few thousand insertions on a tree that stays small.
  // Walking the whole index each time grew a pass from 42 to 794 steps.
  test('a pass costs the same late in a long history as early on', () => {
    const { passSteps } = churnAtOneSpot(100_000, 4096)
    const early = passSteps[1]!
    expect(Math.max(...passSteps.slice(1))).toBeLessThan(2 * early)
  }, 60_000)

  // Fragmented buffers the pass does not compact must cost it nothing.
  test('a pass does not read the entries of fragments it leaves alone', () => {
    // Alternate deleted and visible spans in every chunk. A single split-node
    // read fails the test, so the fixture needn't split at every character.
    const bufferCount = 64
    const span = 16
    const piecesPerBuffer = BUFFER_CHUNK_SIZE / span
    const pasteText = 'x'.repeat(BUFFER_CHUNK_SIZE)
    let built = createPieceTableSnapshot('fragments: ')
    for (let paste = 0; paste < bufferCount; paste++) {
      const at = built.length
      built = insertIntoPieceTable(built, at, pasteText)
      const holes = Array.from({ length: piecesPerBuffer / 2 }, (_, hole) => ({
        from: at + 2 * hole * span,
        to: at + (2 * hole + 1) * span,
        text: '',
      }))
      built = applyBatchToPieceTable(built, holes)
    }
    expect(built.reverseIndex.count).toBe(bufferCount)
    for (let cycle = 0; cycle < 50; cycle++) built = churn(built, 3, `churn ${cycle}`)
    const fragments = new Set<object>()
    for (let at = 0; at < bufferCount; at++) {
      splitNodesOf(reverseIndexSlot(built.reverseIndex, at), fragments)
    }
    expect(fragments.size).toBe(bufferCount * piecesPerBuffer)
    let fragmentReads = 0
    const index = observedIndex(built.reverseIndex, (holder) => {
      if (fragments.has(holder)) fragmentReads++
    })
    const snapshot = createSnapshot(built.buffers, built.root, index) as PieceTableSnapshot
    const result = compact(snapshot)
    expect(result.runs).toBe(1)
    expect(fragmentReads).toBe(0)
    expectValid(snapshot)
  }, 60_000)
})

// The steps of one pass over `snapshot`, each as the tree reads it made, taken
// on a twin so the lineage itself never carries a proxy. Loops over the
// planner's own groups and slots read no tree, so this cannot see them; the
// step times themselves are in examples/stress/reclamation-positions-latency.mjs.
const treeReadsPerStep = (snapshot: PieceTableSnapshot): number[] => {
  const counter = { reads: 0 }
  const root = observedTree(snapshot.root, counter)
  const twin = createSnapshot(snapshot.buffers, root, snapshot.reverseIndex) as PieceTableSnapshot
  const job = compactTombstones(twin)
  const reads: number[] = []
  for (let done = false; !done;) {
    counter.reads = 0
    const step = job.next()
    reads.push(counter.reads)
    if (!step.done) continue
    expect(step.value.unverified).toBe(0)
    done = true
  }
  return reads
}

describe('maintenance latency', () => {
  // Each cycle's deleted text is blocked by a different visible append, so one
  // trailing run holds a stand-in per cycle. Checking it once took 68 ms here.
  test('a long run of distinct stand-ins is planned in short steps', () => {
    let snapshot = createPieceTableSnapshot('')
    const longest: number[] = []
    let steps = 0
    for (let cycle = 0; snapshot.length < 8000; cycle++) {
      snapshot = insertIntoPieceTable(snapshot, snapshot.length, 'x')
      for (let twice = 0; twice < 2; twice++) {
        snapshot = insertIntoPieceTable(snapshot, snapshot.length, 'y')
        snapshot = deleteFromPieceTable(snapshot, snapshot.length - 1, 1)
      }
      if (cycle % 1000 !== 999) continue
      const reads = treeReadsPerStep(snapshot)
      longest.push(Math.max(...reads))
      steps = reads.length
      finishCompaction(compactTombstones(snapshot))
    }
    // The last pass saw about 8,000 stand-ins and 2,000 new tombstones in one run.
    expect(steps).toBeGreaterThan(10_000 / 1024)
    // From the second pass on the run starts with the last pass's stand-ins and
    // grows by an eighth of its final length each time; its longest step must not.
    expect(Math.max(...longest.slice(1))).toBeLessThan(1.5 * longest[1]!)
  }, 30_000)
})

type State = {
  readonly control: PieceTableSnapshot
  readonly candidate: PieceTableSnapshot
  readonly parent: State | null
}

type Held = { readonly anchor: RealAnchor; readonly origin: State }

const lineage = (state: State): Set<State> => {
  const states = new Set<State>()
  for (let at: State | null = state; at; at = at.parent) states.add(at)
  return states
}

const randomEdit = (
  random: (limit: number) => number,
  length: number,
  hot: number,
): PieceTableEdit[] => {
  const token = () => tokens[random(tokens.length)]!
  const kind = random(10)
  if (kind < 3) return [{ from: Math.min(hot, length), to: Math.min(hot, length), text: token() }]
  if (kind < 5) {
    const from = random(length + 1)
    return [{ from, to: from, text: token() }]
  }
  if (kind < 7) {
    const from = random(length + 1)
    return [{ from, to: Math.min(length, from + 1 + random(24)), text: '' }]
  }
  if (kind < 9) {
    const from = random(length + 1)
    return [{ from, to: Math.min(length, from + random(12)), text: token() }]
  }
  const first = random(length + 1)
  const second = Math.min(length, first + random(8))
  return [
    { from: first, to: first, text: token() },
    { from: second, to: Math.min(length, second + random(6)), text: random(2) ? token() : '' },
  ]
}

const expectSameResolution = (
  state: State,
  anchors: readonly Held[],
  label: string,
  linear: boolean,
): void => {
  for (const { anchor } of anchors) {
    const expected = resolveAnchor(state.control, anchor)
    expect(resolveAnchor(state.candidate, anchor), `${label} ${JSON.stringify(anchor)}`).toEqual(
      expected,
    )
    if (linear) {
      expect(resolveAnchorLinear(state.candidate, anchor), `${label} linear`).toEqual(expected)
    }
  }
}

// The candidate is compacted at random points, the control never. Both see the
// same edits, so every anchor must resolve alike in both after every step.
const runDifferential = (seed: number, steps: number, text: string): void => {
  const random = randomSource(seed)
  let state: State = {
    control: createPieceTableSnapshot(text),
    candidate: createPieceTableSnapshot(text),
    parent: null,
  }
  const history: State[] = [state]
  let anchors: Held[] = []
  let hot = 17
  let pending: Job | null = null
  for (let step = 1; step <= steps; step++) {
    for (let made = 0; made < 2; made++) {
      const at = random(state.control.length + 1)
      const bias = random(2) ? 'left' : 'right'
      const anchor = anchorAt(state.control, at, bias)
      expect(anchorAt(state.candidate, at, bias)).toEqual(anchor)
      anchors.push({ anchor, origin: state })
    }
    if (random(40) === 0) hot = random(state.control.length + 1)
    const edits = randomEdit(random, state.control.length, hot)
    state = {
      control: applyBatchToPieceTable(state.control, edits),
      candidate: applyBatchToPieceTable(state.candidate, edits),
      parent: state,
    }
    const label = `seed ${seed} step ${step} ${JSON.stringify(edits)}`
    // A pass begun before this edit publishes on the state it began on.
    finishCompaction(pending)
    if (pending) expectSameResolution(state.parent!, anchors, `${label} pass after edit`, false)
    pending = null
    expect(materializePieceTableFullText(state.candidate), label).toBe(
      materializePieceTableFullText(state.control),
    )
    // oxlint-disable-next-line no-dupe-else-if -- random() draws again on each call
    if (random(6) === 0) compact(state.candidate)
    else if (random(6) === 0) pending = startCompaction(state.candidate, random(40))
    expectSameResolution(state, anchors, label, step % 20 === 0)
    history.push(state)

    // Undo to an older state and carry on from there. Anchors made on the
    // abandoned branch name buffers the new branch will number again.
    if (random(30) === 0) {
      finishCompaction(pending)
      pending = null
      state = history[random(history.length)]!
      if (random(2)) compact(state.candidate)
      const kept = lineage(state)
      anchors = anchors.filter((held) => kept.has(held.origin))
      expectSameResolution(state, anchors, `${label} after undo`, false)
    }
    if (anchors.length > 400) anchors = anchors.filter((_, at) => at % 2 === 0)
  }
  compact(state.candidate)
  expectSameResolution(state, anchors, `seed ${seed} final`, true)
  expectValid(state.candidate)
}

describe('deleted anchors against an uncompacted control', () => {
  test.each(Array.from({ length: 16 }, (_, at) => at + 1))(
    'resolve alike after every edit, seed %i',
    (seed) => runDifferential(seed, 400, 'const value = "original text";\n'.repeat(4)),
    60_000,
  )

  test.each([101, 102])(
    'resolve alike over a long surrogate-heavy session, seed %i',
    (seed) => runDifferential(seed, 1500, '😀 a\nb 😀'.repeat(12)),
    120_000,
  )
})
