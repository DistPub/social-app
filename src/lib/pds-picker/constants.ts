/**
 * PDS picker (signup provider dropdown) constants.
 *
 * The dropdown only lists providers that are reachable AND do not require an
 * invite code, ranked by RTT measured on-device at signup time. See
 * .workbuddy/plan/prd-pds-signup-picker.md for the design contract.
 */

/**
 * Directory of known PDS candidates (`[{pds, count}]`). Only used as the URL
 * roster plus a probe-order heuristic — its metadata is never trusted for
 * filtering or display (PRD D2/D4). Overridable via env for local/dev hosts.
 */
export const PDS_DIRECTORY_URL: string =
  process.env.EXPO_PUBLIC_PDS_DIRECTORY_URL ||
  'https://pdsswitcher.smitechow.com/api/pds.list'

/** Max concurrent `describeServer` probes. */
export const PDS_PROBE_CONCURRENCY = 40

/**
 * Stop probing once this many qualifying providers have been found — the user
 * will only pick one, "good enough" beats exhaustive ranking (PRD Principle 3).
 */
export const PDS_PROBE_TARGET_N = 10

/**
 * Per-request probe timeout. This is resource management (frees a concurrency
 * slot for the next candidate), NOT a global time cap on the session
 * (PRD D3: there is intentionally no overall time limit).
 */
export const PDS_PROBE_TIMEOUT_MS = 10_000
