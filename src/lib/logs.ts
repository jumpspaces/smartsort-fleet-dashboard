/**
 * Reading a till's server log in the console: which lines are routine request
 * chatter, which are worth a look. The same rules the cloud digests a log by
 * before the assistant reads it (server/src/lib/log-digest.ts) — kept short
 * and blunt on both sides, so "Problems only" here shows what the assistant
 * was shown as problems.
 */

export interface ViewLine {
  /** 1-based, in the file. */
  n: number
  text: string
  at: string | null
  stream: 'out' | 'err' | 'app' | null
  /** A request coming or going that went fine: hidden unless asked for. */
  routine: boolean
  problem: boolean
}

const STAMPED = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (out|err|app) ?(.*)$/
const OLD_SHELL = /^\[shell (\d{4}-\d{2}-\d{2}T[\d:.]+Z)\] ?(.*)$/
const REQUEST_IN = /^<-- [A-Z]+ \S+/
const REQUEST_OUT = /^--> [A-Z]+ \S+ (\d{3}) (\d+(?:\.\d+)?)(ms|s)\b/
const SLOW_MS = 3000
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g

export const PROBLEM =
  /\b(error|errors|fail|failed|failing|failure|fatal|panic|exception|unhandled|uncaught|refused|denied|timeout|timed out|econn\w*|enoent|enospc|eacces|eperm|crash\w*|corrupt\w*|cannot|could not|couldn't|unable|warn|warning|rejected|quarantin\w*|stuck|abort\w*|killed|sigkill|out of memory)\b/i

export function readLine(raw: string, n: number): ViewLine {
  const line = raw.replace(ANSI, '').replace(/\r$/, '')
  let at: string | null = null
  let stream: ViewLine['stream'] = null
  let text = line
  const s = STAMPED.exec(line)
  const o = s ? null : OLD_SHELL.exec(line)
  if (s) {
    at = s[1]!
    stream = s[2] as ViewLine['stream']
    text = s[3]!
  } else if (o) {
    at = o[1]!
    stream = 'app'
    text = o[2]!
  }
  const out = REQUEST_OUT.exec(text)
  const routine =
    REQUEST_IN.test(text) || (!!out && Number(out[1]) < 400 && Number(out[2]) * (out[3] === 's' ? 1000 : 1) < SLOW_MS)
  const failedRequest = !!out && Number(out[1]) >= 500
  const problem = !routine && (stream === 'err' || failedRequest || (!out && PROBLEM.test(text)))
  return { n, text: line, at, stream, routine, problem }
}

export function readLog(text: string): ViewLine[] {
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines.map((l, i) => readLine(l, i + 1))
}

export type LineFilter = 'all' | 'events' | 'problems'

/** The lines to show: everything, everything but routine requests, or problems only — then the search. */
export function filterLines(lines: ViewLine[], filter: LineFilter, q: string): ViewLine[] {
  const needle = q.trim().toLowerCase()
  return lines.filter(
    (l) =>
      (filter === 'all' || (filter === 'events' ? !l.routine : l.problem)) &&
      (!needle || l.text.toLowerCase().includes(needle)),
  )
}

export const VERDICT: Record<'healthy' | 'minor' | 'needs_attention' | 'urgent', { label: string; tone: 'healthy' | 'attention' | 'offline' }> = {
  healthy: { label: 'Looks healthy', tone: 'healthy' },
  minor: { label: 'Minor', tone: 'healthy' },
  needs_attention: { label: 'Needs attention', tone: 'attention' },
  urgent: { label: 'Urgent', tone: 'offline' },
}
