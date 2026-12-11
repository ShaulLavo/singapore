/**
 * The requests a worker client still has out, overall and per runtime session, so disposal can wait
 * for every one to settle. A task leaves the tracker when it settles, whether it resolved or failed.
 */
export class WorkerTaskTracker {
  private readonly clientTasks = new Set<Promise<unknown>>()
  private readonly runtimeTasks = new Map<string, Set<Promise<unknown>>>()

  public trackClientTask<T>(task: Promise<T>): Promise<T> {
    this.clientTasks.add(task)
    void task.finally(() => this.clientTasks.delete(task)).catch(() => undefined)
    return task
  }

  public trackRuntimeTask<T>(runtimeSessionId: string, task: Promise<T>): Promise<T> {
    const tasks = this.runtimeTasks.get(runtimeSessionId) ?? new Set<Promise<unknown>>()
    tasks.add(task)
    this.runtimeTasks.set(runtimeSessionId, tasks)
    void this.trackClientTask(task)
    void task
      .finally(() => {
        tasks.delete(task)
        if (tasks.size === 0) this.runtimeTasks.delete(runtimeSessionId)
      })
      .catch(() => undefined)
    return task
  }

  /** The session's tasks still out, in the order they were tracked. */
  public runtimeTasksOf(runtimeSessionId: string): readonly Promise<unknown>[] {
    return Array.from(this.runtimeTasks.get(runtimeSessionId) ?? [])
  }

  public hasRuntimeTasks(runtimeSessionId: string): boolean {
    return this.runtimeTasks.has(runtimeSessionId)
  }

  /** Settles once no task is out, including ones tracked while it waits. */
  public async awaitClientTasks(): Promise<void> {
    while (this.clientTasks.size > 0) {
      await Promise.allSettled(this.clientTasks)
    }
  }

  /** Settles once the session has no task out, including ones tracked while it waits. */
  public async awaitRuntimeTasks(runtimeSessionId: string): Promise<void> {
    while (this.runtimeTasks.has(runtimeSessionId)) {
      const tasks = this.runtimeTasks.get(runtimeSessionId)
      if (!tasks) return

      await Promise.allSettled(tasks)
    }
  }
}
