import { useEffect, useMemo, useState } from 'react'
import * as api from '../api/endpoints.ts'
import type { Device, LogRead, TillLog, TillLogSummary } from '../api/types.ts'
import { ActionError } from '../components/forms.tsx'
import { Card, Empty, Loadable, PageHeader, Search, Segmented, When } from '../components/ui.tsx'
import { useAssistantOn, useCommandCatalogue, useDeviceCommands, useTillLog, useTillLogs } from '../data.ts'
import { COMMAND_STATE, isOpen, supportedCommands } from '../lib/commands.ts'
import { saveFile } from '../lib/csv.ts'
import { bytes, count, plural } from '../lib/format.ts'
import { filterLines, readLog, VERDICT, type LineFilter } from '../lib/logs.ts'
import { invalidate, useAction } from '../lib/query.ts'
import { href, logHref, shopHref, tillHref } from '../lib/router.ts'
import { useSession } from '../lib/session.tsx'

/**
 * Till logs: the server log a till sends up when someone asks for it — read
 * here, downloaded, or handed to the assistant to say what is wrong.
 *
 * A till on a current build sends the whole file (`logs.upload`); an older one
 * only its last lines (`logs.collect`), kept the same way so both read alike.
 */

const whoOf = (l: Pick<TillLogSummary, 'terminalCode' | 'machineName' | 'deviceId'>) =>
  l.terminalCode ?? l.machineName ?? l.deviceId.slice(0, 8)

const LOG_COMMANDS = new Set(['logs.upload', 'logs.collect'])

/* ------------------------------------------------------ on a till's page -- */

export function TillLogsCard({ d }: { d: Device }) {
  const { client, canAct } = useSession()
  const logs = useTillLogs(d.deviceId, 15_000)
  const commands = useDeviceCommands(d.deviceId)
  const catalogue = useCommandCatalogue()
  const supported = supportedCommands(d, catalogue.data ?? [])
  const full = supported.has('logs.upload')
  const asking = (commands.data ?? []).filter((c) => LOG_COMMANDS.has(c.command))
  const waiting = asking.find(isOpen)
  const last = asking[0]
  const ask = useAction(async () => {
    await api.issueCommand(client, d.deviceId, full ? 'logs.upload' : 'logs.collect', full ? {} : { payload: { lines: 2000 } })
    invalidate(`commands:${d.deviceId}`)
  })
  // The log lands as its command finishes: fetch the list again when one does.
  const finished = last && last.state === 'done' ? last.id : null
  useEffect(() => {
    if (finished) invalidate(`logs:${d.deviceId}`)
  }, [finished, d.deviceId])

  const blocked = !d.keyVerified || !!d.removedAt
  return (
    <Card
      title="Logs"
      sub="The till's server log, sent up when you ask for it."
      actions={
        canAct &&
        !blocked && (
          <button className="btn sm" disabled={ask.pending || !!waiting || !catalogue.data} onClick={() => void ask.run()}>
            {waiting ? 'Asked…' : ask.pending ? 'Asking…' : 'Get logs'}
          </button>
        )
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        <ActionError error={ask.error} />
        {blocked && <div className="small muted">Logs can be asked for once this till is linked to its shop.</div>}
        {waiting && (
          <div className="small sub">
            Asked <When iso={waiting.issuedAt} /> — {COMMAND_STATE[waiting.state].toLowerCase()}. They arrive at the till's next check-in.
          </div>
        )}
        {last && last.state === 'failed' && !waiting && (
          <div className="small" style={{ color: 'var(--bad)' }}>
            The last ask failed{last.error ? `: ${last.error}` : '.'}
          </div>
        )}
        {catalogue.data && !full && !blocked && (
          <div className="small muted">This till's app can only send its last lines. Update it to get the whole log.</div>
        )}
        <Loadable q={logs} rows={2}>
          {(list) =>
            list.length === 0 ? (
              <div className="small muted">No logs from this till yet.</div>
            ) : (
              <ul className="list" style={{ margin: '0 -16px -16px', borderTop: '1px solid var(--line)' }}>
                {list.slice(0, 5).map((l) => (
                  <LogRow key={l.id} l={l} />
                ))}
              </ul>
            )
          }
        </Loadable>
      </div>
    </Card>
  )
}

function LogRow({ l, showTill }: { l: TillLogSummary; showTill?: boolean }) {
  const lines = l.files.reduce((n, f) => n + f.lines, 0)
  return (
    <li>
      <div className="spread">
        <a href={logHref(l.id)} style={{ fontWeight: 550 }}>
          {showTill ? `${l.shopName ?? 'No shop'} · ${whoOf(l)}` : l.files.map((f) => f.name).join(' + ')}
        </a>
        <span className="small muted">
          <When iso={l.createdAt} />
        </span>
      </div>
      <div className="row small sub">
        {l.kind === 'tail' && <span className="tag">last lines only</span>}
        <span>
          {count(lines)} lines · {bytes(l.rawBytes)}
        </span>
        {l.requestedByLabel && <span>asked by {l.requestedByLabel}</span>}
        {l.appVersion && <span className="mono">{l.appVersion}</span>}
      </div>
    </li>
  )
}

/* ---------------------------------------------------------- the list page -- */

export function Logs() {
  const logs = useTillLogs()
  return (
    <div className="stack">
      <PageHeader title="Till logs" sub="Logs the tills have sent, newest first. Ask a till for its logs from its page; a help request brings them too." />
      <Card flush>
        <Loadable q={logs} rows={6}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="No logs yet">Open a till and press Get logs.</Empty>
            ) : (
              <ul className="list">
                {list.map((l) => (
                  <LogRow key={l.id} l={l} showTill />
                ))}
              </ul>
            )
          }
        </Loadable>
      </Card>
    </div>
  )
}

