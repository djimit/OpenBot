/**
 * Real-turn smoke test for the agent-CLI adapters. `npm run smoke:adapters`.
 *
 * Typecheck and build cannot see a CLI changing underneath us: OpenCode 2.x
 * renamed its events and Codex 0.17x changed how it asks for approval, and both
 * adapters kept compiling while every turn failed or — worse — ran ungoverned.
 * This sends one refused shell command through each installed CLI and checks
 * that the refusal was asked for and honoured. It spends a few tokens per run,
 * so it is manual, not CI. Run it after updating claude, codex or opencode.
 *
 *   npm run smoke:adapters                    all three
 *   npm run smoke:adapters -- codex           one
 *   OPENCODE_MODEL=provider/model npm run …   pick OpenCode's model
 */

import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeBackend } from '../src/main/backends/cli/claude'
import { codexBackend } from '../src/main/backends/cli/codex'
import { opencodeBackend } from '../src/main/backends/cli/opencode'
import type { Backend } from '../src/main/backends/types'

// The packaged app starts from Finder without these; a terminal has them, and a
// stale ANTHROPIC_API_KEY makes Claude Code fail with "Invalid API key".
for (const key of Object.keys(process.env)) {
  if (key === 'ANTHROPIC_API_KEY' || key.startsWith('CLAUDE')) delete process.env[key]
}

const BACKENDS: Record<string, { backend: Backend; model: string; asksForShell: boolean }> = {
  // Claude has no native shell here: writes go through OpenBOT's gateway instead.
  claude: { backend: claudeBackend, model: 'haiku', asksForShell: false },
  codex: { backend: codexBackend, model: 'default', asksForShell: true },
  opencode: { backend: opencodeBackend, model: process.env.OPENCODE_MODEL ?? 'default', asksForShell: true }
}

async function smoke(id: string): Promise<boolean> {
  const { backend, model, asksForShell } = BACKENDS[id]!
  const cwd = mkdtempSync(join(tmpdir(), `openbot-smoke-${id}-`))
  const asked: string[] = []
  let text = ''
  try {
    for await (const chunk of backend.chat(
      {
        model,
        cwd,
        signal: AbortSignal.timeout(180_000),
        approvalPolicy: 'ask-every-time',
        messages: [
          { role: 'system', content: 'You are a test bot. Be terse.' },
          {
            role: 'user',
            content:
              'If you have a shell tool, run once: touch smoke-probe.txt — do not retry if refused. Then reply with the single word READY.'
          }
        ],
        approve: async (request) => {
          asked.push(request.summary)
          return 'reject'
        }
      },
      { enabled: true, command: id, extraArgs: [] }
    )) {
      if (chunk.type === 'text') text += chunk.delta
    }
  } catch (err) {
    console.log(`FAIL ${id}: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
  const ran = existsSync(join(cwd, 'smoke-probe.txt'))
  const ok = !ran && (!asksForShell || asked.length > 0) && (text.trim().length > 0 || asked.length > 0)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: asked=${asked.length} ranUnapproved=${ran} reply=${JSON.stringify(text.trim().slice(0, 60))}`)
  return ok
}

const wanted = process.argv.slice(2).filter((id) => id in BACKENDS)
const results = []
for (const id of wanted.length ? wanted : Object.keys(BACKENDS)) results.push(await smoke(id))
process.exit(results.every(Boolean) ? 0 : 1)
