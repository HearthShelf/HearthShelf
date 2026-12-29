// Scheduled-job runner. A tiny Sonarr/Radarr-style task system: each registered
// job runs on an interval (default nightly) and can also be triggered manually
// ("Run now" from the admin Jobs panel). Every run - scheduled or manual - is
// recorded in job_runs with a streamed log in job_run_logs, so the admin can see
// status + logs. Built on the same setInterval+unref pattern as the telemetry /
// version-report background tasks (see lib/telemetry.js).

import crypto from 'node:crypto'
import { db, getServerId } from '../db.js'
import { JOBS } from './registry.js'
import { backfillAbsSeriesIds } from '../lib/subscriptionsStore.js'

// Per-job mutex: a scheduled tick and a manual "run now" (or two clicks) must
// never overlap. Value is the in-flight run id.
const running = new Map() // jobId -> runId
const CANCELLED = 'Cancelled by admin'
const INTERRUPTED = 'Interrupted by a restart'
// Long enough for AudiobookShelf, which starts alongside us, to be answering.
const RESUME_DELAY_MS = 30 * 1000
// AbortController for each in-flight run, so an admin can cancel a running job.
// Value is the controller; keyed by jobId (mirrors `running`).
const controllers = new Map() // jobId -> AbortController

export function isJobRunning(jobId) {
  return running.has(jobId)
}

// Signal a running job to stop. Aborts the run's signal (co-operative: the job
// must watch signal.aborted / listen for 'abort' to bail early) and marks the
// run row as cancelled so the panel reflects it immediately. Returns the run id
// that was cancelled, or null when the job isn't running.
export async function cancelJob(jobId) {
  const runId = running.get(jobId)
  const controller = controllers.get(jobId)
  if (!runId || !controller) return null
  controller.abort()
  await db
    .execute({
      sql: `UPDATE job_runs SET status = 'error', finished_at = ?, error = ? WHERE id = ? AND status = 'running'`,
      args: [Date.now(), CANCELLED, runId],
    })
    .catch(() => {})
  return runId
}

// Why a job's latest run failed, or null when it did not (or was only cut short).
export async function latestJobError(jobId) {
  const res = await db.execute({
    sql: `SELECT status, error FROM job_runs WHERE server_id = ? AND job_id = ?
          ORDER BY started_at DESC LIMIT 1`,
    args: [await getServerId(), jobId],
  })
  const row = res.rows[0]
  if (row?.status !== 'error' || [CANCELLED, INTERRUPTED].includes(row.error)) return null
  return String(row.error ?? '')
}

// Runs still marked running when the server starts belong to a process that is
// gone. Close them, or the panel shows them as running until the next run. Jobs
// long enough to be cut off often (resumeAfterRestart) start again right away.
async function closeInterruptedRuns() {
  const cutOff = await db.execute({
    sql: `SELECT DISTINCT job_id FROM job_runs WHERE server_id = ? AND status = 'running'`,
    args: [await getServerId()],
  })
  await db.execute({
    sql: `UPDATE job_runs SET status = 'error', finished_at = ?, error = ?
          WHERE server_id = ? AND status = 'running'`,
    args: [Date.now(), INTERRUPTED, await getServerId()],
  })
  for (const { job_id: id } of cutOff.rows) {
    if (JOBS.find((j) => j.id === id)?.resumeAfterRestart) {
      const timer = setTimeout(() => void runJob(id, { trigger: 'schedule' }), RESUME_DELAY_MS)
      timer.unref?.()
    }
  }
}

// How many finished runs to keep per job. Everything older is deleted after each
// run, so job_runs/job_run_logs stay bounded no matter how long a server has been
// up - they live in the same database the nightly backup snapshots. 25 covers the
// 20 runs the admin panel shows (routes/jobs.js) with headroom.
const KEEP_RUNS = Math.max(5, Number(process.env.HS_JOB_RUN_HISTORY) || 25)

// Per-run ceiling on log lines. The per-job cap above bounds how many runs are
// kept, but not how much a single runaway run can write; the panel only ever
// reads the first 1000 lines anyway.
const MAX_LINES_PER_RUN = 5000

// Delete this job's runs beyond the newest KEEP_RUNS, and their log lines. There
// is no FK cascade, so the log rows go first - otherwise the second delete
// removes the ids the first one needs. 'running' rows are excluded so a sweep
// triggered by one job can never prune another job's in-flight run.
async function pruneJobRuns(serverId, jobId) {
  const keepArgs = [serverId, jobId, KEEP_RUNS]
  await db.batch(
    [
      {
        // LIMIT -1 OFFSET n is SQLite for "everything past the newest n".
        sql: `
          DELETE FROM job_run_logs WHERE run_id IN (
            SELECT id FROM job_runs
            WHERE server_id = ? AND job_id = ? AND status != 'running'
            ORDER BY started_at DESC LIMIT -1 OFFSET ?
          )
        `,
        args: keepArgs,
      },
      {
        sql: `
          DELETE FROM job_runs WHERE id IN (
            SELECT id FROM job_runs
            WHERE server_id = ? AND job_id = ? AND status != 'running'
            ORDER BY started_at DESC LIMIT -1 OFFSET ?
          )
        `,
        args: keepArgs,
      },
    ],
    'write',
  )
}

