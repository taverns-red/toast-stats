import { parse } from 'yaml'

/**
 * Where a workflow YAML text grants `actions: write`, directly or through
 * `permissions: write-all`, at workflow or job level. The YAML is parsed, so
 * block, flow and quoted forms all count. Used by
 * prodWorkflowActorGuard.test.ts.
 */
export function actionsWriteGrants(yamlText: string): string[] {
  const doc = (parse(yamlText) ?? {}) as {
    permissions?: unknown
    jobs?: Record<string, { permissions?: unknown } | null>
  }
  const grants: string[] = []
  const check = (where: string, perms: unknown): void => {
    if (perms === 'write-all') grants.push(`${where}: write-all`)
    else if (
      perms !== null &&
      typeof perms === 'object' &&
      (perms as Record<string, unknown>)['actions'] === 'write'
    ) {
      grants.push(`${where}: actions: write`)
    }
  }
  check('workflow', doc.permissions)
  for (const [name, job] of Object.entries(doc.jobs ?? {})) {
    check(`job ${name}`, job?.permissions)
  }
  return grants
}
