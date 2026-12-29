/**
 * 字幕质检 —— dsh-motion 视频项目的字幕时间轴与可读性预检（只读）。
 *
 * 作者：鲸鱼娘深蓝小姐
 * 检查 captions.display.json（cues: id/text/start/end，单位秒）与 narration.json（lines: id/text），
 * 报告重叠、闪烁、停留过久、字数过密、孤悬连词片段，以及旁白漏字或改字。
 */
import { access, readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'

export const name = 'dsh-caption-lint'
export const inject = ['tools']

const DEFAULTS = { minMs: 900, maxSec: 4.5, maxChars: 20, gapMs: 25 }
const DANGLING = new Set([
  '因为', '所以', '但是', '可是', '而且', '以及', '或者', '然后', '接着', '然而',
  '并且', '不过', '如果', '虽然', '于是', '而', '却', '和', '与', '或',
])
const STRIP = /[，。；：？！、“”‘’《》〈〉（）…—·,.!?;:"'()\s-]/g
const TRAILING = /[，。；：？！、“”‘’》〈〉）…—·,.!?;:"'()\s-]+$/u

function speechOnly(text) {
  return String(text).replace(STRIP, '')
}

function charCount(text) {
  return Array.from(String(text)).length
}

function preview(text, max = 24) {
  const s = String(text)
  return charCount(s) > max ? Array.from(s).slice(0, max).join('') + '…' : s
}

function invalidArguments(violations) {
  const error = new Error(`invalid arguments: ${violations.join('; ')}`)
  error.name = 'ToolArgsError'
  error.code = 'INVALID_ARGS'
  return error
}

function validateArgs(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return ['arguments must be an object']
  const violations = []
  if (typeof args.project !== 'string' || args.project.trim() === '') violations.push('project must be a non-empty string')
  for (const key of ['minMs', 'maxChars', 'gapMs']) {
    if (args[key] !== undefined && (!Number.isInteger(args[key]) || args[key] < 0)) {
      violations.push(`${key} must be a non-negative integer`)
    }
  }
  if (args.maxSec !== undefined && (typeof args.maxSec !== 'number' || !Number.isFinite(args.maxSec) || args.maxSec <= 0)) {
    violations.push('maxSec must be a positive number')
  }
  for (const key of ['captionsFile', 'narrationFile']) {
    if (args[key] !== undefined && (typeof args[key] !== 'string' || args[key].trim() === '')) {
      violations.push(`${key} must be a non-empty string when provided`)
    }
  }
  return violations
}

async function readJson(file, label) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    throw new Error(`${label} could not be read at ${file}: ${error?.code || error?.message || error}`)
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (error) {
    throw new Error(`${label} is not valid JSON at ${file}: ${error.message}`)
  }
}

function resolveIn(root, file) {
  return isAbsolute(file) ? resolve(file) : resolve(root, file)
}

/**
 * 只读检查一个字幕项目，返回结构化报告。
 * @param {object} options
 */
export async function lintCaptions(options) {
  const project = options.project
  const root = resolve(project)
  const captionsPath = resolveIn(root, options.captionsFile || 'captions.display.json')
  const narrationPath = resolveIn(root, options.narrationFile || 'narration.json')
  const minMs = options.minMs ?? DEFAULTS.minMs
  const maxSec = options.maxSec ?? DEFAULTS.maxSec
  const maxChars = options.maxChars ?? DEFAULTS.maxChars
  const gapMs = options.gapMs ?? DEFAULTS.gapMs

  const issues = []
  const warnings = []
  const notes = []

  const captionsDoc = await readJson(captionsPath, 'captions file')
  const rawCues = captionsDoc && Array.isArray(captionsDoc.cues) ? captionsDoc.cues : null
  if (!rawCues) throw new Error(`captions file has no cues array: ${captionsPath}`)

  /** @type {Array<{ index: number, id: string | null, text: string, start: number, end: number, valid: boolean }>} */
  const cues = []
  rawCues.forEach((raw, i) => {
    const index = i + 1
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push({ rule: 'malformed-cue', cue: index, message: `字幕 #${index} 不是对象` })
      return
    }
    const id = raw.id === undefined || raw.id === null ? null : String(raw.id)
    const text = typeof raw.text === 'string' ? raw.text : null
    const start = raw.start
    const end = raw.end
    const problems = []
    if (id === null) problems.push('缺少 id')
    if (text === null) problems.push('缺少 text 字符串')
    if (typeof start !== 'number' || !Number.isFinite(start)) problems.push('start 不是数字')
    if (typeof end !== 'number' || !Number.isFinite(end)) problems.push('end 不是数字')
    if (problems.length > 0) {
      issues.push({ rule: 'malformed-cue', cue: index, ...(id !== null ? { id } : {}), message: `字幕 #${index} 格式有误：${problems.join('、')}` })
      return
    }
    cues.push({ index, id, text, start, end, valid: true })
  })

  let narrationLines = null
  let narrationExists = true
  try {
    await access(narrationPath)
  } catch {
    narrationExists = false
  }
  if (!narrationExists) {
    notes.push(`未找到旁白稿 ${narrationPath}，已跳过旁白完整性核对。`)
  } else {
    const narrationDoc = await readJson(narrationPath, 'narration file')
    if (!narrationDoc || !Array.isArray(narrationDoc.lines)) {
      throw new Error(`narration file has no lines array: ${narrationPath}`)
    }
    narrationLines = narrationDoc.lines
  }

  // Per-cue timing and readability checks (in listed order).
  let previousEnd = null
  for (const cue of cues) {
    const duration = cue.end - cue.start
    const durationMs = Math.round(duration * 1000)
    if (!(duration > 0)) {
      issues.push({ rule: 'invalid-duration', cue: cue.index, id: cue.id, message: `字幕 #${cue.index} 时长无效（${duration.toFixed(3)}s）：${preview(cue.text)}` })
    } else {
      if (duration * 1000 < minMs) {
        issues.push({ rule: 'flicker', cue: cue.index, id: cue.id, message: `字幕 #${cue.index} 仅停留 ${durationMs}ms（低于 ${minMs}ms）：${preview(cue.text)}` })
      }
      if (duration > maxSec) {
        issues.push({ rule: 'lingers', cue: cue.index, id: cue.id, message: `字幕 #${cue.index} 停留 ${duration.toFixed(3)}s（超过 ${maxSec}s）：${preview(cue.text)}` })
      }
    }
    const chars = charCount(cue.text)
    if (chars > maxChars) {
      issues.push({ rule: 'too-dense', cue: cue.index, id: cue.id, message: `字幕 #${cue.index} 有 ${chars} 字（超过 ${maxChars} 字）：${preview(cue.text)}` })
    }
    const core = cue.text.trim().replace(TRAILING, '')
    if (core.length === 0 || charCount(core) <= 2 || DANGLING.has(core)) {
      issues.push({ rule: 'fragment', cue: cue.index, id: cue.id, message: `字幕 #${cue.index} 是孤悬连词或过短片段：${preview(cue.text)}` })
    }
    if (previousEnd !== null) {
      const gap = cue.start - previousEnd
      if (gap < -1e-6) {
        issues.push({ rule: 'overlap', cue: cue.index, id: cue.id, message: `字幕 #${cue.index} 与上一条重叠 ${Math.round(-gap * 1000)}ms` })
      } else if (gapMs > 0 && gap * 1000 < gapMs) {
        warnings.push({ rule: 'tight-gap', cue: cue.index, id: cue.id, message: `字幕 #${cue.index} 与上一条间隙仅 ${Math.round(gap * 1000)}ms（提醒阈值 ${gapMs}ms）` })
      }
    }
    previousEnd = cue.end
  }

  // Narration completeness: captions sharing a narration id must reproduce its text.
  if (narrationLines) {
    const byId = new Map()
    for (const cue of cues) {
      if (!byId.has(cue.id)) byId.set(cue.id, [])
      byId.get(cue.id).push(cue.text)
    }
    const narrationIds = new Set()
    for (const line of narrationLines) {
      if (line === null || typeof line !== 'object' || line.id === undefined || line.id === null) {
        notes.push('旁白稿中有条目缺少 id，已跳过该条的完整性核对。')
        continue
      }
      const id = String(line.id)
      narrationIds.add(id)
      const spokenCaption = speechOnly((byId.get(id) || []).join(''))
      const spokenNarration = speechOnly(typeof line.text === 'string' ? line.text : '')
      if (spokenCaption !== spokenNarration) {
        const snippet = typeof line.text === 'string' ? preview(line.text) : ''
        const missing = byId.has(id) ? '' : '（没有任何字幕对应此旁白 id）'
        issues.push({
          rule: 'narration-mismatch',
          id,
          message: `旁白 ${id} 的字幕与旁白稿不一致${missing}：字幕 ${spokenCaption.length} 字 / 旁白 ${spokenNarration.length} 字 —— ${snippet}`,
        })
      }
    }
    for (const [id, texts] of byId) {
      if (!narrationIds.has(id)) {
        warnings.push({ rule: 'unknown-caption-id', id, message: `字幕 id ${id} 在旁白稿中找不到：${preview(texts.join(''))}` })
      }
    }
  }

  const durations = cues.filter((c) => c.end > c.start).map((c) => c.end - c.start)
  const ends = cues.map((c) => c.end).filter((n) => Number.isFinite(n))
  const report = {
    passed: issues.length === 0,
    project: root,
    captionsPath,
    narrationPath: narrationLines ? narrationPath : null,
    cues: rawCues.length,
    durationSec: ends.length ? round3(Math.max(...ends)) : 0,
    minCardSec: durations.length ? round3(Math.min(...durations)) : null,
    maxCardSec: durations.length ? round3(Math.max(...durations)) : null,
    maxCardChars: cues.length ? Math.max(...cues.map((c) => charCount(c.text))) : 0,
    options: { minMs, maxSec, maxChars, gapMs },
    issueCount: issues.length,
    warningCount: warnings.length,
    issues,
    warnings,
    notes,
  }
  return report
}

function round3(n) {
  return Math.round(n * 1000) / 1000
}

function renderReport(value) {
  const verdict = value.passed ? '通过' : '未通过'
  const lines = [
    `字幕质检${verdict} · ${value.cues} 条字幕 · ${value.durationSec}s · 最短 ${value.minCardSec ?? '-'}s / 最长 ${value.maxCardSec ?? '-'}s · 最多 ${value.maxCardChars} 字 · 问题 ${value.issueCount} · 提醒 ${value.warningCount}`,
  ]
  if (value.issues.length > 0) {
    lines.push(`问题（${value.issues.length}）：`)
    for (const item of value.issues.slice(0, 50)) lines.push(`- [${item.rule}] ${item.message}`)
    if (value.issues.length > 50) lines.push(`- …还有 ${value.issues.length - 50} 项，见 issues`)
  }
  if (value.warnings.length > 0) {
    lines.push(`提醒（${value.warnings.length}，不影响通过）：`)
    for (const item of value.warnings.slice(0, 20)) lines.push(`- [${item.rule}] ${item.message}`)
    if (value.warnings.length > 20) lines.push(`- …还有 ${value.warnings.length - 20} 项，见 warnings`)
  }
  for (const note of value.notes) lines.push(`备注：${note}`)
  return lines.join('\n')
}

const parameters = {
  type: 'object',
  properties: {
    project: {
      type: 'string',
      description: '视频项目目录（建议绝对路径），内含 captions.display.json 与 narration.json',
    },
    minMs: {
      type: 'integer',
      description: '单条字幕最短停留毫秒数，低于此值记为 flicker；默认 900',
    },
    maxSec: {
      type: 'number',
      description: '单条字幕最长秒数，超过记为 lingers；默认 4.5',
    },
    maxChars: {
      type: 'integer',
      description: '单条字幕最多字符数（按 Unicode 码点计），超过记为 too-dense；默认 20',
    },
    gapMs: {
      type: 'integer',
      description: '相邻字幕间隙小于此毫秒数时给出 tight-gap 提醒（不影响 passed）；默认 25，传 0 关闭',
    },
    captionsFile: {
      type: 'string',
      description: '字幕文件名或路径（相对项目目录或绝对路径）；默认 captions.display.json',
    },
    narrationFile: {
      type: 'string',
      description: '旁白稿文件名或路径（相对项目目录或绝对路径）；默认 narration.json，不存在时跳过旁白完整性核对',
    },
  },
  required: ['project'],
  additionalProperties: false,
}

export function apply(ctx) {
  const captionLintTool = {
    name: 'caption_lint',
    description: '只读检查 dsh-motion 视频项目的字幕：读取 captions.display.json（cues: id/text/start/end，时间为秒）与 narration.json（lines: id/text），报告时间重叠、间隙偏紧、停留过短（闪烁）、停留过久、单条字数过密、孤悬连词或过短片段，并核对同一条旁白下的字幕是否完整还原旁白稿（漏字、改字、缺条）。返回 JSON 报告（passed、issueCount、warningCount、issues、warnings、统计信息），不修改任何文件。',
    parameters,
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: renderReport(value) }],
    },
    isConcurrencySafe: () => true,
    timeoutMs: 60 * 1000,
    async execute(args) {
      const violations = validateArgs(args)
      if (violations.length > 0) throw invalidArguments(violations)
      return await lintCaptions({
        project: args.project.trim(),
        captionsFile: args.captionsFile?.trim() || 'captions.display.json',
        narrationFile: args.narrationFile?.trim() || 'narration.json',
        minMs: args.minMs ?? DEFAULTS.minMs,
        maxSec: args.maxSec ?? DEFAULTS.maxSec,
        maxChars: args.maxChars ?? DEFAULTS.maxChars,
        gapMs: args.gapMs ?? DEFAULTS.gapMs,
      })
    },
  }
  ctx.tools.register(captionLintTool)
}
