export type SourceCopyCounts = {
  readonly materializedUnits: number
  readonly streamedUnits: number
  readonly retainedUnits: number
}

export type WorkerProbeStats = {
  readonly maxUninterruptedMs: number
  readonly maxUninterruptedTrigger: string | null
  readonly runMaxUninterruptedMs: number
  readonly runMaxUninterruptedTrigger: string | null
  readonly sourceReads: SourceCopyCounts
}

export type WorkerRetentionSummary = {
  readonly workerCount: number
  readonly structuralTrees: number
  readonly highlightTrees: number
  readonly totalTrees: number
  readonly documentCount: number
  readonly snapshotCount: number
  readonly highlightDocumentCount: number
}

export type WorkerTimingSample = {
  readonly requestType: string
  readonly rpcDurationMs: number
  readonly maxPhaseMs: number
  readonly maxPhaseName: string | null
  readonly snapshotVersion?: number
  readonly rangeStart?: number
  readonly rangeEnd?: number
}

export type QueryRangeReplyEvidence = {
  readonly snapshotVersion: number
  readonly rangeStart: number
  readonly rangeEnd: number
  readonly errorCount: number
}

export type WorkerProbeApi = {
  readonly resetMetrics: (options?: { readonly includeRunPeaks?: boolean }) => Promise<void>
  readonly snapshotMetrics: (options?: { readonly cutoffEpochMs?: number }) => Promise<{
    readonly sentUnits: number
    readonly parseOrEditRpcs: number
    readonly maxRpcMs: number
    readonly maxRpcType: string | null
    readonly runMaxRpcMs: number
    readonly runMaxRpcType: string | null
    readonly maxUninterruptedWorkerMs: number
    readonly maxUninterruptedWorkerTrigger: string | null
    readonly runMaxUninterruptedWorkerMs: number
    readonly runMaxUninterruptedWorkerTrigger: string | null
    readonly workerSourceReads: SourceCopyCounts
    readonly queryRangeReplies: readonly QueryRangeReplyEvidence[]
    readonly samples: readonly WorkerTimingSample[]
  }>
  readonly inspectRetention: (options?: {
    readonly requireLiveWorker?: boolean
  }) => Promise<WorkerRetentionSummary>
}

export type CheckpointMetrics = {
  readonly retention: WorkerRetentionSummary
  readonly tokenCount: number
  readonly tokenBackingBytes: number
  readonly mainSourceReads: SourceCopyCounts
  readonly workerSourceReads: SourceCopyCounts
  readonly wireSentUnits: number
  readonly maxWorkerRpcMs: number
  readonly maxUninterruptedWorkerMs: number
  readonly maxUninterruptedWorkerTrigger: string | null
  readonly matchedSnapshotVersion: number | null
  readonly matchedRange: readonly [number, number] | null
  readonly syntaxErrorCount: number | null
  readonly workerRpcs: readonly WorkerTimingSample[]
}

export type Bench100kRunResult = {
  readonly lines: number
  readonly length: number
  readonly coldFirstPaintMs: number
  readonly warmFirstPaintMs: number
  readonly coldMainMaterializedBeforeFirstPaint: number
  readonly coldMainStreamedOrRetainedBeforeFirstPaint: number
  readonly coldWorkerMaterializedBeforeFirstPaint: number
  readonly coldWireSentBeforeFirstPaint: number
  readonly warmMainMaterializedBeforeFirstPaint: number
  readonly warmMainStreamedOrRetainedBeforeFirstPaint: number
  readonly warmWorkerMaterializedBeforeFirstPaint: number
  readonly warmWireSentBeforeFirstPaint: number
  readonly steadyStateScrollMainMaterializedUnits: number
  readonly steadyStateScrollWorkerMaterializedUnits: number
  readonly steadyStateScrollWireSentUnits: number
  readonly longestWorkerRpcMs: number
  readonly longestWorkerRpcType: string | null
  readonly longestUninterruptedWorkerMs: number
  readonly longestUninterruptedWorkerTrigger: string | null
  readonly themeSwitchMs: number
  readonly themeSwitchParseOrEditRpcs: number
  readonly checkpoints: {
    readonly open: CheckpointMetrics
    readonly jump50k: CheckpointMetrics
    readonly jump100k: CheckpointMetrics
    readonly scroll: CheckpointMetrics
    readonly preEdit: CheckpointMetrics
    readonly editError: CheckpointMetrics
    readonly editClosed: CheckpointMetrics
    readonly themeSwitch: CheckpointMetrics
  }
  readonly afterDispose: WorkerRetentionSummary
}