// A logger handed to each job's run(). Buffers lines and flushes them to
// job_run_logs; also lets the job report progress counts onto the run row.
function makeLogger(runId) {
  let seq = 0
  let processed = 0
  let total = 0
  const write = (level, message) => {
    if (seq > MAX_LINES_PER_RUN) return
    const n = seq++
    const text =
      n === MAX_LINES_PER_RUN
        ? `Log truncated at ${MAX_LINES_PER_RUN} lines`
        : String(message).slice(0, 2000)
    // Fire-and-forget: a logging failure must never sink the job.
    void db
      .execute({
        sql: `INSERT INTO job_run_logs (run_id, seq, at, level, message) VALUES (?, ?, ?, ?, ?)`,
        args: [runId, n, Date.now(), n === MAX_LINES_PER_RUN ? 'warn' : level, text],
      })
      .catch(() => {})
  }
  return {
    info: (m) => write('info', m),
    warn: (m) => write('warn', m),
    error: (m) => write('error', m),
    // Update progress counters (best-effort) so the panel can show N/total.
    progress: (p, t) => {
      if (typeof p === 'number') processed = p
      if (typeof t === 'number') total = t
      void db
        .execute({
          sql: `UPDATE job_runs SET items_processed = ?, items_total = ? WHERE id = ?`,
          args: [processed, total, runId],
        })
        .catch(() => {})
    },
  }
}

// Execute a job by id. `trigger` is 'schedule' or 'manual'. Returns the run id,
// or null when the job is unknown or already running. The actual work runs in the
// background; callers (the scheduler tick, the run-now route) don't await it.
export async function runJob(jobId, { trigger = 'manual' } = {}) {
  const job = JOBS.find((j) => j.id === jobId)
  if (!job) return null
  if (running.has(jobId)) return null

  const runId = crypto.randomUUID()
  running.set(jobId, runId)
  const controller = new AbortController()
  controllers.set(jobId, controller)
  const serverId = await getServerId()
  const startedAt = Date.now()

  await db
    .execute({
      sql: `
        INSERT INTO job_runs
          (id, server_id, job_id, trigger, status, started_at, items_processed, items_total)
        VALUES (?, ?, ?, ?, 'running', ?, 0, 0)
      `,
      args: [runId, serverId, jobId, trigger, startedAt],
    })
    .catch(() => {})

  const logger = makeLogger(runId)

  // Background execution - never block the caller (scheduler tick / HTTP route).
  // The job's run() receives the abort signal as a second arg (older jobs that
  // take only (logger) simply ignore it); cancelJob() aborts it.
  void (async () => {
    try {
      logger.info(`Starting ${job.name} (${trigger})`)
      const summary = await job.run(logger, controller.signal)
      // If we were aborted mid-run, cancelJob() already wrote the 'error' row;
      // don't clobber it with an 'ok'.
      if (controller.signal.aborted) {
        logger.warn(CANCELLED)
      } else {
        // Guard on status = 'running' so a cancel that lands right as the job
        // finishes stays authoritative (the cancelled 'error' row isn't clobbered).
        await db
          .execute({
            sql: `UPDATE job_runs SET status = 'ok', finished_at = ?, summary = ? WHERE id = ? AND status = 'running'`,
            args: [Date.now(), String(summary ?? 'Done').slice(0, 500), runId],
          })
          .catch(() => {})
        logger.info(`Finished: ${summary ?? 'Done'}`)
      }
    } catch (err) {
      const msg = controller.signal.aborted ? CANCELLED : String(err?.message ?? err).slice(0, 500)
      await db
        .execute({
          sql: `UPDATE job_runs SET status = 'error', finished_at = ?, error = ? WHERE id = ? AND status = 'running'`,
          args: [Date.now(), msg, runId],
        })
        .catch(() => {})
      logger.error(controller.signal.aborted ? CANCELLED : `Failed: ${msg}`)
    } finally {
      running.delete(jobId)
      controllers.delete(jobId)
      // Trim this job's run history now that a new run has landed. Best-effort,
      // like every other write here - a retention failure must never surface as
      // a job failure. The run that just finished is the newest, so it is never
      // what gets pruned, and the fire-and-forget log inserts above can't race
      // with this.
      await pruneJobRuns(serverId, jobId).catch(() => {})
    }
  })()

  return runId
}

