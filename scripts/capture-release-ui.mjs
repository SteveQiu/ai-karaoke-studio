import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { assertQaContainer, assertQaPath } from './release-target-policy.mjs'
import { sendCommand } from './control.mjs'

export function assertOwnedTempNativeObservation(observation, expected) {
  const native = observation?.result
  const ticks = value => typeof value === 'string' && /^[0-9]{1,20}$/.test(value)
    && BigInt(value) > 0n && BigInt(value) <= 18446744073709551615n
  const processes = native?.processes
  const sameProcess = (left, right) => left?.pid === right?.pid && left?.startTicks === right?.startTicks
    && Object.keys(left).sort().join(',') === 'handleValue,observedAt,pid,startTicks'
    && typeof left.handleValue === 'string' && /^[1-9a-f][0-9a-f]{0,15}$/.test(left.handleValue)
    && Number.isFinite(Date.parse(left.observedAt))
    && Date.parse(left.observedAt) >= Date.parse(native.startedAt)
    && Date.parse(left.observedAt) <= Date.parse(native.completedAt)
  if (!observation || observation.error || observation.exitCode !== 0 || observation.stderr !== ''
    || observation.acceptedOwnership !== false || !isDeepStrictEqual(observation.expected, expected)
    || typeof observation.stdout !== 'string' || observation.stdout.length > 2097152
    || !isDeepStrictEqual(JSON.parse(observation.stdout), native)
    || native?.kind !== 'owned-temp-native-observation' || native.complete !== true || native.error !== null || native.phase !== 'complete'
    || native.ownership !== 'unproven-stream-association' || native.fileIdKind !== 'FILE_ID_INFO-volume64-file128-le'
    || native.fileTimeEpoch !== '1601-01-01' || native.root !== path.win32.join(expected.outputRoot, 'temp')
    || !Array.isArray(processes) || !processes.length || processes.length > 64
    || new Set(processes.map(row => row.pid)).size !== processes.length
    || processes[0].pid !== expected.pid || processes[0].parentPid !== 0
    || !ticks(processes[0].startTicks) || Number(processes[0].startTicks) !== expected.startTicks
    || !processes.every((row, index) => Number.isSafeInteger(row.pid) && row.pid > 0 && ticks(row.startTicks)
      && row.program.toLowerCase() === expected.program.toLowerCase() && row.packageFullName === expected.packageFullName
      && Number(row.startTicks) >= expected.startTicks - 256
      && (index === 0 || processes.slice(0, index).some(parent =>
        parent.pid === row.parentPid && BigInt(row.startTicks) >= BigInt(parent.startTicks))))
    || !Number.isSafeInteger(native.inspectedOwnedHandles) || native.inspectedOwnedHandles < 0
    || native.inspectedOwnedHandles > 8192 || native.unreadableOwnedDiskHandles !== 0
    || !Array.isArray(native.files) || native.files.length > 256
    || new Set(native.files.map(row => row.fileId)).size !== native.files.length
    || new Set(native.files.map(row => row.path.toLowerCase())).size !== native.files.length
    || !native.files.every(row => path.win32.dirname(row.path) === native.root
      && /^[0-9a-f]{48}$/.test(row.fileId) && !/^0{32}$/.test(row.fileId.slice(16))
      && row.links === 1 && Number.isSafeInteger(row.bytes) && row.bytes >= 0
      && ticks(row.creationTicks) && ticks(row.writeTicks) && ticks(row.accessTicks)
      && Array.isArray(row.handleOwners) && row.handleOwners.length <= 64
      && new Set(row.handleOwners.map(owner => owner.pid)).size === row.handleOwners.length
      && row.handleOwners.every(owner => processes.some(process => sameProcess(owner, process))))
    || ![observation.startedAt, observation.completedAt, native.startedAt, native.completedAt]
      .every(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
    || Date.parse(native.startedAt) < Date.parse(observation.startedAt)
    || Date.parse(native.completedAt) > Date.parse(observation.completedAt)
    || Date.parse(native.completedAt) < Date.parse(native.startedAt)
    || Date.parse(native.completedAt) - Date.parse(native.startedAt) > 10000) {
    throw new Error('Native temporary observation is incomplete or differs from the original caller snapshot/raw witness.')
  }
  // Returning a structurally bound observation is NOT installed/native ownership
  // acceptance: even an owned open handle does not identify the stream creator.
  return native
}

export function assertOwnedDiagnosticOutput(result, expected) {
  const output = result?.output
  const stream = result?.resource?.stream
  const hasStream = typeof stream === 'string' && stream.length > 0
  const close = result?.attempts?.[4]
  const canonical = value => typeof value === 'string' && /^[a-z]:\\/i.test(value)
    && !value.slice(2).includes(':') && path.win32.resolve(value) === value
  const under = (root, value) => canonical(root) && canonical(value)
    && value.startsWith(`${root}\\`)
  const rows = (value, root) => Array.isArray(value) && value.length <= 2048
    && new Set(value.map(row => row?.path)).size === value.length
    && value.every(row => under(root, row?.path) && typeof row.directory === 'boolean'
      && Number.isSafeInteger(row.bytes) && row.bytes >= 0 && (!row.directory || row.bytes === 0))
  const lifecycle = output?.lifecycle
  const census = value => value?.identityKind === 'node-stat-dev-ino-not-native-ownership'
    && value.error === undefined && Array.isArray(value.files) && value.files.length <= 256
    && Number.isFinite(Date.parse(value.startedAt)) && Number.isFinite(Date.parse(value.completedAt))
    && Date.parse(value.completedAt) >= Date.parse(value.startedAt)
    && new Set(value.files.map(row => row.path)).size === value.files.length
    && new Set(value.files.map(row => row.fileId)).size === value.files.length
    && value.files.every(row => path.win32.dirname(row.path) === output.tempRoot
      && /^[0-9]+:[1-9][0-9]*$/.test(row.fileId)
      && [row.bytes, row.birthtimeNs, row.mtimeNs, row.ctimeNs].every(field => typeof field === 'string' && /^[0-9]+$/.test(field)))
  if (!output || output.schemaVersion !== 1 || !canonical(expected.qaRoot)
    || path.win32.basename(expected.qaRoot) !== 'qa' || !under(expected.qaRoot, expected.profile)
    || expected.outputRoot !== path.win32.join(expected.profile, 'owned-network-output')
    || result.binding?.qaRoot !== expected.qaRoot || result.binding?.outputRoot !== expected.outputRoot
    || output.qaRoot !== expected.qaRoot || output.outputRoot !== expected.outputRoot
    || output.profileRoot !== expected.profile || output.userData !== expected.profile
    || output.tempRoot !== path.win32.join(expected.outputRoot, 'temp')
    || output.sessionDataRoot !== path.win32.join(expected.outputRoot, 'session-data')
    || output.cacheRoot !== path.win32.join(output.sessionDataRoot, 'Cache')
    || output.crashDumpsRoot !== path.win32.join(expected.outputRoot, 'crash-dumps')
    || output.environmentTemp !== output.tempRoot || output.environmentTmp !== output.tempRoot
    || output.electronTemp !== output.tempRoot || output.sessionData !== output.sessionDataRoot
    || output.diskCache !== output.cacheRoot || output.crashDumps !== output.crashDumpsRoot
    || output.defaultSessionStorage !== output.sessionDataRoot || output.diagnosticSessionStorage !== null
    || output.electronVersion !== '38.8.6' || output.chromiumVersion !== '140.0.7339.249'
    || typeof output.configuredAt !== 'string' || typeof output.verifiedAt !== 'string'
    || !Number.isFinite(Date.parse(output.configuredAt)) || !Number.isFinite(Date.parse(output.verifiedAt))
    || Date.parse(output.configuredAt) > Date.parse(output.verifiedAt)
    || Date.parse(output.verifiedAt) > Date.parse(result.attempts?.[0]?.startedAt)
    || lifecycle?.schemaVersion !== 1 || lifecycle.contract !== 'empty-baseline-only-unproven-owners-rejected'
    || lifecycle.nativeOwnershipAccepted !== false || lifecycle.phase !== 'probe-complete'
    || lifecycle.failedPhase !== undefined || lifecycle.cleanupFailedPhase !== undefined
    || !isDeepStrictEqual(lifecycle, result.cleanup?.lifecycle)
    || !census(lifecycle.baseline) || lifecycle.baseline.files.length !== 0
    || !census(lifecycle.beforeResource) || lifecycle.beforeResource.files.length !== 0
    || !census(lifecycle.final) || lifecycle.final.files.length !== 0
    || !rows(output.beforeFiles, output.outputRoot) || !rows(output.streamFiles, output.tempRoot)
    || output.beforeFiles.some(row => row.path.startsWith(`${output.tempRoot}\\`))
    || output.streamFiles.some(row => row.directory) || output.streamFiles.length > 32
    || (result.resource?.success === true && result.resource.httpStatusCode === 200 && !hasStream)
    || (stream !== undefined && !hasStream)
    || (hasStream
      ? !output.streamFiles.length || result.attempts.length !== 5 || close?.method !== 'IO.close'
        || !census(lifecycle.stream) || !lifecycle.stream.files.length
        || !census(lifecycle.afterClose) || lifecycle.afterClose.files.length !== 0
        || lifecycle.stream.files.length !== output.streamFiles.length
        || !lifecycle.stream.files.every(file => output.streamFiles.some(row => row.path === file.path && String(row.bytes) === file.bytes))
        || Date.parse(lifecycle.stream.completedAt) > Date.parse(close.startedAt)
        || Date.parse(lifecycle.afterClose.startedAt) < Date.parse(close.completedAt)
        || close.params?.handle !== stream || close.error !== undefined
        || typeof close.startedAt !== 'string' || typeof close.completedAt !== 'string'
        || !Number.isFinite(Date.parse(close.startedAt)) || !Number.isFinite(Date.parse(close.completedAt))
        || Date.parse(close.completedAt) < Date.parse(close.startedAt)
      : output.streamFiles.length !== 0)
    || result.cleanup?.tempFilesRemoved !== true || result.cleanup?.outputContained !== true
    || !rows(result.cleanup?.outputFiles, output.outputRoot)
    || result.cleanup.outputFiles.some(row => row.path.startsWith(`${output.tempRoot}\\`))) {
    throw new Error('Owned diagnostic output roots/readback/temp-file cleanup differ or are unknown.')
  }
  if (result.resource?.success === true) {
    throw new Error('Native stream ownership/close and whole-app-stop lifecycle proof is not yet established; acceptance blocked.')
  }
  return output
}

export function assertOwnedNetworkDiagnostic(result, expected) {
  const samePath = (left, right) => typeof left === 'string' && typeof right === 'string'
    && path.win32.isAbsolute(left) && path.win32.isAbsolute(right) && left.toLowerCase() === right.toLowerCase()
  const binding = result?.binding
  const url = `https://api.github.com/?karaoke-isolation=${expected.nonce}`
  const rendererUrl = `${url}&renderer=1`
  const script = `fetch(${JSON.stringify(rendererUrl)},{credentials:"omit",cache:"no-store",redirect:"error"}).then(r=>r.arrayBuffer()).catch(()=>{})`
  const scriptHash = createHash('sha256').update(script).digest('base64')
  const csp = `default-src 'none'; connect-src https://api.github.com/; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'`
  const documentUrl = `data:text/html;charset=utf-8,${encodeURIComponent(`<meta http-equiv="Content-Security-Policy" content="${csp}"><title>Owned network diagnostic ${expected.nonce}</title><script>${script}</script>`)}`
  const network = result?.attempts?.filter(attempt => attempt.method === 'Network.loadNetworkResource')
  const renderer = result?.rendererRequest
  if (result?.kind !== 'owned-packaged-network-diagnostic' || result.error || result.cleanup?.error
    || result.cleanup?.destroyed !== true || result.cleanup?.sessionCleared !== true
    || typeof expected.nonce !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(expected.nonce ?? '') || result.nonce !== expected.nonce
    || result.url !== url || result.csp !== csp || result.documentUrl !== documentUrl
    || !Number.isSafeInteger(binding?.pid) || binding.pid <= 0 || binding.pid !== expected.pid
    || !Number.isInteger(binding.startTicks) || binding.startTicks !== expected.startTicks
    || !Number.isFinite(binding.processCreationTime)
    || Math.abs(binding.processCreationTime - (binding.startTicks - 621355968000000000) / 10000) > 1
    || !samePath(binding.profile, expected.profile) || !samePath(binding.program, expected.program)
    || binding.packageFullName !== expected.packageFullName || !binding.packageFullName
    || !/^[0-9a-f]{64}$/.test(binding.programSha256 ?? '') || binding.programSha256 !== expected.programSha256
    || !Number.isInteger(binding.webContentsId) || binding.webContentsId <= 0
    || !Number.isSafeInteger(binding.rendererPid) || binding.rendererPid <= 0 || binding.rendererPid === binding.pid
    || !Number.isFinite(binding.rendererCreationTime) || binding.rendererCreationTime < binding.processCreationTime
    || typeof binding.targetId !== 'string' || !binding.targetId || typeof binding.frameId !== 'string' || !binding.frameId
    || !Array.isArray(result.attempts) || result.attempts.length < 4 || result.attempts.length > 5
    || result.attempts[0].method !== 'Network.enable'
    || result.attempts[1].method !== 'Target.getTargetInfo' || result.attempts[2].method !== 'Page.getFrameTree'
    || result.attempts[1].result?.targetInfo?.targetId !== binding.targetId
    || result.attempts[1].result?.targetInfo?.type !== 'page' || result.attempts[1].result?.targetInfo?.url !== documentUrl
    || result.attempts[2].result?.frameTree?.frame?.id !== binding.frameId
    || result.attempts[2].result?.frameTree?.frame?.url !== documentUrl || result.attempts[2].result?.frameTree?.childFrames?.length
    || result.attempts.some(attempt => attempt.error || !Number.isFinite(Date.parse(attempt.startedAt))
      || !Number.isFinite(Date.parse(attempt.completedAt)) || Date.parse(attempt.completedAt) < Date.parse(attempt.startedAt))
    || network.length !== 1 || result.attempts[3] !== network[0]
    || network[0].params?.frameId !== binding.frameId || network[0].params?.url !== url
    || network[0].params?.options?.disableCache !== true || network[0].params?.options?.includeCredentials !== false
    || (result.resource?.stream
      ? result.attempts.length !== 5 || result.attempts[4].method !== 'IO.close'
        || result.attempts[4].params?.handle !== result.resource.stream
      : result.attempts.length !== 4)
    || typeof renderer?.requestId !== 'string' || !renderer.requestId || renderer.frameId !== binding.frameId
    || renderer.url !== rendererUrl || renderer.type !== 'Fetch'
    || !Number.isFinite(Date.parse(renderer.startedAt)) || !Number.isFinite(Date.parse(renderer.completedAt))
    || Date.parse(renderer.completedAt) < Date.parse(renderer.startedAt)
    || !((result.resource?.success === true && result.resource.httpStatusCode === 200 && renderer.failed === false
        && renderer.httpStatusCode === 200 && renderer.responseUrl === rendererUrl)
      || (result.resource?.success === false && result.resource.netError === -138 && renderer.failed === true
        && renderer.errorText === 'net::ERR_NETWORK_ACCESS_DENIED' && !renderer.blockedReason && !renderer.canceled))) {
    throw new Error('Owned packaged network diagnostic failed/incomplete or provenance differs.')
  }
  assertOwnedDiagnosticOutput(result, expected)
  return result
}

async function capture(argv) {
const [profile, output, rawBinding] = argv
const networkProbe = output === '--network-probe'
await assertQaPath(process.cwd(), path.resolve(profile, 'DevToolsActivePort'))
if (networkProbe) {
  const expected = JSON.parse(rawBinding)
  if (expected.profile !== path.resolve(profile)) throw new Error('Diagnostic profile differs from owned capture profile.')
  await assertQaContainer(process.cwd(), expected.qaRoot)
  for (const directory of [expected.outputRoot, path.join(expected.outputRoot, 'temp'),
    path.join(expected.outputRoot, 'session-data'), path.join(expected.outputRoot, 'session-data', 'Cache'),
    path.join(expected.outputRoot, 'crash-dumps')]) await assertQaPath(process.cwd(), directory)
  const attempt = { kind: 'owned-packaged-network-attempt', expected, startedAt: new Date().toISOString() }
  let responded = false
  try {
    const result = await sendCommand({ action: 'owned-network-probe',
      value: { ...expected, capability: process.env.KARAOKE_NETWORK_PROBE_CAPABILITY } }, { timeoutMs: 35000 })
    console.log(JSON.stringify(result))
    responded = true
    assertOwnedNetworkDiagnostic(result, expected)
  } catch (error) {
    const failure = JSON.stringify({ ...attempt, error: String(error) })
    if (!responded) console.log(failure)
    console.error(failure)
    process.exitCode = 2
  }
  return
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
