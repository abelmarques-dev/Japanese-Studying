// Claude through the Claude subscription, the same way as the Chatroom app: each reply runs the Claude Code program once, headless
// (claude -p). It counts against the subscription's usage limits instead of costing money per token.
//
// Differences from Chatroom: replies stream (stream-json), conversations continue a Claude Code session (--session-id, then --resume),
// and Claude gets this app's own tools (books, Anki) through a small MCP server (mcp/server.mjs), never its built-in file or shell tools.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { getSetting, setSetting } from './db.js'

export const MODEL = process.env.JPSTUDY_MODEL || 'claude-opus-5-5'
const TIMEOUT_MS = 10 * 60 * 1000
const MCP_SERVER = join(dirname(fileURLToPath(import.meta.url)), 'mcp', 'server.mjs')

export class ClaudeError extends Error {
  constructor(kind, message) {
    super(message)
    this.kind = kind
  }
}

/** The Claude Code program: JPSTUDY_CLAUDE_PATH if set, else the newest copy bundled with the VS Code extension, else `claude` on the PATH. */
export function findClaudeCode() {
  if (process.env.JPSTUDY_CLAUDE_PATH) return process.env.JPSTUDY_CLAUDE_PATH
  const extensions = join(homedir(), '.vscode', 'extensions')
  try {
    const found = readdirSync(extensions)
      .map((d) => ({ d, v: (d.match(/^anthropic\.claude-code-(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number) }))
      .filter((x) => x.v.length === 3)
      .map((x) => ({ ...x, exe: join(extensions, x.d, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude') }))
      .filter((x) => existsSync(x.exe))
      .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2])
    if (found.length) return found[0].exe
  } catch {
    // no VS Code extensions folder
  }
  const local = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude')
  if (existsSync(local)) return local
  return process.platform === 'win32' ? 'claude.exe' : 'claude'
}

// Claude Code runs in an empty folder of its own, so no project instructions or settings files are picked up.
// Its sessions are stored under ~/.claude/projects/<this folder>, which is what --resume reads.
const workDir = () => {
  const dir = join(tmpdir(), 'jpstudy-claude')
  mkdirSync(dir, { recursive: true })
  return dir
}

let apiBase = null
/** The address of this app's server, which the MCP server calls back into. Set once the server is listening. */
export const setApiBase = (url) => (apiBase = url)

function writeMcpConfig(dir, chatId) {
  // One file per reply: each carries the chat it belongs to (Anki proposals are shown in that chat).
  const file = join(dir, `mcp-${randomUUID()}.json`)
  const config = {
    mcpServers: {
      study: {
        command: process.execPath,
        args: [MCP_SERVER],
        // ELECTRON_RUN_AS_NODE makes the desktop app's own executable act as plain Node; plain Node ignores it.
        env: { JPSTUDY_API: apiBase ?? '', JPSTUDY_CHAT_ID: chatId != null ? String(chatId) : '', ELECTRON_RUN_AS_NODE: '1' },
      },
    },
  }
  writeFileSync(file, JSON.stringify(config), 'utf8')
  return file
}

function explain(text) {
  if (/usage limit|limit reached|rate limit|resets? (at|in)/i.test(text)) return new ClaudeError('limit', `Your Claude subscription's usage limit was reached: ${text.slice(0, 200)}`)
  if (/not logged in|log ?in|authenticat|\/login/i.test(text)) return new ClaudeError('login', 'Claude Code is not signed in to your Claude subscription. Open Claude Code once and sign in.')
  if (/no conversation found|session.*not found/i.test(text)) return new ClaudeError('no_session', text.slice(0, 200))
  return null
}

// ---------- The plan's usage limits ----------
// Every Claude Code request reports the subscription's current 5-hour session and weekly usage (a 'rate_limit_event'): kept here
// so the app can show them.
const LIMITS_KEY = 'claude.limits'
function saveLimits(info) {
  const w = info?.unifiedWindows ?? {}
  const pick = (x) => (x ? { utilization: x.utilization ?? null, resetsAt: x.resetsAt ?? null, status: x.status ?? null } : null)
  setSetting(LIMITS_KEY, JSON.stringify({ at: Date.now(), status: info?.status ?? null, session: pick(w.five_hour), week: pick(w.seven_day) }))
}
export const claudeLimits = () => {
  try {
    return JSON.parse(getSetting(LIMITS_KEY, 'null'))
  } catch {
    return null
  }
}
/** Refreshes the usage numbers with the smallest possible request (a one-word reply from the smallest model). */
export async function refreshLimits() {
  await runClaude({ system: 'Reply with one word.', prompt: 'ok', model: 'claude-haiku-5-5', effort: 'low', withTools: false })
  return claudeLimits()
}

/**
 * One request.
 * - A conversation reply: `sessionId` is the conversation's Claude Code session, `resume` says whether it already exists; Claude
 *   gets the app's tools (withTools). onEvent receives { type: 'text', text } as the reply is written and { type: 'tool', name, input }.
 * - A one-off job (e.g. grading): no sessionId (nothing is kept), withTools false, and a JSON `schema` the answer must follow
 *   (returned as `data`).
 * Resolves to { text, data, sessionId, tools, apiCost, ms }.
 */
export async function runClaude({
  system,
  prompt,
  sessionId = null,
  resume = false,
  chatId = null,
  model = MODEL,
  effort = 'medium',
  withTools = true,
  schema = null,
  images = [],
  onEvent = () => {},
  signal,
}) {
  const exe = findClaudeCode()
  const dir = workDir()
  const promptFile = join(dir, `system-${randomUUID()}.txt`)
  writeFileSync(promptFile, system, 'utf8')
  const mcpFile = withTools ? writeMcpConfig(dir, chatId) : null
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--model', model,
    '--effort', effort,
    '--system-prompt-file', promptFile,
    '--setting-sources', '',
    '--tools', '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    ...(withTools ? ['--mcp-config', mcpFile, '--allowedTools', 'mcp__study'] : []),
    ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
    // With pictures, the message goes in as JSON (pictures and text together) instead of plain text.
    ...(images.length ? ['--input-format', 'stream-json'] : []),
    ...(sessionId ? (resume ? ['--resume', sessionId] : ['--session-id', sessionId]) : ['--no-session-persistence']),
  ]
  // An API key in the environment would make Claude Code bill it instead of the subscription.
  const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
  delete env.ANTHROPIC_API_KEY
  delete env.ANTHROPIC_AUTH_TOKEN

  const started = Date.now()
  const tools = []
  let text = ''
  let result = null
  let stderr = ''
  let lastLines = ''

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(exe, args, { cwd: dir, env, windowsHide: true })
      const stop = (err) => {
        child.kill()
        reject(err)
      }
      const timer = setTimeout(() => stop(new ClaudeError('timeout', 'Claude took too long to answer. Try again.')), TIMEOUT_MS)
      const onAbort = () => stop(new ClaudeError('cancelled', 'Stopped.'))
      signal?.addEventListener('abort', onAbort, { once: true })

      let buffer = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        buffer += chunk
        let nl
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim()
          buffer = buffer.slice(nl + 1)
          if (!line) continue
          lastLines = (lastLines + '\n' + line).slice(-2000)
          let msg
          try {
            msg = JSON.parse(line)
          } catch {
            continue
          }
          handle(msg)
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (d) => (stderr += d))
      child.on('error', (err) => {
        clearTimeout(timer)
        reject(
          err.code === 'ENOENT'
            ? new ClaudeError('missing', 'Claude Code was not found. Install the Claude Code extension in VS Code, or set JPSTUDY_CLAUDE_PATH.')
            : new ClaudeError('request', `Claude Code could not start: ${err.message}`),
        )
      })
      child.on('close', () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve()
      })
      child.stdin.end(
        images.length
          ? JSON.stringify({
              type: 'user',
              message: {
                role: 'user',
                content: [...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })), { type: 'text', text: prompt }],
              },
            }) + '\n'
          : prompt,
        'utf8',
      )
    })
  } finally {
    rmSync(promptFile, { force: true })
    if (mcpFile) rmSync(mcpFile, { force: true })
  }

  function handle(msg) {
    if (msg.type === 'stream_event') {
      const ev = msg.event
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
        text += ev.delta.text
        onEvent({ type: 'text', text: ev.delta.text })
      } else if (ev?.type === 'content_block_start' && ev.content_block?.type === 'text' && text && !text.endsWith('\n\n')) {
        // A new block of text after a tool call: keep it apart from the text before it.
        text += '\n\n'
        onEvent({ type: 'text', text: '\n\n' })
      }
    } else if (msg.type === 'assistant') {
      for (const block of msg.message?.content ?? []) {
        if (block.type === 'tool_use') {
          const name = String(block.name).replace(/^mcp__study__/, '')
          // at: where in the reply's text the tool was used, so the window can show it there (between the paragraphs).
          tools.push({ name, input: block.input, at: text.length })
          onEvent({ type: 'tool', name, input: block.input, at: text.length })
        }
      }
    } else if (msg.type === 'rate_limit_event') {
      saveLimits(msg.rate_limit_info)
    } else if (msg.type === 'result') {
      result = msg
    }
  }

  if (!result) {
    const said = `${stderr}\n${lastLines}`.trim()
    throw explain(said) ?? new ClaudeError('request', `Claude Code failed: ${said.slice(0, 400) || 'no output'}`)
  }
  if (result.is_error || result.subtype !== 'success') {
    const said = typeof result.result === 'string' ? result.result : JSON.stringify(result.errors ?? result.subtype)
    throw explain(said) ?? new ClaudeError('request', `Claude Code failed (${result.subtype ?? 'error'}): ${said.slice(0, 400)}`)
  }
  if (schema && (result.structured_output === undefined || result.structured_output === null)) {
    throw new ClaudeError('request', `Claude did not give the expected structured answer. It said: ${String(result.result ?? '').slice(0, 400)}`)
  }
  return {
    // The streamed text is what was shown; the final result is only the last block, so prefer the stream.
    text: text.trim() || (typeof result.result === 'string' ? result.result : ''),
    // Positions are counted in the text as streamed; the stored text has its leading blank lines trimmed.
    tools: tools.map((t) => ({ ...t, at: Math.max(0, Math.min(t.at - (text.length - text.trimStart().length), text.trim().length)) })),
    data: schema ? result.structured_output : null,
    sessionId: result.session_id ?? sessionId,
    apiCost: typeof result.total_cost_usd === 'number' ? result.total_cost_usd : null,
    ms: Date.now() - started,
  }
}
