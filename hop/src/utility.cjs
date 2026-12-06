'use strict'

// utilityProcess entry shim: hop/src/index.js is an ES module and package.json
// declares "type": "module", so load it dynamically from this CommonJS entry.
import('./index.js').catch((err) => {
  console.error('[HOP] Failed to load hop/src/index.js:', err)
  process.exit(1)
})
