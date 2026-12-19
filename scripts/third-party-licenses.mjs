/**
 * Generate THIRD-PARTY-LICENSES.md from what the client bundle actually
 * contains (the esbuild metafile written by build.mjs) plus the Host half's
 * production dependency tree. Run after `npm run build`.
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')

const MIT_TEXT = `MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

const DRAWNIX_COMMIT = 'b138ff867943ddff6c4c79560e10ab6ee3b5600e'
const DRAWNIX_COPYRIGHT = 'Copyright (c) 2024 Drawnix'
const LICENSE_FILENAMES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'license', 'license.md', 'LICENSE-MIT', 'MIT-LICENSE']

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** Walk up to the nearest package.json that owns `file`. */
async function nearestPackage(file) {
  let dir = path.dirname(file)
  for (;;) {
    const manifest = await readJson(path.join(dir, 'package.json'))
    if (manifest && typeof manifest.name === 'string') return { dir, manifest }
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

async function readLicenseText(dir) {
  for (const name of LICENSE_FILENAMES) {
    try {
      return await fsp.readFile(path.join(dir, name), 'utf8')
    } catch {
      // try the next conventional filename
    }
  }
  return undefined
}

function copyrightLines(text) {
  if (!text) return []
  // Only lines that *are* a copyright notice, not license prose that mentions
  // the word (Apache/EPL texts repeat it dozens of times).
  return [...new Set(
    text.split('\n')
      .map(l => l.replace(/^[/*#\s]+/, '').trim())
      // A real notice is capitalised and carries a year; the Apache appendix
      // ("copyright notice that is included…", "Copyright [yyyy] [name]") does not.
      .filter(l => /^(Copyright|©)\b.*\b(19|20)\d{2}\b/.test(l)),
  )].slice(0, 3)
}

function licenseOf(manifest, licenseText) {
  const declared = manifest.license
  if (typeof declared === 'string') return declared
  if (Array.isArray(declared)) return declared.join(', ')
  if (typeof manifest.licenses === 'object' && manifest.licenses) return Object.values(manifest.licenses).flat().join(', ')
  return licenseText ? 'see license text' : 'UNKNOWN'
}

function homepageOf(manifest) {
  if (typeof manifest.homepage === 'string') return manifest.homepage
  const repo = manifest.repository
  if (typeof repo === 'string') return repo.replace(/^git\+/, '').replace(/\.git$/, '')
  if (repo && typeof repo.url === 'string') return repo.url.replace(/^git\+/, '').replace(/\.git$/, '')
  return ''
}

// --- 1. packages bundled into lib/client.js, from the esbuild metafile ----
const metaPath = path.join(pluginDir, '.build', 'meta.json')
if (!fs.existsSync(metaPath)) {
  console.error('third-party-licenses: .build/meta.json is missing; run `npm run build` first')
  process.exit(1)
}
const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'))
const bundled = new Map()
for (const input of Object.keys(meta.inputs)) {
  const abs = path.resolve(pluginDir, input)
  if (abs.startsWith(path.join(pluginDir, 'src'))) continue // this plugin's own code
  const found = await nearestPackage(abs)
  if (!found) continue
  const { dir, manifest } = found
  const key = `${manifest.name}@${manifest.version}`
  if (bundled.has(key)) continue
  const licenseText = await readLicenseText(dir)
  bundled.set(key, {
    name: manifest.name,
    version: manifest.version,
    license: licenseOf(manifest, licenseText),
    homepage: homepageOf(manifest),
    copyright: copyrightLines(licenseText),
  })
}

// Drawnix's workspace packages ship no per-file header; the repository LICENSE
// is the authority. Plait's npm packages declare MIT only in package.json.
for (const entry of bundled.values()) {
  if (/^@drawnix\/|^@plait-board\//.test(entry.name)) {
    entry.license = 'MIT'
    entry.copyright = [DRAWNIX_COPYRIGHT]
    entry.homepage ||= 'https://github.com/plait-board/drawnix'
  }
  if (/^@plait\//.test(entry.name)) {
    if (entry.license === 'UNKNOWN') entry.license = 'MIT'
    entry.homepage ||= 'https://github.com/worktile/plait'
  }
}

// --- 2. Host-half production dependencies (installed from npm by the user) -
let hostDeps = []
try {
  const out = execSync('npm ls --omit=dev --all --parseable --long', {
    cwd: pluginDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  hostDeps = [...new Set(out.split('\n').map(l => l.trim().split(':')[0]).filter(Boolean))]
    .map(dir => {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
        return { name: m.name, version: m.version, license: licenseOf(m, undefined) }
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name))
} catch {
  hostDeps = []
}

const isUpstream = e => /^@drawnix\/|^@plait-board\/|^@plait\//.test(e.name)
const bundledSorted = [...bundled.values()].sort((a, b) => a.name.localeCompare(b.name))
const row = e => `- **${e.name}** ${e.version} — ${e.license}${e.copyright?.length ? ` — ${e.copyright.join('; ')}` : ''}${e.homepage ? ` — ${e.homepage}` : ''}`

const lines = [
  '# Third-party licenses',
  '',
  'This plugin is an **unofficial** integration. It is not maintained by, affiliated with, or endorsed by the Drawnix or Plait projects. Their code is used unmodified under the MIT License, as that license permits, with the notices below.',
  '',
  'All third-party code listed under "bundled" below ships inside `lib/client.js` exactly as published by its authors, minified only; the sources are available at the listed homepages and in the corresponding npm packages.',
  '',
  '## Drawnix and Plait (bundled into `lib/client.js`, MIT)',
  '',
  `Built from the unmodified source of https://github.com/plait-board/drawnix at commit \`${DRAWNIX_COMMIT}\`:`,
  '',
  ...bundledSorted.filter(isUpstream).map(row),
  '',
  'License of the packages above (MIT License):',
  '',
  '```',
  MIT_TEXT,
  '```',
  '',
  '## Other software bundled into `lib/client.js`',
  '',
  'Each package keeps its own license; the full text ships inside the package on npm or at the listed homepage.',
  '',
  ...bundledSorted.filter(e => !isUpstream(e)).map(row),
  '',
  '## Host-half dependencies (installed from npm, not bundled)',
  '',
  'These are installed by the user\'s package manager and keep their own license files:',
  '',
  ...hostDeps.map(d => `- ${d.name} ${d.version} — ${d.license}`),
  '',
]

await fsp.writeFile(path.join(pluginDir, 'THIRD-PARTY-LICENSES.md'), lines.join('\n'), 'utf8')
console.log(`THIRD-PARTY-LICENSES.md: ${bundledSorted.length} bundled packages (${bundledSorted.filter(isUpstream).length} Drawnix/Plait), ${hostDeps.length} host dependencies`)