/* ----------------------------------------------------------- one log page -- */

export function LogPage({ id }: { id: string }) {
  const log = useTillLog(id)
  return (
    <Loadable q={log} rows={8}>
      {(l) => <LogView l={l} />}
    </Loadable>
  )
}

function LogView({ l }: { l: TillLog }) {
  const { client } = useSession()
  const [q, setQ] = useState('')
  const download = useAction(async () => {
    const file = await api.downloadTillLog(client, l.id)
    saveFile(file.filename, file.blob)
  })
  return (
    <div className="stack">
      <PageHeader
        back={{ href: tillHref(l.deviceId), label: whoOf(l) }}
        title={`Log from ${whoOf(l)}`}
        sub={
          <>
            {l.shopId ? <a href={shopHref(l.shopId)}>{l.shopName ?? 'Unnamed shop'}</a> : 'No shop'}
            {' · sent '}
            <When iso={l.createdAt} />
            {l.requestedByLabel && ` · asked by ${l.requestedByLabel}`}
            {l.appVersion && (
              <>
                {' · '}
                <span className="mono">{l.appVersion}</span>
              </>
            )}
          </>
        }
        actions={
          <>
            <a className="btn sm ghost" href={href('/logs')}>
              All logs
            </a>
            <button className="btn sm" disabled={download.pending} onClick={() => void download.run()}>
              {download.pending ? 'Downloading…' : 'Download'}
            </button>
          </>
        }
      />
      <ActionError error={download.error} />
      {l.kind === 'tail' && (
        <div className="notice info">Only the last lines: this till's app is too old to send its whole log. Update it to get the rest next time.</div>
      )}
      <AssistantRead l={l} onFind={setQ} />
      <Viewer l={l} q={q} setQ={setQ} />
    </div>
  )
}

