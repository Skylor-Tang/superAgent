#!/usr/bin/env node
/**
 * `workerCommand` as the executor runs it: one Ticket's turn in one process.
 *
 * The executor promises three facts through the environment and reads the turn's outcome off this process:
 *
 * | `DSH_SUPERAGENT_TICKET` | the Ticket id, for the report's provenance |
 * | `DSH_SUPERAGENT_DIR` | the Ticket's directory, reported for provenance |
 * | `INPUT` | the latest input text, which is what the person asked for |
 *
 * stdout becomes the report's summary and a non-zero exit marks the report `failed`, so this file writes nothing else to
 * stdout and puts every diagnostic on stderr. `DSH_SUPERAGENT_ROOT` names the checkout a ticket may work in; it defaults
 * to the process's own directory. The file tools stay under that root; `shell` is still a trusted command runner, not a
 * sandbox, so isolate the process with an OS account or container when that matters.
 */
import { llmConfigFromEnv } from '../src/app/assessor.ts'
import { runWorker } from '../src/worker/agent.ts'
import { openAiModel } from '../src/worker/openai.ts'

const input = process.env.INPUT ?? ''
const root = process.env.DSH_SUPERAGENT_ROOT || process.cwd()
const ticket = process.env.DSH_SUPERAGENT_TICKET
const config = llmConfigFromEnv()

if (!config) {
  console.error('worker-agent: 没有配置模型。请设置 SUPERAGENT_LLM_API_KEY（或 DEEPSEEK_API_KEY / OPENAI_API_KEY）。')
  process.exit(2)
}

try {
  const { summary, steps } = await runWorker({
    input, root, model: openAiModel(config), ...ticket ? { ticket } : {},
    onStep: step => { console.error(`worker-agent: ${step.tool} → ${step.result.split('\n')[0]}`) },
  })
  console.error(`worker-agent: done in ${steps} steps`)
  process.stdout.write(summary)
} catch (error) {
  console.error(`worker-agent: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
