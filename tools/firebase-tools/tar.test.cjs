// Runs the tar calls of the installed CLI tree for real (#3530).
// CI: the Test Suite job, after `npm ci --prefix tools/firebase-tools`.
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { after, test } = require('node:test')
const { promisify } = require('node:util')

const modules = path.join(__dirname, 'node_modules')
const tar = require(path.join(modules, 'tar'))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fbt-tar-'))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

function write(root, files) {
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, path.dirname(name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), body)
  }
}

test('every dependent resolves the same tar 8', () => {
  const resolve = from =>
    require.resolve('tar', { paths: [path.join(modules, from)] })
  assert.equal(resolve('firebase-tools'), require.resolve(`${modules}/tar`))
  assert.equal(resolve('node-gyp'), require.resolve(`${modules}/tar`))
  const pkg = path.join(modules, 'tar/package.json')
  assert.match(JSON.parse(fs.readFileSync(pkg, 'utf-8')).version, /^8\./)
})

// Same call and options as firebase-tools/lib/deploy/apphosting/util.js.
test('firebase-tools archive: tar.create packs, tar.extract unpacks', async () => {
  const src = path.join(tmp, 'src')
  const out = path.join(tmp, 'out')
  const files = {
    'server.js': Buffer.from('console.log(1)\n'),
    'public/assets/blob.bin': randomBytes(256 * 1024),
  }
  write(src, files)
  fs.mkdirSync(out)
  const file = path.join(tmp, 'archive.tar.gz')

  await tar.create(
    { gzip: true, file, cwd: src, portable: true },
    Object.keys(files)
  )
  await tar.extract({ file, cwd: out })

  for (const [name, body] of Object.entries(files)) {
    assert.deepEqual(fs.readFileSync(path.join(out, name)), body, name)
  }
})

// The streaming download in node-gyp/lib/install.js, which broke on tar 8.1.2
// with node-gyp 13.1.0. Runs the real `node-gyp install` against a local server.
test('node-gyp install downloads and unpacks Node headers', async t => {
  const version = process.versions.node
  const name = `node-v${version}-headers.tar.gz`
  const root = `node-v${version}`
  const header = randomBytes(512 * 1024)
  const dist = path.join(tmp, 'dist')
  write(dist, {
    [`${root}/include/node/node.h`]: header,
    [`${root}/include/node/common.gypi`]: '{}\n',
    [`${root}/README.md`]: 'filtered out\n',
  })
  const tarball = path.join(tmp, name)
  await tar.create({ gzip: true, file: tarball, cwd: dist }, [root])
  const body = fs.readFileSync(tarball)
  const sums = `${createHash('sha256').update(body).digest('hex')}  ${name}\n`

  const server = http.createServer((req, res) => {
    if (req.url.endsWith(name)) return res.end(body)
    if (req.url.endsWith('SHASUMS256.txt')) return res.end(sums)
    res.statusCode = 404
    res.end()
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())

  const devdir = path.join(tmp, 'devdir')
  // A clean environment: npm_config_* and proxy variables change node-gyp.
  await promisify(execFile)(
    process.execPath,
    [
      path.join(modules, 'node-gyp/bin/node-gyp.js'),
      'install',
      `--target=${version}`,
      `--dist-url=http://127.0.0.1:${server.address().port}`,
      `--devdir=${devdir}`,
    ],
    { env: { PATH: process.env.PATH, HOME: tmp }, timeout: 60_000 }
  )

  const include = path.join(devdir, version, 'include/node')
  assert.deepEqual(fs.readFileSync(path.join(include, 'node.h')), header)
  assert.equal(fs.existsSync(path.join(devdir, version, 'README.md')), false)
})
