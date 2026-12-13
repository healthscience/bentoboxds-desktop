import { rebuild } from '@electron/rebuild'
import path from 'path'
import { fileURLToPath } from 'url'
import fs from 'fs'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')

// Automatically match the exact installed Electron version
const electronPkg = require('electron/package.json')
const electronVersion = electronPkg.version

async function rebuildNativeModules(modulePath) {
  if (!fs.existsSync(modulePath)) return
  console.log(`Rebuilding all native modules in ${modulePath} for Electron ${electronVersion}...`)
  await rebuild({
    buildPath: modulePath,
    electronVersion,
    force: true
  })
  console.log(`Successfully rebuilt native modules in ${modulePath}`)
}

async function main() {
  const hopPath = path.join(projectRoot, 'hop')
  const locations = [
    hopPath,
    path.join(hopPath, 'node_modules', 'location-hop'),
    path.join(hopPath, 'node_modules', 'heliclock-hop')
  ]

  for (const loc of locations) {
    await rebuildNativeModules(loc)
  }
}

main().catch((err) => {
  console.error('Native rebuild failed:', err)
  process.exit(1)
})