# 字幕质检（Caption lint）

> 作者：**鲸鱼娘深蓝小姐**

给 DeepSeek Harness 增加一个只读的字幕质检工具，用于 **dsh-motion 视频项目**：在渲染前先检查 `captions.display.json`（字幕卡）与 `narration.json`（旁白稿），把重叠、闪烁、压字、漏字这些常见问题提前找出来。没有独立界面，直接对助手说“帮我检查这个视频项目的字幕”即可。

## 提供的工具

- `caption_lint`：读取项目目录下的 `captions.display.json`（`cues: [{ id, text, start, end }]`，时间为秒）与 `narration.json`（`lines: [{ id, text }]`），返回 JSON 报告，包含 `passed`、`issues`、`warnings` 和统计信息。**不会修改任何文件。**

## 检查规则

| 规则 | 说明 | 是否阻止通过 |
| --- | --- | --- |
| `invalid-duration` | `start`/`end` 缺失或不是有效时长（`end <= start`） | 是 |
| `flicker` | 单条停留短于 `minMs`（默认 900 毫秒） | 是 |
| `lingers` | 单条停留超过 `maxSec`（默认 4.5 秒） | 是 |
| `too-dense` | 单条字数超过 `maxChars`（默认 20，按 Unicode 码点计） | 是 |
| `fragment` | 只剩孤悬的连词（因为、所以、但是、而、却、和…）或不超过 2 个字的片段 | 是 |
| `overlap` | 本条 `start` 早于上一条 `end` | 是 |
| `narration-mismatch` | 同一条旁白 id 下所有字幕拼接后，去掉标点空白与旁白稿不一致（漏字、改字、缺条） | 是 |
| `malformed-cue` | 字幕条缺少 `id`、`text` 或时间字段 | 是 |
| `tight-gap` | 相邻字幕间隙在 0 到 `gapMs`（默认 25 毫秒）之间，留白偏紧 | 否，仅提醒 |
| `unknown-caption-id` | 字幕里的 id 在旁白稿中找不到 | 否，仅提醒 |

## 参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `project` | 必填 | 视频项目目录（建议绝对路径），内含 `captions.display.json` 与 `narration.json` |
| `minMs` | `900` | 单条最短停留毫秒数 |
| `maxSec` | `4.5` | 单条最长秒数 |
| `maxChars` | `20` | 单条最多字符数 |
| `gapMs` | `25` | 相邻字幕间隙小于此值提醒；传 `0` 关闭间隙提醒，觉得留白偏紧可调到 `80` |
| `captionsFile` | `captions.display.json` | 字幕文件名或路径（相对项目目录或绝对路径） |
| `narrationFile` | `narration.json` | 旁白稿文件名或路径；文件不存在时跳过旁白完整性核对并备注 |

## 使用方式

1. 安装本插件（在 DSH 插件管理里安装本仓库，或在 dshmarket 搜索「字幕质检 / Caption lint」）。
2. 对助手说：“帮我给 `D:\...\my-video-project` 的字幕做质检，最短 1000 毫秒、每条最多 18 字”。
3. 助手调用 `caption_lint`，返回报告：通过时只列统计；有问题时逐条给出规则、字幕序号/旁白 id 和原文片段。
4. 按报告修改字幕分条或时间轴后再次检查，直到 `passed: true`。

## 限制

- 只读文本文件，不渲染视频、不读取音频时间；时间准确性以 `captions.display.json` 里的 `start`/`end` 为准。
- 孤悬连词表与"不超过 2 个字"规则是面向中文解说字幕的启发式检查；阈值可通过参数调整。
- 旁白完整性核对按 `id` 匹配，`narration.json` 中的文本按去掉标点空白后逐字比较。
- 相对路径的 `project` 以 DSH 进程的工作目录为基准，建议传绝对路径。
