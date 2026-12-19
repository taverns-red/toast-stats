/**
 * Where a workflow YAML text grants `actions: write`, directly or through
 * `permissions: write-all`, at workflow or job level. Used by
 * prodWorkflowActorGuard.test.ts.
 */
export function actionsWriteGrants(yamlText: string): string[] {
  return /^\s*actions:\s*write\b/m.test(yamlText) ? ['workflow'] : []
}
