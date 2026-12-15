import { pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'
import path from 'node:path'
import { acceptanceProfile, STRICT_ACCEPTANCE_PROFILE, assertQaContainer, assertQaPath } from './release-target-policy.mjs'
import { nativeReaderForProfile, assertOwnedNetworkDiagnostic, assertOwnedTempLifecycleMeasurements } from './release-native-evidence.mjs'

export * from './release-native-evidence.mjs'

async function capture(argv) {
const [profile, output, rawBinding, approvalPath, approvalCommit] = argv
if (output === '--validate-native-observation') {
  const { validateApproval } = await import('./release-artifact-verification.mjs')
  const { approval } = await validateApproval(process.cwd(), approvalPath, { expectedHead: approvalCommit })
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 16777216) throw new Error('Native validation input limit exceeded.')
    chunks.push(chunk)
  }
  nativeReaderForProfile(acceptanceProfile(approval, 'approval'))(
    JSON.parse(Buffer.concat(chunks).toString('utf8')), JSON.parse(rawBinding))
  return
}
if (output === '--network-probe') throw new Error('Use windows-msix-runtime.ps1 held-boundary coordinator; an uncoordinated probe cannot prove native lifecycle.')
const networkProbe = output === '--validate-network-probe'
await assertQaPath(process.cwd(), path.resolve(profile, 'DevToolsActivePort'))
if (networkProbe) {
  const expected = JSON.parse(rawBinding)
  if (expected.profile !== path.resolve(profile)) throw new Error('Diagnostic profile differs from owned capture profile.')
  await assertQaContainer(process.cwd(), expected.qaRoot)
  for (const directory of [expected.outputRoot, path.join(expected.outputRoot, 'temp'),
    path.join(expected.outputRoot, 'session-data'), path.join(expected.outputRoot, 'session-data', 'Cache'),
    path.join(expected.outputRoot, 'crash-dumps')]) await assertQaPath(process.cwd(), directory)
  if (output === '--validate-network-probe') {
    const chunks = []
    let bytes = 0
    for await (const chunk of process.stdin) {
      bytes += chunk.length
      if (bytes > 33554432) throw new Error('Held-boundary validation input limit exceeded.')
      chunks.push(chunk)
    }
    const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    assertOwnedNetworkDiagnostic(envelope.result, expected)
    // A caller/report cannot select the less exhaustive route with a profile flag.
    let trustedProfile = STRICT_ACCEPTANCE_PROFILE
    if (approvalPath || approvalCommit) {
      const { validateApproval } = await import('./release-artifact-verification.mjs')
      const { approval } = await validateApproval(process.cwd(), approvalPath, { expectedHead: approvalCommit })
      trustedProfile = acceptanceProfile(approval, 'approval')
    }
    assertOwnedTempLifecycleMeasurements(envelope.attempt, envelope.result, expected, trustedProfile)
    return
  }
}
if (!networkProbe) await assertQaPath(process.cwd(), path.resolve(output))
const port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid owned local CDP port.')
const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(10000) })).json()
const matchingPages = pages.filter(item => item.type === 'page' && item.url === 'karaoke://app/index.html')
const page = matchingPages[0]
const debuggerUrl = page && new URL(page.webSocketDebuggerUrl)
if (matchingPages.length !== 1 || debuggerUrl.protocol !== 'ws:'
  || debuggerUrl.hostname !== '127.0.0.1' || debuggerUrl.port !== String(port)) throw new Error('No exact owned local app page.')
const socket = new WebSocket(page.webSocketDebuggerUrl)
const pending = new Map()
let sequence = 0
const deadline = setTimeout(() => {
  for (const request of pending.values()) request.reject(new Error('Installed UI capture timed out.'))
  socket.close()
  process.exitCode = 2
}, 30000)
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data)
  const request = pending.get(message.id)
  if (request) {
    pending.delete(message.id)
    message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result)
  }
}
try {
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
    const result = await call('Runtime.evaluate', {
      expression: '({ready:document.readyState,children:document.querySelector("#root")?.childElementCount,text:document.body.innerText,width:innerWidth,height:innerHeight})',
      returnByValue: true,
    })
    const dom = result.result.value
    if (dom?.ready !== 'complete' || !dom.children || !dom.text?.includes('Karaoke Studio')
      || dom.width < 100 || dom.height < 100) throw new Error('Rendered installed DOM is not ready.')
    const png = await call('Page.captureScreenshot', { format: 'png', fromSurface: true })
    await fs.writeFile(output, Buffer.from(png.data, 'base64'))
    console.log(JSON.stringify({ dom }))
} finally {
  clearTimeout(deadline)
  socket.close()
}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await capture(process.argv.slice(2))
}
