const fs = require('fs')
const path = require('path')

module.exports = async function (context) {
  if (context.electronPlatformName !== 'darwin') return

  const appName = context.packager.appInfo.productFilename
  const srcModules = path.resolve(context.packager.projectDir, 'hop', 'node_modules')
  const destModules = path.resolve(
    context.appOutDir,
    `${appName}.app`,
    'Contents',
    'Resources',
    'hop',
    'node_modules'
  )

  if (!fs.existsSync(srcModules)) {
    throw new Error(`Missing hop/node_modules at ${srcModules}. Run "cd hop && npm install" first.`)
  }

  console.log(`Copying hop/node_modules into ${appName}.app...`)
  fs.cpSync(srcModules, destModules, { recursive: true, dereference: true })
  console.log('Successfully copied hop/node_modules.')
}


