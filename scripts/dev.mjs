import { spawn } from 'node:child_process'
import { constants } from 'node:os'

const children = []
let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) {
    if (child.pid && child.exitCode === null) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
  }
}
for (const name of ['api', 'web']) {
  const child = spawn('pnpm', ['--filter', '@exposure/' + name, 'dev'], {
    stdio: 'inherit',
    detached: true,
    env: process.env,
  })
  children.push(child)
  child.once('error', (err) => {
    console.error(err.message)
    stop(1)
  })
  child.once('exit', (code, signal) => stop(code ?? 128 + (constants.signals[signal] || 0)))
}
process.once('SIGINT', () => stop(130))
process.once('SIGTERM', () => stop(143))