/** The assistant's read: hidden when the fleet has no AI. Kept with the log, so asking again costs nothing. */
function AssistantRead({ l, onFind }: { l: TillLog; onFind: (q: string) => void }) {
  const on = useAssistantOn()
  const { client } = useSession()
  const [read, setRead] = useState<LogRead | null>(null)
  const get = useAction(async (fresh: boolean) => setRead(await api.readTillLog(client, l.id, fresh)))
  if (!on) return null
  const v = read ? VERDICT[read.content.verdict] : null
  return (
    <Card
      title="What's wrong?"
      sub="The assistant reads the log against the till's state now, and says what it finds."
      actions={
        <>
          <button className="btn sm primary" disabled={get.pending} onClick={() => void get.run(false)}>
            {get.pending ? 'Reading…' : read ? 'Show saved' : 'Ask the assistant'}
          </button>
          {read && (
            <button className="btn sm ghost" disabled={get.pending} onClick={() => void get.run(true)}>
              Read again
            </button>
          )}
        </>
      }
    >
      <ActionError error={get.error} />
      {!read ? (
        <div className="small muted">It takes a few seconds. The answer is kept with this log.</div>
      ) : (
        <div className="brief">
          <div className="row" style={{ gap: 8 }}>
            <span className={`dot ${v!.tone}`} aria-hidden="true" />
            <span className="small" style={{ fontWeight: 600 }}>
              {v!.label}
            </span>
          </div>
          <h3>{read.content.headline}</h3>
          {read.content.problems.length > 0 && (
            <ul className="log-findings">
              {read.content.problems.map((p, i) => (
                <li key={i}>
                  <div style={{ fontWeight: 600 }}>{p.title}</div>
                  <div>{p.meaning}</div>
                  <pre className="log-evidence">{p.evidence}</pre>
                  <button className="btn sm ghost" onClick={() => onFind(findable(p.evidence))}>
                    Find in log
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
            Likely cause
          </div>
          <p style={{ marginTop: 0 }}>{read.content.likelyCause}</p>
          {read.content.nextSteps.length > 0 && (
            <>
              <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>
                Suggested next steps
              </div>
              <ol>
                {read.content.nextSteps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </>
          )}
          <div className="small muted">
            Read <When iso={read.createdAt} />
            {read.cached && ' (saved copy)'}
          </div>
        </div>
      )}
    </Card>
  )
}

/**
 * A quoted line as something to search for: its first line, without the time
 * or the digest's "× 12" — the parts that won't match the file as written.
 */
export function findable(evidence: string): string {
  const first = evidence.split('\n').find((l) => l.trim()) ?? ''
  return first
    .replace(/^\s*\[(after )?[^\]]*\]\s*/, '')
    .replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z (out|err|app) /, '')
    .replace(/^\((stderr|desktop app)\)\s*/, '')
    .replace(/\s+(× \d+|\(seen \d+ times.*\))$/, '')
    .trim()
    .slice(0, 80)
}

const PAGE = 2000

function Viewer({ l, q, setQ }: { l: TillLog; q: string; setQ: (q: string) => void }) {
  const [file, setFile] = useState(l.files.length - 1) // the current log, last
  const [filter, setFilter] = useState<LineFilter>('events')
  const [shown, setShown] = useState(PAGE)
  const f = l.files[file] ?? l.files[0]
  const lines = useMemo(() => readLog(f?.text ?? ''), [f])
  const visible = useMemo(() => filterLines(lines, filter, q), [lines, filter, q])
  const problems = useMemo(() => lines.filter((x) => x.problem).length, [lines])
  // The assistant often quotes the previous log; say where a search does match.
  const elsewhere = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle || visible.length > 0) return null
    const i = l.files.findIndex((x, j) => j !== file && x.text.toLowerCase().includes(needle))
    return i < 0 ? null : i
  }, [q, visible.length, l.files, file])
  const fileLabel = (name: string) => (name === 'server.log.1' ? 'Previous log' : 'Current log')
  const start = Math.max(0, visible.length - shown)
  return (
    <Card
      title="The log"
      sub={
        f
          ? `${f.name}: ${plural(f.lines, 'line')}, ${bytes(f.bytes)}${f.truncated ? ' — the newest part only' : ''}. Newest at the bottom.`
          : undefined
      }
      flush
    >
      <div className="log-tools">
        {l.files.length > 1 && (
          <Segmented
            label="File"
            value={String(file)}
            options={l.files.map((x, i) => ({ value: String(i), label: fileLabel(x.name) }))}
            onChange={(v) => {
              setFile(Number(v))
              setShown(PAGE)
            }}
          />
        )}
        <Segmented
          label="Show"
          value={filter}
          options={[
            { value: 'events', label: 'Without routine requests' },
            { value: 'problems', label: 'Problems only', n: problems },
            { value: 'all', label: 'Everything' },
          ]}
          onChange={(v) => {
            setFilter(v)
            setShown(PAGE)
          }}
        />
        <Search value={q} onChange={setQ} placeholder="Find in this log" />
      </div>
      {visible.length === 0 ? (
        <Empty title={q ? 'Nothing matches in this file' : 'No lines to show'}>
          {elsewhere != null ? (
            <button
              className="btn sm"
              onClick={() => {
                setFile(elsewhere)
                setFilter('all')
                setShown(PAGE)
              }}
            >
              Found in the {fileLabel(l.files[elsewhere]!.name).toLowerCase()} — show it
            </button>
          ) : q ? (
            'Try fewer words, or show everything.'
          ) : filter === 'problems' ? (
            'No problem lines in this file.'
          ) : undefined}
        </Empty>
      ) : (
        <>
          {start > 0 && (
            <div className="log-more">
              <span className="small muted">
                {count(start)} earlier {start === 1 ? 'line' : 'lines'} not shown.
              </span>{' '}
              <button className="btn sm ghost" onClick={() => setShown(shown + PAGE)}>
                Show {count(Math.min(PAGE, start))} more
              </button>
            </div>
          )}
          <pre className="log-lines" aria-label={`${f?.name ?? 'log'} lines`}>
            {visible.slice(start).map((x) => (
              <div key={x.n} className={x.problem ? 'log-line problem' : 'log-line'}>
                <span className="log-n">{x.n}</span>
                {x.text}
              </div>
            ))}
          </pre>
        </>
      )}
    </Card>
  )
}
