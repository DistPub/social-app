import {
  PDS_DIRECTORY_URL,
  PDS_PROBE_CONCURRENCY,
  PDS_PROBE_TARGET_N,
  PDS_PROBE_TIMEOUT_MS,
} from '#/lib/pds-picker/constants'
import {IS_WEB} from '#/env'

export type PdsDirectoryCandidate = {
  url: string
  /**
   * Account count reported by the directory. Probe-order heuristic only
   * (larger first) — never used for filtering or display (PRD D4). -1 when
   * missing/invalid, sorting sinks those to the end.
   */
  count: number
}

export type PdsProbeResult = {
  url: string
  /** Measured on this device, this network, right now (PRD D1). */
  rtt: number
  availableUserDomains: string[]
}

export type ProbeSession = {
  /**
   * Cancels all in-flight probes and stops scheduling new ones. Late results
   * arriving after `stop()` (or after the target is met) are discarded.
   */
  stop: () => void
}

/**
 * Normalizes a candidate PDS URL. Only `https://` is accepted (matches the
 * upstream directory data); trailing slashes are stripped so that
 * `${url}/xrpc/...` never produces a double slash.
 */
export function normalizePdsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const url = value.trim().replace(/\/+$/, '')
  if (!url.startsWith('https://')) return null
  return url.length > 'https://'.length ? url : null
}

/**
 * Fetches the candidate roster from the directory service. Throws on any
 * failure — callers degrade to manual input (PRD §3.5), signup is never
 * blocked by this.
 */
export async function fetchPdsDirectory(
  signal?: AbortSignal,
): Promise<PdsDirectoryCandidate[]> {
  const res = await fetch(PDS_DIRECTORY_URL, {signal})
  if (!res.ok) {
    throw new Error(`PDS directory: HTTP ${res.status}`)
  }
  const raw: unknown = await res.json()
  if (!Array.isArray(raw)) {
    throw new Error('PDS directory: unexpected payload shape')
  }
  const out: PdsDirectoryCandidate[] = []
  for (const item of raw) {
    const url = normalizePdsUrl(item?.pds)
    if (!url) continue
    const count = Number.parseInt(String(item?.count ?? ''), 10)
    out.push({url, count: Number.isFinite(count) ? count : -1})
  }
  return out
}

/**
 * Probe-order heuristic: candidates with more accounts first. This only
 * decides who gets asked first — every candidate still gets measured live,
 * and the final display is ordered by measured RTT, never by this (PRD D4).
 */
export function sortCandidatesByBias(
  candidates: PdsDirectoryCandidate[],
): PdsDirectoryCandidate[] {
  return [...candidates].sort((a, b) => b.count - a.count)
}

function nowMs(): number {
  // RTT is only used for ranking; Date.now() granularity is fine on native.
  return IS_WEB && typeof performance !== 'undefined'
    ? performance.now()
    : Date.now()
}

/**
 * Measures one candidate with a single `describeServer` GET — the lightest
 * meaningful XRPC call, and the same request that yields the hard filter
 * (`inviteCodeRequired === false`). Filtering and latency measurement are two
 * facets of one request, not two phases.
 *
 * Returns null for: unreachable, HTTP error, timeout, invite-code-required,
 * or externally aborted. Failures are silently dropped and never retried
 * (PRD §3.5). The caller's `signal` takes precedence over the local timeout.
 */
export async function probeOnePds(
  url: string,
  signal?: AbortSignal,
): Promise<PdsProbeResult | null> {
  const controller = new AbortController()
  const onOuterAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) return null
    signal.addEventListener('abort', onOuterAbort, {once: true})
  }
  // Manual timer instead of AbortSignal.timeout: not available on native.
  const timer = setTimeout(() => controller.abort(), PDS_PROBE_TIMEOUT_MS)
  const start = nowMs()
  try {
    const res = await fetch(`${url}/xrpc/com.atproto.server.describeServer`, {
      signal: controller.signal,
    })
    if (!res.ok) return null
    const data: unknown = await res.json()
    if (
      !data ||
      typeof data !== 'object' ||
      (data as {inviteCodeRequired?: unknown}).inviteCodeRequired !== false
    ) {
      return null
    }
    const domains = (data as {availableUserDomains?: unknown})
      .availableUserDomains
    return {
      url,
      rtt: nowMs() - start,
      availableUserDomains: Array.isArray(domains)
        ? domains.filter(
            (d): d is string => typeof d === 'string' && d.length > 0,
          )
        : [],
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onOuterAbort)
  }
}

/**
 * Creates a bounded-concurrency probe session over the candidate roster.
 *
 * Terminal states are explicit and exhaustive (PRD §3.4):
 * 1. Target met (`targetN` qualifying results) → stop + abort in-flight.
 * 2. Candidates exhausted (all done, target not met) → `onExhausted`.
 * 3. External `session.stop()` (user moved on) → abort, no callbacks.
 *
 * Results are delivered in arrival order (which follows probe scheduling),
 * not RTT order — the caller re-inserts by measured RTT. Results arriving
 * after any stop are discarded.
 */
export function createProbeSession({
  candidates,
  onResult,
  onExhausted,
  onTargetMet,
  concurrency = PDS_PROBE_CONCURRENCY,
  targetN = PDS_PROBE_TARGET_N,
}: {
  candidates: PdsDirectoryCandidate[]
  onResult: (result: PdsProbeResult) => void
  onExhausted: () => void
  /** Called once when the qualifying target is met (terminal state 1). */
  onTargetMet?: () => void
  concurrency?: number
  targetN?: number
}): ProbeSession {
  const ordered = sortCandidatesByBias(candidates)
  const controller = new AbortController()
  let nextIndex = 0
  let qualifyingCount = 0
  let stopped = false
  let runningWorkers = 0

  function stop() {
    stopped = true
    controller.abort()
  }

  const maybeExhausted = () => {
    if (!stopped && runningWorkers === 0 && nextIndex >= ordered.length) {
      stopped = true
      onExhausted()
    }
  }

  const takeNext = () => (stopped ? undefined : ordered[nextIndex++])

  const worker = async () => {
    runningWorkers++
    try {
      let candidate = takeNext()
      while (candidate) {
        const result = await probeOnePds(candidate.url, controller.signal)
        if (result && !stopped) {
          qualifyingCount++
          onResult(result)
          if (qualifyingCount >= targetN) {
            stop()
            onTargetMet?.()
            return
          }
        }
        candidate = takeNext()
      }
    } finally {
      runningWorkers--
      maybeExhausted()
    }
  }

  const workerCount = Math.min(concurrency, ordered.length)
  for (let i = 0; i < workerCount; i++) {
    worker()
  }
  // Empty-roster edge case: no workers were started.
  maybeExhausted()

  return {stop}
}
