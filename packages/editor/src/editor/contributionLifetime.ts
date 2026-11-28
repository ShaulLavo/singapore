import type { EditorDisposable } from '../runtime/disposables'
import { removeArrayItem } from './editorUtils'
import type { EditorViewContributionFailurePhase } from './view/viewContributions'

export type EditorContributionKind = 'capability' | 'command' | 'decoration' | 'edit' | 'view'
export type EditorContributionFailurePhase =
  | EditorViewContributionFailurePhase
  | 'factory'
  | 'press'
  | 'key'
  | 'reserved-width'
  | 'non-caret-row'

export class EditorContributionLifetime {
  /**
   * What the contribution being created, or the one whose context is registering, has registered.
   * A factory that fails part-way leaves no object to dispose, and a contribution whose dispose
   * forgets a registration would leave it answering for nobody; both are released from here.
   */
  private contributionClaims: ContributionClaims | null = null
  private readonly claimsByContribution = new WeakMap<object, ContributionClaims>()
  constructor(
    private readonly onFailure: (
      kind: EditorContributionKind,
      phase: EditorContributionFailurePhase,
      error: unknown,
    ) => void,
  ) {}

  /** Builds one contribution, unwinding whatever it registered if it never hands one back. */
  create<T extends EditorDisposable>(
    kind: EditorContributionKind,
    create: () => T | null,
  ): T | null {
    // A factory is free to build a second contribution while it runs, and the inner one's claims
    // are its own; restoring the list rather than clearing it keeps them apart.
    const enclosing = this.contributionClaims
    const claims = new ContributionClaims()
    this.contributionClaims = claims
    try {
      const contribution = create()
      if (contribution) {
        this.claimsByContribution.set(contribution, claims)
        return contribution
      }
      this.release(claims, kind)
      return null
    } catch (error) {
      this.release(claims, kind)
      this.onFailure(kind, 'factory', error)
      return null
    } finally {
      this.contributionClaims = enclosing
    }
  }

  claim(registration: EditorDisposable): EditorDisposable {
    return this.contributionClaims?.add(registration) ?? registration
  }

  /** A context's registration, made at any time, belongs to the contribution the context serves. */
  withClaims<T>(claims: ContributionClaims, register: () => T): T {
    const enclosing = this.contributionClaims
    this.contributionClaims = claims
    try {
      return register()
    } finally {
      this.contributionClaims = enclosing
    }
  }

  currentClaims(): ContributionClaims {
    return this.contributionClaims ?? new ContributionClaims()
  }

  private release(claims: ContributionClaims, kind: EditorContributionKind): void {
    for (const claim of claims.release()) this.dispose(claim, kind)
  }

  dispose(contribution: EditorDisposable, kind: EditorContributionKind): void {
    try {
      contribution.dispose()
    } catch (error) {
      this.onFailure(kind, 'dispose', error)
    }
    this.releaseOf(contribution, kind)
  }

  releaseOf(contribution: object, kind: EditorContributionKind): void {
    const claims = this.claimsByContribution.get(contribution)
    if (!claims) return

    this.claimsByContribution.delete(contribution)
    this.release(claims, kind)
  }
}

/** Providers install a disposable contribution and unwind in reverse installation order. */
export class EditorContributionProviders<Provider, Contribution extends EditorDisposable> {
  private readonly byProvider = new Map<Provider, Contribution>()
  private readonly contributions: Contribution[] = []

  constructor(
    private readonly kind: EditorContributionKind,
    private readonly lifetime: EditorContributionLifetime,
    private readonly create: (provider: Provider) => Contribution | null,
  ) {}

  addAll(providers: readonly Provider[]): void {
    for (const provider of providers) this.add(provider)
  }

  add(provider: Provider): void {
    const contribution = this.lifetime.create(this.kind, () => this.create(provider))
    if (!contribution) return

    this.byProvider.set(provider, contribution)
    this.contributions.push(contribution)
  }

  remove(provider: Provider): void {
    const contribution = this.byProvider.get(provider)
    if (!contribution) return

    this.byProvider.delete(provider)
    removeArrayItem(this.contributions, contribution)
    this.lifetime.dispose(contribution, this.kind)
  }

  dispose(): void {
    while (this.contributions.length > 0) {
      const contribution = this.contributions.pop()
      if (contribution) this.lifetime.dispose(contribution, this.kind)
    }
    this.byProvider.clear()
  }
}

/** What one contribution registered; a registration arriving after release is undone at once. */
class ContributionClaims {
  readonly #claims = new Set<EditorDisposable>()
  private released = false

  add(registration: EditorDisposable): EditorDisposable {
    if (this.released) {
      registration.dispose()
      return registration
    }
    const claim = disposableOnce(() => {
      this.#claims.delete(claim)
      registration.dispose()
    })
    this.#claims.add(claim)
    return claim
  }

  release(): readonly EditorDisposable[] {
    this.released = true
    const claims = Array.from(this.#claims).reverse()
    this.#claims.clear()
    return claims
  }
}

export function disposableOnce(dispose: () => void): EditorDisposable {
  let disposed = false

  return {
    dispose() {
      if (disposed) return

      disposed = true
      dispose()
    },
  }
}
