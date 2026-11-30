import React from 'react'
import { useIsMobile } from '../hooks/useIsMobile'
import { MobileRowList, type MobileRow } from './MobileRowList'

/* #1577 — the compact, aligned table the four Area Director Actions sections
   render into.

   The sections carry four different payloads, so the columns are a per-section
   spec rather than a shared schema; only the CHROME is shared — real <table>
   semantics, a visually hidden <caption> (the section heading already names it
   on screen), `<th scope="col">` per column, and the `data-label` each cell
   needs for the <640px card rows.

   The mobile fallback is the pattern RaceTable established in #1562: below
   640px the header row is visually hidden, each row becomes a card and each
   cell prints its `data-label` above its value. The table sits in its own
   `overflow-x` container, so a wide row scrolls THERE and never turns the page
   body into a horizontal scroller.

   Density is CSS (see action-list.css): ~28px per row at desktop widths, and
   deliberately NOT at phone widths, where the card rows keep full tap
   targets. There is one fixed density — no toggle, no stored preference. */

export interface ActionTableColumn<T> {
  /** Stable React key for the column. */
  key: string
  /** Visible column header, and the `data-label` each cell prints below 640px. */
  header: string
  /** The cell's content for one row. */
  cell: (row: T) => React.ReactNode
  /** Optional extra class on the `<td>` (e.g. a numeric or lead-column look). */
  className?: string
  /** This column's cells are the row header (`<th scope="row">`). Defaults to the first column. */
  rowHeader?: boolean
}

export interface ActionTableProps<T> {
  /** Visually hidden `<caption>` — the section heading already names it. */
  caption: string
  columns: readonly ActionTableColumn<T>[]
  rows: readonly T[]
  rowKey: (row: T) => string
  /** `data-testid` for the `<table>` itself. */
  testId?: string
  /**
   * Phone row for one item (#1833). When supplied, below 768 px the section
   * renders MobileRowList compact rows — the whole row links to the item's
   * routed page — instead of the card-table. Omitted → the table everywhere.
   */
  mobileRow?: (row: T) => MobileRow
}

/** The phone card prints the column label before the value, so a value that
    already starts with it ("Stage 3" under "Stage") would read it twice
    (#3310). Such a cell is marked and its printed label skipped. */
function namesColumn(content: React.ReactNode, header: string): boolean {
  return (
    typeof content === 'string' &&
    (content === header || content.startsWith(`${header} `))
  )
}

export function ActionTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  testId,
  mobileRow,
}: ActionTableProps<T>): React.ReactElement {
  const isMobile = useIsMobile(768)
  if (isMobile && mobileRow) {
    return (
      <MobileRowList
        label={caption}
        noun="items"
        rows={rows.map(mobileRow)}
        chipPlacement="meta"
        flush
        wrapTitle
      />
    )
  }
  // The row header is the subject column: the flagged one, else the first.
  const flagged = columns.findIndex(column => column.rowHeader)
  const headerIndex = flagged >= 0 ? flagged : 0
  return (
    <div className="dt-scroll action-table__scroll">
      <table className="dt action-table" data-testid={testId}>
        <caption className="action-table__caption">{caption}</caption>
        <thead>
          <tr>
            {columns.map(column => (
              <th key={column.key} scope="col">
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={rowKey(row)} className="action-table__row">
              {columns.map((column, index) => {
                const Cell = index === headerIndex ? 'th' : 'td'
                const content = column.cell(row)
                return (
                  <Cell
                    key={column.key}
                    scope={index === headerIndex ? 'row' : undefined}
                    data-label={column.header}
                    data-label-in-value={
                      namesColumn(content, column.header) ? '' : undefined
                    }
                    className={column.className}
                  >
                    {content}
                  </Cell>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default ActionTable
