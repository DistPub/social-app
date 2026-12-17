import {useEffect, useRef, useState} from 'react'

import {
  createProbeSession,
  fetchPdsDirectory,
  type PdsProbeResult,
  type ProbeSession,
} from '#/lib/pds-picker/probe'

export type PdsProbePhase =
  | 'probing'
  | 'done' // qualifying target met — session stopped itself
  | 'exhausted' // whole roster checked, target not met
  | 'unavailable' // directory unreachable — degrade to manual input

/**
 * Probes the PDS directory in the background while the signup INFO step is
 * mounted, so first results are usually ready before the user opens the
 * provider dialog (PRD §3.3 — the hook is held by StepInfo and passed down).
 *
 * Qualifying (open-registration, reachable) providers stream in via
 * `results`, sorted by measured RTT. Results are session-local React state:
 * nothing is persisted — metadata conclusions are never cached (PRD D2).
 *
 * Stop paths: target met (handled inside the session) or the user advancing
 * past INFO (StepInfo unmounts → cleanup aborts everything).
 */
export function usePdsProbe(): {
  results: PdsProbeResult[]
  phase: PdsProbePhase
} {
  const [results, setResults] = useState<PdsProbeResult[]>([])
  const [phase, setPhase] = useState<PdsProbePhase>('probing')
  const sessionRef = useRef<ProbeSession | null>(null)

  useEffect(() => {
    let disposed = false
    const controller = new AbortController()

    async function start() {
      try {
        const candidates = await fetchPdsDirectory(controller.signal)
        if (disposed) return
        sessionRef.current = createProbeSession({
          candidates,
          onResult: result => {
            if (disposed) return
            setResults(prev => insertByRtt(prev, result))
          },
          onExhausted: () => {
            if (disposed) return
            setPhase('exhausted')
          },
          onTargetMet: () => {
            if (disposed) return
            setPhase('done')
          },
        })
      } catch {
        if (!disposed) setPhase('unavailable')
      }
    }

    start()
    return () => {
      disposed = true
      controller.abort()
      sessionRef.current?.stop()
    }
  }, [])

  return {results, phase}
}

/**
 * Immutable insert keeping ascending RTT order. Never mutates the previous
 * array — required under React Compiler memoization (PRD §3.1 m1).
 */
function insertByRtt(
  results: PdsProbeResult[],
  incoming: PdsProbeResult,
): PdsProbeResult[] {
  const next = [...results]
  let i = next.length
  while (i > 0 && next[i - 1].rtt > incoming.rtt) {
    i--
  }
  next.splice(i, 0, incoming)
  return next
}
