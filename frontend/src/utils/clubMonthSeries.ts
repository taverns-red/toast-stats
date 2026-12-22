const todo = (): never => {
  throw new Error('not implemented')
}
export const monthIndex: (date: string) => number = todo
export const monthDates: (
  dates: readonly string[],
  startYear: number,
  upTo?: string
) => string[] = todo
export const monthlyValues: (
  points: readonly { date: string; value: number | null }[],
  startYear: number,
  upTo?: string
) => (number | null)[] = todo
export const parseClubNumber: (raw: string | null) => string | null = todo
