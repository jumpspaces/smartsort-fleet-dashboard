import { describe, expect, it } from 'vitest'
import { filterLines, readLine, readLog } from '../lib/logs.ts'
import { findable } from '../pages/Logs.tsx'

describe('reading a till log', () => {
  it('tells routine requests from the lines worth reading', () => {
    expect(readLine('2026-11-26T10:00:00.000Z out <-- GET /api/products', 1)).toMatchObject({ routine: true, problem: false, stream: 'out' })
    expect(readLine('2026-11-26T10:00:00.000Z out --> GET /api/products 200 3ms', 2)).toMatchObject({ routine: true, problem: false })
    // Slow or failed requests are not routine; a 500 is a problem, a 404 is not.
    expect(readLine('--> GET /api/reports 200 4200ms', 3)).toMatchObject({ routine: false, problem: false })
    expect(readLine('--> POST /api/sales 500 12ms', 4)).toMatchObject({ routine: false, problem: true })
    expect(readLine('--> GET /api/kitchen 404 1ms', 5)).toMatchObject({ routine: false, problem: false })
    expect(readLine('2026-11-26T10:00:00.000Z err [push] nothing to say', 6)).toMatchObject({ problem: true, stream: 'err' })
    expect(readLine('[shell 2026-10-15T13:29:41.415Z] startup failed: database locked', 7)).toMatchObject({
      problem: true,
      stream: 'app',
      at: '2026-10-15T13:29:41.415Z',
    })
    expect(readLine('✅ Migrations applied.', 8)).toMatchObject({ problem: false, routine: false, at: null })
  })

  it('filters to events, problems or a search, numbering lines as in the file', () => {
    const lines = readLog('<-- GET /a\n--> GET /a 200 1ms\nApplying migrations…\n[backup] failed: ENOSPC\n')
    expect(lines).toHaveLength(4)
    expect(filterLines(lines, 'all', '').map((l) => l.n)).toEqual([1, 2, 3, 4])
    expect(filterLines(lines, 'events', '').map((l) => l.n)).toEqual([3, 4])
    expect(filterLines(lines, 'problems', '').map((l) => l.n)).toEqual([4])
    expect(filterLines(lines, 'all', 'MIGRATIONS').map((l) => l.n)).toEqual([3])
  })
})

describe('findable', () => {
  it('turns quoted evidence into text that matches the file as written', () => {
    expect(findable('[2026-11-26T10:00:06.000Z] (stderr) [pulldown] apply failed: duplicate key × 12')).toBe('[pulldown] apply failed: duplicate key')
    expect(findable('2026-11-26T10:00:06.000Z err printer not found')).toBe('printer not found')
    expect(findable('[after 2026-10-15T13:29:41.415Z] [pglite] indexes rebuilt (seen 30 times in all, last x)')).toBe('[pglite] indexes rebuilt')
  })
})
