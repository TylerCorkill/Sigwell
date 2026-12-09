// T16 archive constants. `limits` is mutable only so tests can shrink PART_MAX_EVENTS.

/** Largest part encoded in one alarm run. Sized by isolate memory (128 MB), not CPU: see WRITER.md. */
export const PART_MAX_EVENTS = 20_000
export const ROW_GROUP_ROWS = 10_000
export const FOLLOW_UP_MS = 5_000

export const limits = {
  partMaxEvents: PART_MAX_EVENTS,
  rowGroupRows: ROW_GROUP_ROWS,
  followUpMs: FOLLOW_UP_MS,
}

/** Backoff after a failed run: 1 min doubling, capped at 1 h. */
export const BACKOFF_BASE_MS = 60_000
export const BACKOFF_MAX_MS = 3_600_000
/** From this many consecutive failures on, also log archive_stuck. */
export const STUCK_AFTER_FAILURES = 6

/** hyparquet-writer's version, written to the footer `writer` key. Checked against package.json in test-node. */
export const WRITER_NAME = 'hyparquet-writer'
export const WRITER_VERSION = '0.18.6'
