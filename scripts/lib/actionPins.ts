/**
 * Scans workflows and composite actions for `uses:` references and reports
 * the ones that must be pinned to a commit SHA and are not (#2877, #2970).
 * Enforced by scripts/lib/__tests__/credentialActionPins.test.ts.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { isAlias, isMap, isScalar, isSeq, parseDocument } from 'yaml'
import type { Document } from 'yaml'

export interface SourceFile {
  /** Repo-relative path, forward slashes. */
  file: string
  text: string
}

export interface ActionUse {
  file: string
  /** Job id; `runs` for a composite action's steps. */
  job: string
  uses: string
  /** Trailing comment on the `uses:` line, without the `#`. */
  comment: string
  /** The job can mint an OIDC token, or a composite step's caller might. */
  oidc: boolean
}

const WORKFLOW_DIR = '.github/workflows'
const ACTIONS_DIR = '.github/actions'
const FIRST_PARTY = /^(actions|github)\//i
const SHA = /^[0-9a-f]{40}$/
const VERSION_COMMENT = /^\s*v\d+\.\d+\.\d+\s*$/

export const loadActionSources = (root = process.cwd()): SourceFile[] => {
  const read = (rel: string): SourceFile => ({
    file: rel,
    text: fs.readFileSync(path.join(root, rel), 'utf-8'),
  })
  const list = (rel: string, recursive: boolean): string[] =>
    fs.existsSync(path.join(root, rel))
      ? (fs.readdirSync(path.join(root, rel), { recursive }) as string[]).map(
          f => `${rel}/${f.split(path.sep).join('/')}`
        )
      : []
  return [
    ...list(WORKFLOW_DIR, false).filter(f => /\.ya?ml$/.test(f)),
    ...list(ACTIONS_DIR, true).filter(f => /\/action\.ya?ml$/.test(f)),
  ]
    .sort()
    .map(read)
}

/** Child node of a mapping, following a YAML alias. */
const child = (doc: Document, node: unknown, key: string): unknown => {
  const value = isMap(node) ? node.get(key, true) : undefined
  return isAlias(value) ? value.resolve(doc) : value
}

const entries = (doc: Document, node: unknown): [string, unknown][] =>
  isMap(node)
    ? node.items.map(p => {
        const key = String(isScalar(p.key) ? p.key.value : p.key)
        return [key, child(doc, node, key)]
      })
    : []

const items = (doc: Document, node: unknown): unknown[] =>
  isSeq(node) ? node.items.map(i => (isAlias(i) ? i.resolve(doc) : i)) : []

const grantsIdToken = (doc: Document, permissions: unknown): boolean =>
  isScalar(permissions)
    ? permissions.value === 'write-all'
    : String(child(doc, permissions, 'id-token') ?? '') === 'write'

interface Job {
  file: string
  job: string
  /** undefined: no block at job or workflow level. */
  oidc: boolean | undefined
  /** `uses:` scalars: the job's own, then each step's. */
  refs: { uses: string; comment: string }[]
}

const refOf = (doc: Document, node: unknown) => {
  const uses = child(doc, node, 'uses')
  return isScalar(uses)
    ? [{ uses: String(uses.value), comment: uses.comment ?? '' }]
    : []
}

const jobsOf = ({ file, text }: SourceFile): Job[] => {
  const doc = parseDocument(text)
  if (doc.errors.length > 0) throw new Error(`${file}: ${doc.errors[0]}`)
  const root = doc.contents
  // A `parallel:` group holds more steps, and groups nest.
  const stepRefs = (list: unknown): Job['refs'] =>
    items(doc, list).flatMap(s => [
      ...refOf(doc, s),
      ...stepRefs(child(doc, s, 'parallel')),
    ])

  if (file.startsWith(`${ACTIONS_DIR}/`)) {
    const runs = child(doc, root, 'runs')
    const image = String(child(doc, runs, 'image') ?? '')
    const refs = [
      ...stepRefs(child(doc, runs, 'steps')),
      // A Docker action's image runs like a `uses: docker://` step.
      ...(image.startsWith('docker://') ? [{ uses: image, comment: '' }] : []),
    ]
    return [{ file, job: 'runs', oidc: true, refs }]
  }
  const top = child(doc, root, 'permissions')
  return entries(doc, child(doc, root, 'jobs')).map(([job, node]) => {
    const permissions = child(doc, node, 'permissions') ?? top
    return {
      file,
      job,
      oidc:
        permissions === undefined ? undefined : grantsIdToken(doc, permissions),
      refs: [...refOf(doc, node), ...stepRefs(child(doc, node, 'steps'))],
    }
  })
}

export const scanActionUses = (files: SourceFile[]): ActionUse[] => {
  const jobs = files.flatMap(jobsOf)

  // A called workflow's job with no permissions block inherits the caller's.
  const inheriting = new Set<string>()
  for (let grew = true; grew;) {
    grew = false
    for (const j of jobs) {
      if (!(j.oidc ?? inheriting.has(j.file))) continue
      for (const { uses } of j.refs) {
        const called = uses.replace(/^\.\//, '')
        if (!uses.startsWith('./') || inheriting.has(called)) continue
        inheriting.add(called)
        grew = true
      }
    }
  }

  return jobs.flatMap(j =>
    j.refs.map(r => ({
      file: j.file,
      job: j.job,
      ...r,
      oidc: j.oidc ?? inheriting.has(j.file),
    }))
  )
}

/**
 * One line per broken rule. Third-party actions, and every action in a job
 * with `id-token: write`, need a 40-char SHA and a `# vX.Y.Z` comment; one
 * repository resolves to one SHA everywhere. A local `./` reference must
 * point at a scanned file.
 */
export const findPinViolations = (files: SourceFile[]): string[] => {
  const scanned = new Set(files.map(f => f.file))
  const shas = new Map<string, Set<string>>()
  const out: string[] = []

  for (const u of scanActionUses(files)) {
    const where = `${u.file}::${u.job}: ${u.uses}`
    if (u.uses.startsWith('./')) {
      const local = u.uses.slice(2).replace(/\/$/, '')
      const found = [local, `${local}/action.yml`, `${local}/action.yaml`].some(
        f => scanned.has(f)
      )
      if (!found) out.push(`${where}: local action outside the scanned folders`)
      continue
    }
    if (/^docker:\/\/.+@sha256:[0-9a-f]{64}$/.test(u.uses)) continue
    const [name = '', ref = ''] = u.uses.split('@')
    if (!SHA.test(ref)) {
      if (u.oidc) out.push(`${where}: not SHA-pinned in an id-token job`)
      else if (!FIRST_PARTY.test(name)) {
        out.push(`${where}: third-party action not SHA-pinned`)
      }
      continue
    }
    if (!VERSION_COMMENT.test(u.comment)) {
      out.push(`${where}: SHA pin without a # vX.Y.Z comment`)
    }
    const repo = name.split('/').slice(0, 2).join('/').toLowerCase()
    shas.set(repo, (shas.get(repo) ?? new Set()).add(ref))
  }

  for (const [repo, found] of shas) {
    if (found.size > 1) {
      out.push(`${repo}: more than one SHA: ${[...found].sort().join(', ')}`)
    }
  }
  return out
}