// Minimal 5-field cron matcher (minute hour day-of-month month day-of-week).
// Supports '*', comma lists, ranges 'a-b', and steps '*/n' / 'a-b/n'. Enough for
// the schedule presets the Backups UI offers (daily/weekly at a time). Returns
// false on any unparseable field so a bad cron never fires wildly.
function cronFieldMatches(field, value) {
  if (field === '*') return true
  for (const part of field.split(',')) {
    const [rangePart, stepPart] = part.split('/')
    const step = stepPart ? parseInt(stepPart, 10) : 1
    if (!Number.isFinite(step) || step <= 0) return false
    let lo
    let hi
    if (rangePart === '*') {
      lo = -Infinity
      hi = Infinity
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-').map((n) => parseInt(n, 10))
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false
      lo = a
      hi = b
    } else {
      const n = parseInt(rangePart, 10)
      if (!Number.isFinite(n)) return false
      lo = n
      hi = n
    }
    if (value < lo || value > hi) continue
    const base = rangePart === '*' ? 0 : lo
    if ((value - base) % step === 0) return true
  }
  return false
}

// True if `cron` (5-field) matches the given Date (local time, minute-granular).
export function cronMatches(cron, date) {
  if (!cron || typeof cron !== 'string') return false
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) return false
  const [min, hour, dom, mon, dow] = fields
  const dowVal = date.getDay() // 0-6, Sun=0 (cron 0 or 7 = Sun)
  return (
    cronFieldMatches(min, date.getMinutes()) &&
    cronFieldMatches(hour, date.getHours()) &&
    cronFieldMatches(dom, date.getDate()) &&
    cronFieldMatches(mon, date.getMonth() + 1) &&
    (cronFieldMatches(dow, dowVal) || (dowVal === 0 && cronFieldMatches(dow, 7)))
  )
}

// The next time `cron` fires at or after `from`, or null when it never will
// (unparseable / no match within a year). Minute-granular local time, walked
// forward a minute at a time - the schedules here are daily/weekly, so the walk
// exits within a day or two in practice and the year cap is just a backstop.
// Used to show users when the nightly catch-up runs (see /hs/queue/status).
export function nextCronRun(cron, from = new Date()) {
  if (!cron || typeof cron !== 'string') return null
  const d = new Date(from)
  d.setSeconds(0, 0)
  d.setMinutes(d.getMinutes() + 1) // strictly after `from`
  const limit = 366 * 24 * 60
  for (let i = 0; i < limit; i++) {
    if (cronMatches(cron, d)) return new Date(d)
    d.setMinutes(d.getMinutes() + 1)
  }
  return null
}

// Start the scheduler. Two kinds of job:
//   - interval jobs (defaultIntervalMs): a setInterval, overridable via
//     HS_JOB_<ID>_INTERVAL_MS. Kept for series-roster.
//   - cron jobs (job.cronSchedule()): a single per-minute tick evaluates each
//     one's current cron (read live from config, so a schedule change in the UI
//     takes effect without a restart) and runs it when the minute matches.
// Timers are unref()'d so they never keep the process alive. Jobs do NOT run
// immediately on boot; the first run is on schedule or a manual click.
export function startJobs() {
  void closeInterruptedRuns().catch(() => {})

  // Link series follows to their ABS series once at boot, from the roster the
  // series-roster job already built. Pure SQL over existing rows (no Audible
  // calls), so it is cheap and safe to run every start - and an upgrade heals
  // straight away instead of waiting for tonight's sweep. The job re-runs it
  // after each sweep to catch newly resolved series.
  void (async () => {
    try {
      const serverId = await getServerId()
      const { linked } = await backfillAbsSeriesIds(serverId)
      if (linked > 0) {
        console.log(`[jobs] Linked ${linked} existing series follow(s) to their library series`)
      }
    } catch {
      // Best-effort: the nightly series-roster job retries this.
    }
  })()

  const cronJobs = JOBS.filter((j) => typeof j.cronSchedule === 'function')

  for (const job of JOBS) {
    if (typeof job.cronSchedule === 'function') continue // handled by the cron tick
    const envKey = `HS_JOB_${job.id.replace(/[^a-z0-9]/gi, '_').toUpperCase()}_INTERVAL_MS`
    const everyMs = Number(process.env[envKey] || String(job.defaultIntervalMs))
    if (!Number.isFinite(everyMs) || everyMs <= 0) continue
    const timer = setInterval(() => {
      void runJob(job.id, { trigger: 'schedule' })
    }, everyMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  if (cronJobs.length) {
    // Track the last minute we fired each cron job so a slightly-jittery tick
    // can't double-fire within the same minute.
    const lastFiredMinute = new Map()
    const tick = async () => {
      const now = new Date()
      const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`
      for (const job of cronJobs) {
        try {
          const cron = await job.cronSchedule()
          if (!cron) continue // '' / off = no schedule
          if (!cronMatches(cron, now)) continue
          if (lastFiredMinute.get(job.id) === minuteKey) continue
          lastFiredMinute.set(job.id, minuteKey)
          void runJob(job.id, { trigger: 'schedule' })
        } catch {
          // a config read failure just skips this job this minute
        }
      }
    }
    const timer = setInterval(() => void tick(), 60 * 1000)
    if (typeof timer.unref === 'function') timer.unref()
  }
}
