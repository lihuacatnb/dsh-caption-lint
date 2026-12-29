// Smoke test for dsh-caption-lint. Run with Node (or Electron with ELECTRON_RUN_AS_NODE=1):
//   node publish/dsh-caption-lint/test/smoke.mjs
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, inject, name, lintCaptions } from '../index.js'

const here = dirname(fileURLToPath(import.meta.url))
const workspace = join(here, '..', '..', '..')
const realProject = join(workspace, 'dsh-motion-projects', 'kun-wei-di')

function assert(cond, message) {
  if (!cond) throw new Error('ASSERT FAILED: ' + message)
}

assert(name === 'dsh-caption-lint', 'exported name')
assert(Array.isArray(inject) && inject.includes('tools'), 'inject tools')

// 1. Tool registration + real project passes.
const registered = []
apply({ tools: { register: (t) => registered.push(t) } })
assert(registered.length === 1, 'registers one tool')
const tool = registered[0]
assert(tool.name === 'caption_lint', 'tool name')
for (const key of ['description', 'parameters', 'output', 'execute']) assert(tool[key], 'tool has ' + key)
const real = await tool.execute({ project: realProject })
assert(real.passed === true, 'real project passes: ' + JSON.stringify(real.issues))
assert(real.cues === 100 && real.maxCardChars === 18, 'real project stats')
assert(real.minCardSec > 1 && real.maxCardSec < 3.5, 'real project durations')
const realText = tool.output.render({}, real)[0].text
assert(realText.includes('完成') || realText.includes('通过'), 'render passes text')
console.log('real project:', realText.split('\n')[0])

// 2. Custom thresholds: real project fails when minMs is raised.
const strict = await lintCaptions({ project: realProject, minMs: 2000 })
assert(strict.passed === false && strict.issues.some((i) => i.rule === 'flicker'), 'flicker triggers with strict minMs')

// 3. Broken fixture exercises every rule.
const dir = await mkdtemp(join(tmpdir(), 'caption-lint-'))
try {
  await writeFile(join(dir, 'narration.json'), JSON.stringify({ lines: [
    { id: 'p1', text: '第一句旁白，完整的话。' },
    { id: 'p2', text: '第二句旁白。' },
    { id: 'p3', text: '第三句完全没有字幕。' },
  ] }, null, 2))
  await writeFile(join(dir, 'captions.display.json'), JSON.stringify({ cues: [
    { id: 'p1', text: '第一句旁白，', start: 0, end: 0.4 },
    { id: 'p1', text: '完整的话。', start: 0.3, end: 3.5 },
    { id: 'p1', text: '因为', start: 3.6, end: 4.0 },
    { id: 'p1', text: '这是超过二十个字的一条非常非常长的字幕用来触发过密检查呀', start: 4.2, end: 8.9 },
    { id: 'p2', text: '第二句改字。', start: 9.0, end: 11.0 },
    { id: 'px', text: '多余字幕', start: 11.01, end: 12.01 },
    { id: 'p1', text: '坏时间', start: 12, end: 12 },
  ] }, null, 2))
  const report = await tool.execute({ project: dir })
  const badText = tool.output.render({}, report)[0].text
  const rules = new Set(report.issues.map((i) => i.rule))
  for (const expected of ['flicker', 'overlap', 'fragment', 'too-dense', 'lingers', 'narration-mismatch', 'invalid-duration']) {
    assert(rules.has(expected), 'expected rule ' + expected + '; got ' + [...rules].join(','))
  }
  assert(report.warnings.some((w) => w.rule === 'tight-gap'), 'tight-gap warning')
  assert(report.warnings.some((w) => w.rule === 'unknown-caption-id'), 'unknown-caption-id warning')
  assert(report.passed === false, 'broken fixture does not pass')
  console.log('broken fixture:', badTextSummary(report))
  console.log(badText)

  // 4. Missing narration is noted, not fatal.
  await rm(join(dir, 'narration.json'))
  const noNarr = await lintCaptions({ project: dir, minMs: 0, maxSec: 100, maxChars: 100, gapMs: 0 })
  assert(noNarr.narrationPath === null && noNarr.notes.length === 1, 'missing narration noted')
  assert(!noNarr.issues.some((i) => i.rule === 'narration-mismatch'), 'narration check skipped')
} finally {
  await rm(dir, { recursive: true, force: true })
}

// 5. Invalid arguments and missing files fail cleanly.
let threw = false
try { await tool.execute({}) } catch (err) { threw = err.name === 'ToolArgsError' && err.code === 'INVALID_ARGS' }
assert(threw, 'invalid args rejected with ToolArgsError')
threw = false
try { await lintCaptions({ project: join(workspace, 'no-such-project') }) } catch (err) { threw = /could not be read/.test(err.message) }
assert(threw, 'missing captions file rejected')

function badTextSummary(report) {
  return `issues=${report.issueCount} warnings=${report.warningCount} rules=${[...new Set(report.issues.map((i) => i.rule))].join(',')}`
}

console.log('SMOKE PASS')
