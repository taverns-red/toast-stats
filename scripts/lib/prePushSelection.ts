/** Which tests a push needs (#3604). Stub: the tests come first. */

export type Git = (args: string[]) => string | null

export interface Run {
  name: string
  vitestArgs: string[]
  files: string[]
}

export interface PrePushDeps {
  stdin: string
  git: Git
  run: (command: string[]) => number
  log: (message: string) => void
  cwd: string
}

export function changedFiles(_stdin: string, _git: Git): string[] | null {
  return []
}

export function planRuns(_files: string[]): Run[] {
  return []
}

export function runPrePush(_deps: PrePushDeps): number {
  return 0
}
