'use strict'
import log from 'electron-log'
import fs from 'fs'
import path from 'path'
import os from 'os'
import net from 'net'
import { app, shell, protocol, BrowserWindow, ipcMain, utilityProcess, dialog } from 'electron'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { fork } from 'child_process'

const isDev = !app.isPackaged
const tempLocation = isDev 
  ? path.join(__dirname, '../../') 
  : process.resourcesPath

// Always use utilityProcess on macOS so local builds match TestFlight (mas)
const useUtilityProcess = process.platform === 'darwin'

// Update this if your HOP WebSocket/HTTP server listens on a different port
const HOP_PORT = 9888

let hopChild = null
let hopFailureDialogShown = false

// Scheme must be registered before the app is ready
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { secure: true, standard: true } }])

// Disable certificate verification for localhost/local connections
app.commandLine.appendSwitch('ignore-certificate-errors')
app.commandLine.appendSwitch('allow-insecure-localhost')

function logStartupDiagnostics() {
  log.info('Resources path:', process.resourcesPath)
  log.info('Exec path:', process.execPath)
  log.info('userData path:', app.getPath('userData'))
  const expectedPaths = [
    path.join(tempLocation, 'hop', 'src', 'index.js'),
    path.join(tempLocation, 'hop', 'src', 'utility.cjs'),
    path.join(tempLocation, 'hop', 'src', 'key.pem'),
    path.join(tempLocation, 'hop', 'src', 'cert.pem'),
    path.join(tempLocation, 'models-hop')
  ]
  for (const expectedPath of expectedPaths) {
    log.info(`${expectedPath} exists: ${fs.existsSync(expectedPath)}`)
  }
}

// First-run setup of models-hop. Keep the folder name identical to the one used
// by models-hop itself (os.homedir()/hop-models), otherwise the copied models are
// never found on macOS/Linux.
async function prepareModels() {
  const modelsHopPath = path.join(os.homedir(), 'hop-models')
  if (fs.existsSync(modelsHopPath)) {
    log.info('hop-models folder already exists at', modelsHopPath)
    return
  }
  const modelsInstall = path.join(tempLocation, 'models-hop')
  log.info(`Copying models from ${modelsInstall} to ${modelsHopPath}`)
  try {
    await fs.promises.cp(modelsInstall, modelsHopPath, { recursive: true })
    log.info('hop-models copied successfully to', modelsHopPath)
  } catch (err) {
    log.error('Failed to copy hop-models:', err)
  }
}

function attachHopLogging(child) {
  if (child.stdout) {
    child.stdout.on('data', (data) => {
      log.info(`HOP stdout: ${data}`)
    })
  }
  if (child.stderr) {
    child.stderr.on('data', (data) => {
      log.error(`HOP stderr: ${data.toString()}`)
      console.error(`HOP stderr: ${data.toString()}`)
    })
  }
}

function showHopFailureDialog(code) {
  if (!process.mas || hopFailureDialogShown) return
  hopFailureDialogShown = true
  const logPath = log.transports.file.getFile().path
  dialog.showErrorBox(
    'HOP failed to start',
    `The HOP backend exited with code ${code}. Logs: ${logPath}`
  )
}

function onHopExit(child, code, signal) {
  const message = `HOP child exited with code ${code} and signal ${signal}`
  if (code === 0 || code === null) {
    log.info(message)
  } else {
    log.error(message)
  }
  const wasCurrent = hopChild === child
  if (wasCurrent) {
    hopChild = null
  }
  if (wasCurrent && code !== 0) {
    showHopFailureDialog(code)
  }
}

function stopHop() {
  if (!hopChild) return
  const child = hopChild
  hopChild = null
  try {
    child.kill()
  } catch (err) {
    log.error('Failed to stop HOP child:', err)
  }
}

function startHop() {
  stopHop()

  const hopScriptPath = path.join(tempLocation, 'hop', 'src', 'index.js')
  const entryPath = useUtilityProcess
    ? path.join(tempLocation, 'hop', 'src', 'utility.cjs')
    : hopScriptPath

  // Ensure a writable working directory inside macOS sandbox / userData
  const hopWorkingDir = app.getPath('userData')

  log.info(`Launching HOP from: ${entryPath} (utilityProcess: ${useUtilityProcess})`)

  if (useUtilityProcess) {
    try {
      const child = utilityProcess.fork(entryPath, [], {
        serviceName: 'hop',
        cwd: hopWorkingDir,
        stdio: 'pipe'
      })
      child.on('spawn', () => log.info('HOP utilityProcess spawned with pid', child.pid))
      child.on('exit', (code) => onHopExit(child, code, undefined))
      hopChild = child
      attachHopLogging(child)
    } catch (err) {
      log.error('Failed to fork HOP via utilityProcess:', err)
      showHopFailureDialog(-1)
    }
    return
  }

  const child = fork(hopScriptPath, [], {
    cwd: hopWorkingDir,
    silent: true
  })

  child.on('error', (err) => log.error('Child process error:', err))
  child.on('exit', (code, signal) => onHopExit(child, code, signal))

  hopChild = child
  attachHopLogging(child)
}

function waitForHopReady(port = HOP_PORT, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const startTime = Date.now()

    function checkPort() {
      const socket = new net.Socket()
      socket.setTimeout(500)

      socket.once('connect', () => {
        socket.destroy()
        log.info(`HOP is ready and listening on port ${port}`)
        resolve(true)
      })

      socket.once('error', () => {
        socket.destroy()
        retry()
      })

      socket.once('timeout', () => {
        socket.destroy()
        retry()
      })

      socket.connect(port, '127.0.0.1')
    }

    function retry() {
      if (Date.now() - startTime >= timeoutMs) {
        log.warn(`Timed out waiting for HOP on port ${port} after ${timeoutMs}ms; opening window anyway.`)
        resolve(false)
      } else {
        setTimeout(checkPort, 250)
      }
    }

    checkPort()
  })
}

function createWindow() {
  log.info('Main Process: Creating window...')
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 900,
    show: true,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      nodeIntegration: true,
      webSecurity: false,
      allowRunningInsecureContent: true,
      devTools: false,
      additionalArguments: ['--ignore-certificate-errors', '--allow-insecure-localhost']
    }
  })

  mainWindow.webContents.on('certificate-error', (event, url, error, certificate, callback) => {
    event.preventDefault()
    callback(true)
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.electron')

  logStartupDiagnostics()
  await prepareModels()
  startHop()
  await waitForHopReady()

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  protocol.registerFileProtocol('app', (request, callback) => {
    const url = request.url.substr(6)
    callback({ path: path.normalize(`${__dirname}/${url}`) })
  })

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

ipcMain.on('message-from-vue', async (event, arg) => {
  log.info('Message from Vue:', arg)
  const shouldRestart = !hopChild || arg === 'restart-hop'
  if (shouldRestart) {
    log.info('Starting/Restarting HOP')
    startHop()
    await waitForHopReady()
  }
  event.reply('message-from-main', 'Message received in main process')
})

app.on('before-quit', () => {
  stopHop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})