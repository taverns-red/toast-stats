import { describe, it, expect } from 'vitest'
import {
  compareToBaseline,
  diffChunkLists,
  indexPreloads,
  routeChunks,
  stripChunkHash,
  type PreloadBaseline,
} from '../preloadBaseline'

// Shapes from a real `vite build` (Vite 8 / rolldown) of frontend/.
const INDEX_HTML = `<!doctype html><html><head>
<script type="module" crossorigin src="/assets/index-D_TFZjW9.js"></script>
<link rel="modulepreload" crossorigin href="/assets/rolldown-runtime-XKyaHtl9.js">
<link rel="modulepreload" crossorigin href="/assets/vendor-Cxr5PN3I.js">
<link rel="modulepreload" crossorigin href="/assets/query-B4L1kCUZ.js">
<link rel="stylesheet" crossorigin href="/assets/index-iE6Wl0Ww.css">
</head><body><div id="root"></div></body></html>`

const CHUNKS: Record<string, string> = {
  'index-D_TFZjW9.js': `import{n as e}from"./vendor-Cxr5PN3I.js";import"./query-B4L1kCUZ.js";const D=s(()=>__vitePreload(()=>import("./DistrictDetailPage-ebTyl8jz.js"),[]));`,
  'vendor-Cxr5PN3I.js': `import"./rolldown-runtime-XKyaHtl9.js";var r=1;export{r as _};`,
  'query-B4L1kCUZ.js': `import{_ as t}from"./vendor-Cxr5PN3I.js";export{t as q};`,
  'rolldown-runtime-XKyaHtl9.js': `export{};`,
  'DistrictDetailPage-ebTyl8jz.js': `import{_ as t}from"./vendor-Cxr5PN3I.js";import{d}from"./districtName-BntV8haL.js";import{e}from"./districtName-B8deaPx6.js";const C=()=>import("./charts-Ri1-bibb.js");`,
  'districtName-BntV8haL.js': `export{};`,
  'districtName-B8deaPx6.js': `export{};`,
  'charts-Ri1-bibb.js': `export{};`,
}
const read = (name: string) => CHUNKS[name] ?? null

describe('preloadBaseline (#3393)', () => {
  it('strips the 8-character rolldown hash, including hashes with - and _', () => {
    expect(stripChunkHash('vendor-Cxr5PN3I.js')).toBe('vendor')
    expect(stripChunkHash('index-D_TFZjW9.js')).toBe('index')
    expect(stripChunkHash('Charts-Ri1-bibb.js')).toBe('Charts')
    expect(stripChunkHash('useUrlProgramYear-WLSn-XAs.js')).toBe(
      'useUrlProgramYear'
    )
    expect(stripChunkHash('rolldown-runtime-XKyaHtl9.js')).toBe(
      'rolldown-runtime'
    )
  })

  it('lists the modulepreload chunks of index.html, not the entry or CSS', () => {
    expect(indexPreloads(INDEX_HTML)).toEqual([
      'query',
      'rolldown-runtime',
      'vendor',
    ])
  })

  it('lists every chunk a route loads before it renders, without lazy imports', () => {
    expect(
      routeChunks(INDEX_HTML, 'DistrictDetailPage-ebTyl8jz.js', read)
    ).toEqual([
      'DistrictDetailPage',
      'districtName',
      'districtName',
      'index',
      'query',
      'rolldown-runtime',
      'vendor',
    ])
  })

  it('diffs chunk lists as multisets, so two chunks with one name both count', () => {
    expect(diffChunkLists(['a', 'b', 'b'], ['a', 'b', 'c', 'c'])).toEqual({
      added: ['c', 'c'],
      removed: ['b'],
    })
  })

  const baseline: PreloadBaseline = {
    tolerance: 2,
    indexPreloads: ['query', 'rolldown-runtime', 'vendor'],
    districtRoute: ['DistrictDetailPage', 'index', 'query', 'vendor'],
  }

  it('passes when both lists match the baseline', () => {
    const r = compareToBaseline(baseline, {
      indexPreloads: ['query', 'rolldown-runtime', 'vendor'],
      districtRoute: ['DistrictDetailPage', 'index', 'query', 'vendor'],
    })
    expect(r.ok).toBe(true)
    expect(r.failures).toEqual([])
  })

  it('passes a change within the tolerance', () => {
    const r = compareToBaseline(baseline, {
      indexPreloads: ['query', 'rolldown-runtime', 'vendor'],
      districtRoute: ['DistrictDetailPage', 'NewWidget', 'index', 'vendor'],
    })
    expect(r.ok).toBe(true)
  })

  it('fails when a split moves more chunks than the tolerance, and names them', () => {
    const r = compareToBaseline(baseline, {
      indexPreloads: [
        'ChartSkeleton',
        'Sparkline',
        'query',
        'rolldown-runtime',
        'useIsMobile',
        'vendor',
      ],
      districtRoute: ['DistrictDetailPage', 'index', 'query', 'vendor'],
    })
    expect(r.ok).toBe(false)
    expect(r.failures).toHaveLength(1)
    const msg = r.failures[0] as string
    expect(msg).toContain('index.html modulepreloads')
    expect(msg).toContain('3 -> 6')
    expect(msg).toContain('+ ChartSkeleton')
    expect(msg).toContain('+ Sparkline')
    expect(msg).toContain('+ useIsMobile')
    expect(msg).toContain('#3393')
  })

  it('fails on removals too: a baseline that no longer matches is stale', () => {
    const r = compareToBaseline(baseline, {
      indexPreloads: [],
      districtRoute: ['index'],
    })
    expect(r.ok).toBe(false)
    expect(r.failures).toHaveLength(2)
    expect(r.failures[1]).toContain('- DistrictDetailPage')
  })
})
