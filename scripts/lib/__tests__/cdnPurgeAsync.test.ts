/**
 * Workflow contract (#3650, #3593): every cache purge a workflow runs passes
 * --async. Without it gcloud waits for the purge, then reads the URL map,
 * which needs compute.urlMaps.get. The pipeline identity lacks it, so the step
 * failed after the purge had completed.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'

interface Workflow {
  jobs?: Record<string, { steps?: { run?: string }[] }>
}

// gcloud in command position: at the start of a line or after a shell
// separator or keyword. A quoted command in a message is not one.
const PURGE =
  /(?:^|[;&|({]|\b(?:if|then|else|elif|do|while|until)\s|!\s)\s*(?:[A-Za-z_]\w*=\S*\s+)*(gcloud(?:\s+(?:alpha|beta|--?[\w-]+(?:=\S+)?))*\s+compute\s+url-maps\s+invalidate-cdn-cache\b[^;&|)]*)/g

const purgesIn = (run: string): string[] =>
  run
    .replace(/\s*\\\n\s*/g, ' ')
    .split('\n')
    .map(line => line.replace(/(^|\s)#.*$/, '').trim())
    .flatMap(line => [...line.matchAll(PURGE)].map(m => m[1]!.trim()))

const isAsync = (command: string): boolean => /\s--async(\s|$)/.test(command)

const DIR = path.join(process.cwd(), '.github/workflows')
const purges = fs
  .readdirSync(DIR)
  .filter(file => /\.ya?ml$/.test(file))
  .flatMap(file => {
    const wf = parse(fs.readFileSync(path.join(DIR, file), 'utf-8')) as Workflow
    return Object.values(wf.jobs ?? {})
      .flatMap(job => job.steps ?? [])
      .flatMap(step => purgesIn(step.run ?? ''))
      .map(command => ({ file, command }))
  })

describe('workflows: a cache purge does not wait (#3650, #3593)', () => {
  it('reads commands, not comments or messages', () => {
    const cmd = 'gcloud compute url-maps invalidate-cdn-cache m'
    expect(purgesIn(`${cmd} --path '/*'`)).toEqual([`${cmd} --path '/*'`])
    expect(purgesIn(`if ${cmd} \\\n     --async; then`)).toEqual([
      `${cmd} --async`,
    ])
    expect(purgesIn(`true && ${cmd}; echo --async`)).toEqual([cmd])
    expect(purgesIn(`${cmd} # --async`)).toEqual([cmd])
    expect(purgesIn(`  prod) ${cmd} ;;`)).toEqual([cmd])
    expect(purgesIn(`# ${cmd}`)).toEqual([])
    expect(purgesIn(`echo "${cmd}"`)).toEqual([])
    expect(purgesIn(`MESSAGE="Purge again: ${cmd}"`)).toEqual([])
  })

  it('finds each purge a workflow runs', () => {
    const counts: Record<string, number> = {}
    for (const { file } of purges) counts[file] = (counts[file] ?? 0) + 1
    expect(counts).toEqual({
      'data-pipeline.yml': 3,
      'distinguished-promotion.yml': 1,
      'location-rewrite.yml': 2,
      'street-rewrite.yml': 2,
    })
  })

  it('passes --async on every one', () => {
    expect(purges.filter(p => !isAsync(p.command))).toEqual([])
  })
})
