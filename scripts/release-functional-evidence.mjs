import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assertQaPath, STORE_ACCEPTANCE_PROFILE } from './release-target-policy.mjs'

export const FUNCTIONAL_CHECK_CASES = Object.freeze({
  exeOffline: ['silentOfflineInstall', 'offlinePlayback', 'offlineFailureRecovery'],
  exeRestartPersistence: ['restartPersistence'],
  exeProductFunctional: ['renderedImport', 'playback', 'export', 'separation', 'transcription', 'timedLyrics', 'failureRecovery', 'cancellation'],
  msixProductFunctional: ['renderedImport', 'playback', 'export', 'separation', 'transcription', 'timedLyrics', 'restartPersistence', 'failureRecovery', 'cancellation'],
  exeMicrophoneMonitor: ['microphoneMonitor', 'microphoneRecovery'],
  msixMicrophoneMonitor: ['microphoneMonitor', 'microphoneRecovery'],
})

const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const positive = value => Number.isSafeInteger(value) && value > 0
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const insist = (condition, reason) => { if (!condition) throw new Error(`Functional evidence: ${reason}`) }
const exact = (object, keys) => object && typeof object === 'object' && !Array.isArray(object)
  && Object.keys(object).sort().join(',') === [...keys].sort().join(',')

export function assertFunctionalEvidenceReferences(report) {
  insist(exact(report.checkEvidence, Object.keys(FUNCTIONAL_CHECK_CASES)), 'required package-specific checkEvidence set missing or ambiguous')
  insist(['runId', 'runAttempt'].every(key => typeof report[key] === 'string' && /^[1-9][0-9]*$/.test(report[key])), 'run identity missing')
  for (const check of Object.keys(FUNCTIONAL_CHECK_CASES)) {
    insist(report.checks?.[check] === 'passed', `required installed check unexecuted/failed: ${check}`)
    assertReference(report.checkEvidence[check])
  }
}

function assertReference(ref) {
  insist(exact(ref, ['path', 'bytes', 'sha256']) && typeof ref.path === 'string'
    && /^qa\/[A-Za-z0-9._/-]+$/.test(ref.path) && !ref.path.split('/').some(part => !part || part === '.' || part === '..')
    && positive(ref.bytes) && hash(ref.sha256), 'unsafe or incomplete raw evidence reference')
}

async function boundRead(ref, readEvidence) {
  assertReference(ref)
  const raw = await readEvidence(ref.path)
  insist(raw.bytes === ref.bytes && raw.sha256 === ref.sha256 && raw.content.length === ref.bytes
    && createHash('sha256').update(raw.content).digest('hex') === ref.sha256, 'complete raw bytes/hash differ')
  return raw.content
}

function assertBinding(value, report, provenance, artifact, check) {
  insist(value?.acceptanceProfile === STORE_ACCEPTANCE_PROFILE && value.check === check
    && value.execution === 'installed-real-package'
    && value.package === (check.startsWith('exe') ? 'exe' : 'msix') && value.target === 'full'
    && value.packageVersion === provenance.packageVersion && value.sourceCommit === provenance.source.head
    && value.sourceApprovalCommit === provenance.source.approvalCommit
    && value.sourceApprovalSha256 === provenance.approval.sha256
    && value.runId === report.runId && value.runAttempt === report.runAttempt
    && exact(value.artifact, ['name', 'bytes', 'sha256'])
    && ['name', 'bytes', 'sha256'].every(key => value.artifact[key] === artifact[key])
    && value.environment?.kind === 'disposable-windows' && value.environment.isolatedFromLiveAccount === true,
  'case package/source/run/environment identity differs')
}

function assertInterval(value, provenance, report) {
  insist(time(value.startedAt) && time(value.completedAt) && Date.parse(value.startedAt) >= Date.parse(provenance.completedAt)
    && Date.parse(value.completedAt) >= Date.parse(value.startedAt)
    && Date.parse(value.completedAt) <= Date.parse(report.createdAt), 'case interval differs')
}

export function assertInstalledImageContext(runtime, provenance, format) {
  const expected = provenance.verification?.installedImages?.[format]
  const installed = runtime?.observations?.installedImage
  insist(exact(expected, ['relativePath', 'bytes', 'sha256']) && expected.relativePath === 'Karaoke Studio.exe'
    && positive(expected.bytes) && hash(expected.sha256), 'independent packaged image identity missing')
  insist(installed && typeof installed.installRoot === 'string' && path.win32.isAbsolute(installed.installRoot)
    && installed.program === path.win32.join(installed.installRoot, expected.relativePath)
    && installed.bytes === expected.bytes && installed.programSha256 === expected.sha256
    && time(installed.verifiedAt) && time(runtime.createdAt) && time(runtime.completedAt)
    && Date.parse(installed.verifiedAt) >= Date.parse(runtime.createdAt)
    && Date.parse(installed.verifiedAt) <= Date.parse(runtime.completedAt) && Array.isArray(runtime.observations.payload)
    && runtime.observations.payload.filter(file => file.path === expected.relativePath
      && file.bytes === expected.bytes && file.sha256 === expected.sha256).length === 1,
  'native installed image/payload differs from independent package image')
  return { installed, lifetimes: runtime.observations.processLifetimes,
    startedAt: runtime.createdAt, completedAt: runtime.completedAt }
}

const sameLifetime = (left, right) => positive(left?.pid) && left.pid === right?.pid
  && typeof left.startTicks === 'string' && /^[1-9][0-9]{17}$/.test(left.startTicks) && left.startTicks === right?.startTicks
const processStartedMs = process => Number((BigInt(process.startTicks) - 621355968000000000n) / 10000n)

export function assertFunctionalCaseObservation(row, id, resources, artifact, context) {
  const a = row.actual
  const roles = role => resources.filter(resource => resource.role === role)
  const requireRoles = (...required) => insist(required.every(role => roles(role).length > 0), `${id}: missing actual raw media/model/UI/resource receipts`)
  insist(row.status === 'measured' && row.caseId === id && a && typeof a === 'object'
    && Array.isArray(row.errors) && row.errors.length === 0, `${id}: absent/failed actual observation`)
  if (row.method === 'automated') {
    insist(exact(row.command, ['executable', 'executableSha256', 'arguments', 'exitCode', 'stdout', 'stderr'])
      && typeof row.command.executable === 'string' && path.win32.isAbsolute(row.command.executable)
      && hash(row.command.executableSha256) && Array.isArray(row.command.arguments)
      && row.command.arguments.every(arg => typeof arg === 'string') && Number.isInteger(row.command.exitCode),
    `${id}: actual command identity/exit missing`)
    insist(id === 'restartPersistence' || row.command.exitCode === 0, `${id}: failed automation cannot prove a successful case`)
  } else {
    insist(row.method === 'manual' && ['command', 'exitCode', 'commandExitCode', 'commandLine'].every(key => !Object.hasOwn(row, key))
      && typeof row.observer === 'string' && row.observer.trim().length > 0, `${id}: manual observation cannot invent command exits`)
    requireRoles('manual-observation')
  }
  switch (id) {
    case 'renderedImport':
      insist(a.rendered === true && a.imported === true && positive(a.mediaDurationMs) && positive(a.trackCount), 'rendered import did not succeed')
      requireRoles('input-media', 'screenshot'); break
    case 'playback': case 'offlinePlayback':
      insist(a.rendered === true && a.started === true && a.ended === true && positive(a.elapsedMs)
        && positive(a.framesRendered) && positive(a.sampleRate) && positive(a.channels), 'rendered/audio playback incomplete')
      requireRoles('input-media', 'playback-audio', 'screenshot'); break
    case 'export':
      insist(a.completed === true && positive(a.durationMs) && positive(a.sampleRate) && positive(a.channels)
        && roles('exported-media').some(ref => ref.bytes === a.bytes && ref.sha256 === a.sha256), 'export content/readback missing')
      requireRoles('input-media', 'exported-media'); break
    case 'separation':
      insist(a.completed === true && positive(a.sampleFrames) && a.stems >= 2 && Number.isSafeInteger(a.stems), 'real separation incomplete')
      requireRoles('input-media', 'separation-model', 'vocals', 'accompaniment'); break
    case 'transcription': case 'timedLyrics':
      insist(a.completed === true && Array.isArray(a.segments) && a.segments.length > 0
        && a.segments.every((segment, i) => typeof segment.text === 'string' && segment.text.trim()
          && Number.isFinite(segment.startMs) && segment.startMs >= 0 && Number.isFinite(segment.endMs)
          && segment.endMs > segment.startMs && (!i || segment.startMs >= a.segments[i - 1].endMs))
        && (id !== 'timedLyrics' || (a.rendered === true && positive(a.highlightTransitions))), 'transcription/timed lyrics missing real aligned output')
      requireRoles('input-media', 'transcription-model', 'transcript')
      if (id === 'timedLyrics') requireRoles('screenshot')
      break
    case 'failureRecovery': case 'offlineFailureRecovery':
      insist(a.invalidInputRejected === true && a.failedJobReported === true && a.appResponsiveAfter === true, 'failure/recovery unobserved')
      requireRoles('failure-diagnostics', 'screenshot'); break
    case 'cancellation':
      insist(a.jobStarted === true && a.jobCanceled === true && a.childProcessesExited === true
        && a.outputRemoved === true && a.appResponsiveAfter === true, 'cancellation/resource teardown unobserved')
      requireRoles('input-media', 'cancellation-diagnostics'); break
    case 'restartPersistence': {
      const p = value => positive(value?.pid) && typeof value.startTicks === 'string' && /^[1-9][0-9]{17}$/.test(value.startTicks)
      insist(p(a.beforeProcess) && p(a.afterProcess) && a.beforeExited === true
        && BigInt(a.afterProcess.startTicks) > BigInt(a.beforeProcess.startTicks)
        && a.renderedBefore === true && a.renderedAfter === true && a.sentinelBefore === a.sentinelAfter
        && typeof a.sentinelBefore === 'string' && a.sentinelBefore.length > 0
        && exact(a.beforeSettings, ['sha256', 'bytes']) && hash(a.beforeSettings.sha256) && positive(a.beforeSettings.bytes)
        && isDeepStrictEqual(a.beforeSettings, a.afterSettings)
        && typeof a.profile === 'string' && path.win32.isAbsolute(a.profile), 'restart process/persistent settings/sentinel readback incomplete')
      requireRoles('settings-before', 'settings-after', 'screenshot-before', 'screenshot-after')
      for (const phase of ['before', 'after']) {
        insist(roles(`settings-${phase}`).length === 1 && roles(`settings-${phase}`)[0].sha256 === a[`${phase}Settings`].sha256
          && roles(`settings-${phase}`)[0].bytes === a[`${phase}Settings`].bytes, 'restart settings bytes differ')
      }
      const before = a.settingBefore, after = a.settingAfter
      insist(time(a.restartedAt) && time(a.beforeExitedAt)
        && Date.parse(a.beforeExitedAt) <= processStartedMs(a.afterProcess)
        && processStartedMs(a.afterProcess) <= Date.parse(a.restartedAt)
        && [before, after].every((setting, index) => setting?.key === 'uiLocale'
          && setting.defaultValue === 'en' && setting.expectedValue === 'fr'
          && setting.effectiveValue === 'fr' && setting.renderedValue === 'fr'
          && setting.method === 'rendered-menu+preload' && setting.changedThroughApplication === (index === 0)
          && sameLifetime(setting.process, index === 0 ? a.beforeProcess : a.afterProcess)
          && time(setting.startedAt) && time(setting.observedAt)
          && Date.parse(setting.startedAt) >= Date.parse(row.startedAt)
          && Date.parse(setting.startedAt) >= processStartedMs(setting.process)
          && Date.parse(setting.observedAt) >= Date.parse(setting.startedAt)
          && Date.parse(setting.observedAt) <= Date.parse(row.completedAt))
        && Date.parse(before.observedAt) <= Date.parse(a.beforeExitedAt)
        && Date.parse(after.startedAt) >= Date.parse(a.restartedAt),
      'restart nondefault app-effective/rendered setting or exact process/time binding missing')
      break
    }
    case 'microphoneMonitor':
      insist(a.deviceKind === 'physical' && a.permissionGranted === true && a.rendered === true && a.deviceOpened === true && positive(a.capturedFrames)
        && positive(a.monitoredFrames) && Number.isFinite(a.inputRms) && a.inputRms > 0
        && Number.isFinite(a.outputRms) && a.outputRms > 0 && positive(a.sampleRate)
        && a.tracksStopped === true && a.audioContextClosed === true && a.deviceReleased === true
        && a.reloadCleanup === true && a.closeCleanup === true
        && Array.isArray(a.cycles) && a.cycles.length >= 25 && a.cycles.length <= 100
        && a.cycles.every(cycle => positive(cycle.capturedFrames) && positive(cycle.monitoredFrames)
          && cycle.tracksStopped === true && cycle.audioContextClosed === true && cycle.deviceReleased === true)
        && a.capturedFrames === a.cycles.reduce((sum, cycle) => sum + cycle.capturedFrames, 0)
        && a.monitoredFrames === a.cycles.reduce((sum, cycle) => sum + cycle.monitoredFrames, 0),
      'real microphone/monitor/cycles/reload/close cleanup incomplete')
      requireRoles('microphone-input', 'monitor-output', 'device-observations', 'screenshot'); break
    case 'microphoneRecovery':
      insist(a.deviceKind === 'physical' && a.denialObserved === true && a.disconnectObserved === true && a.errorRendered === true
        && a.recovered === true && positive(a.recoveredFrames) && a.tracksStopped === true
        && a.audioContextClosed === true && a.deviceReleased === true, 'microphone denial/disconnect/recovery/cleanup incomplete')
      requireRoles('device-observations', 'recovered-audio', 'screenshot'); break
    case 'silentOfflineInstall':
      insist(row.method === 'automated' && row.command.executableSha256 === artifact.sha256 && row.command.exitCode === 0
        && row.command.arguments.includes('/S') && row.command.arguments.includes('/currentuser')
        && a.installedPayloadVerified === true && a.registrationVerified === true && a.ownedUiAbsent === true,
      'actual silent offline EXE install missing'); requireRoles('installed-payload', 'registration', 'window-observations'); break
    default: throw new Error('Unsupported functional case.')
  }
  if (['separation', 'transcription', 'timedLyrics'].includes(id)) {
    insist(Array.isArray(row.models) && row.models.length > 0 && row.models.every(model =>
      typeof model.name === 'string' && model.name && hash(model.sha256) && positive(model.bytes)
      && resources.some(resource => resource.role === model.role && resource.sha256 === model.sha256 && resource.bytes === model.bytes)),
    'actual model identity/raw complete bytes missing')
  }
  if (['silentOfflineInstall', 'offlinePlayback', 'offlineFailureRecovery'].includes(id)) {
    const isolation = a.isolation
    const target = id === 'silentOfflineInstall'
      ? { program: row.command?.executable, programSha256: artifact.sha256 }
      : context?.installed
    insist(target && hash(target.programSha256)
      && isolation?.targetProgram === target.program && isolation.targetProgramSha256 === target.programSha256
      && Array.isArray(context?.lifetimes)
      && Date.parse(row.startedAt) >= Date.parse(context.startedAt)
      && Date.parse(row.completedAt) <= Date.parse(context.completedAt)
      && (id === 'silentOfflineInstall' || Date.parse(context.installed.verifiedAt) <= Date.parse(row.startedAt)),
    'offline target lacks independently verified installed/installer image context')
    const nativeCovers = (process, startedAt, completedAt) => context.lifetimes.some(lifetime =>
      sameLifetime(process, lifetime)
      && lifetime.program === target.program && lifetime.programSha256 === target.programSha256
      && time(lifetime.observedFrom) && time(lifetime.observedThrough)
      && Date.parse(lifetime.observedFrom) >= processStartedMs(process)
      && Date.parse(lifetime.observedFrom) >= Date.parse(context.startedAt)
      && Date.parse(lifetime.observedThrough) <= Date.parse(context.completedAt)
      && Date.parse(lifetime.observedFrom) <= Date.parse(startedAt)
      && Date.parse(lifetime.observedThrough) >= Date.parse(completedAt))
    const probes = [isolation.positive, isolation.negative]
    insist(probes.every(probe => probe?.program === target.program && probe.programSha256 === target.programSha256
      && time(probe.startedAt) && time(probe.completedAt)
      && Date.parse(probe.startedAt) >= Date.parse(row.startedAt)
      && Date.parse(probe.completedAt) >= Date.parse(probe.startedAt)
      && Date.parse(probe.completedAt) <= Date.parse(row.completedAt)
      && nativeCovers(probe, id === 'silentOfflineInstall' ? row.startedAt : probe.startedAt,
        id === 'silentOfflineInstall' ? row.completedAt : probe.completedAt))
      && sameLifetime(probes[0], probes[1])
      && Date.parse(probes[0].completedAt) <= Date.parse(isolation.denialStartedAt)
      && Date.parse(probes[1].startedAt) >= Date.parse(isolation.denialStartedAt)
      && time(isolation.filtersBeforeAt) && time(isolation.filtersAfterAt)
      && Date.parse(isolation.filtersBeforeAt) >= Date.parse(isolation.denialStartedAt)
      && Date.parse(isolation.filtersBeforeAt) <= Date.parse(probes[1].startedAt)
      && Date.parse(isolation.filtersAfterAt) >= Date.parse(probes[1].completedAt)
      && Date.parse(isolation.filtersAfterAt) <= Date.parse(row.completedAt),
    'offline probes/filters differ from exact installed lifetime or actual case interval')
    insist(isolation?.positive?.connected === true && isolation.negative?.connected === false
      && isolation.negative.nativeErrorCode === 10013 && isolation.negative.socketError === 'AccessDenied'
      && isolation.controlPlaneReachable === true && time(isolation.denialStartedAt)
      && Date.parse(isolation.denialStartedAt) >= Date.parse(row.startedAt)
      && time(isolation.restoredAt) && Date.parse(isolation.restoredAt) >= Date.parse(row.completedAt)
      && typeof isolation.targetProgram === 'string' && path.win32.isAbsolute(isolation.targetProgram)
      && Array.isArray(isolation.beforeFilters) && isolation.beforeFilters.length > 0
      && isolation.beforeFilters.every(rule => rule.program === isolation.targetProgram && rule.enabled === 'True'
        && rule.action === 'Block' && rule.direction === 'Outbound')
      && isDeepStrictEqual(isolation.beforeFilters, isolation.afterFilters) && isolation.restored === true
      && Array.isArray(isolation.errors) && isolation.errors.length === 0
      && (id !== 'silentOfflineInstall' || isolation.targetProgram === row.command.executable),
    'EXE actual pre-install/offline denial, positive control, unchanged target filters/control plane or restoration missing')
    if (id !== 'silentOfflineInstall') {
      const operation = a.operation
      const phases = id === 'offlinePlayback' ? ['playback'] : ['failure', 'recovery']
      insist(exact(operation, ['startedAt', 'completedAt', 'phases'])
        && time(operation.startedAt) && time(operation.completedAt)
        && Date.parse(operation.completedAt) > Date.parse(operation.startedAt)
        && Date.parse(operation.startedAt) >= Date.parse(row.startedAt)
        && Date.parse(operation.completedAt) <= Date.parse(row.completedAt)
        && Date.parse(operation.startedAt) >= Date.parse(isolation.filtersBeforeAt)
        && Date.parse(operation.startedAt) >= Date.parse(isolation.negative.completedAt)
        && Date.parse(operation.completedAt) <= Date.parse(isolation.filtersAfterAt)
        && Date.parse(operation.completedAt) <= Date.parse(isolation.restoredAt)
        && Array.isArray(operation.phases) && operation.phases.length === phases.length,
      `${id}: measured actual operation interval is not wholly under effective denial`)
      const outcomes = id === 'offlinePlayback'
        ? [{ rendered: a.rendered, started: a.started, ended: a.ended, elapsedMs: a.elapsedMs,
            framesRendered: a.framesRendered, sampleRate: a.sampleRate, channels: a.channels }]
        : [{ invalidInputRejected: a.invalidInputRejected, failedJobReported: a.failedJobReported },
            { appResponsiveAfter: a.appResponsiveAfter }]
      for (const [index, phase] of operation.phases.entries()) {
        const probe = phase?.denialProbe
        insist(exact(phase, ['phase', 'startedAt', 'completedAt', 'process', 'denialProbe', 'outcome'])
          && phase.phase === phases[index] && time(phase.startedAt) && time(phase.completedAt)
          && Date.parse(phase.completedAt) > Date.parse(phase.startedAt)
          && Date.parse(phase.startedAt) >= Date.parse(operation.startedAt)
          && Date.parse(phase.completedAt) <= Date.parse(operation.completedAt)
          && (!index || Date.parse(phase.startedAt) >= Date.parse(operation.phases[index - 1].completedAt))
          && exact(phase.process, ['pid', 'startTicks', 'program', 'programSha256'])
          && phase.process.program === target.program && phase.process.programSha256 === target.programSha256
          && sameLifetime(phase.process, probe) && probe.program === target.program && probe.programSha256 === target.programSha256
          && time(probe.startedAt) && time(probe.completedAt)
          && Date.parse(probe.startedAt) >= Date.parse(isolation.filtersBeforeAt)
          && Date.parse(probe.completedAt) >= Date.parse(probe.startedAt)
          && Date.parse(probe.completedAt) <= Date.parse(phase.startedAt)
          && probe.connected === false && probe.nativeErrorCode === 10013 && probe.socketError === 'AccessDenied'
          && nativeCovers(phase.process, probe.startedAt, phase.completedAt)
          && isDeepStrictEqual(phase.outcome, outcomes[index]),
        `${id}: actual ${phases[index]} outcome lacks its denied exact native process/phase binding`)
      }
      insist(operation.startedAt === operation.phases[0].startedAt
        && operation.completedAt === operation.phases.at(-1).completedAt
        && sameLifetime(operation.phases[0].process, isolation.positive)
        && isDeepStrictEqual(operation.phases[0].denialProbe, isolation.negative),
      `${id}: actual operation boundaries or initial positive/denied process differ`)
    }
    requireRoles('native-isolation', 'control-plane', 'isolation-cleanup')
  }
}

export async function verifyFunctionalEvidence(report, { provenance, artifacts, readEvidence }) {
  assertFunctionalEvidenceReferences(report)
  const used = new Set()
  for (const [check, ids] of Object.entries(FUNCTIONAL_CHECK_CASES)) {
    const artifact = check.startsWith('exe') ? artifacts.exe : artifacts.msix
    insist(artifact && positive(artifact.bytes) && hash(artifact.sha256), 'missing exact package')
    const receipt = JSON.parse((await boundRead(report.checkEvidence[check], readEvidence)).toString('utf8'))
    insist(receipt.schemaVersion === 1 && receipt.kind === 'karaoke-installed-functional-check'
      && receipt.status === 'measured' && Array.isArray(receipt.cases) && receipt.cases.length === ids.length
      && new Set(receipt.cases.map(row => row.id)).size === ids.length, 'raw functional check missing/ambiguous')
    assertBinding(receipt, report, provenance, artifact, check)
    assertInterval(receipt, provenance, report)
    for (const id of ids) {
      const entry = receipt.cases.find(row => row.id === id)
      insist(exact(entry, ['id', 'raw']) && !used.has(entry.raw.path), 'missing/duplicated raw case')
      used.add(entry.raw.path)
      const row = JSON.parse((await boundRead(entry.raw, readEvidence)).toString('utf8'))
      insist(row.schemaVersion === 1 && row.kind === 'karaoke-installed-case-observation', 'raw case kind/generation differs')
      assertBinding(row, report, provenance, artifact, check)
      assertInterval(row, provenance, report)
      insist(Date.parse(row.startedAt) >= Date.parse(receipt.startedAt)
        && Date.parse(row.completedAt) <= Date.parse(receipt.completedAt), 'raw case escapes check interval')
      insist(Array.isArray(row.resources) && row.resources.length > 0 && row.resources.length <= 64
        && new Set(row.resources.map(resource => resource.role)).size === row.resources.length, 'raw resource inventory missing/ambiguous')
      for (const resource of row.resources) {
        insist(exact(resource, ['role', 'path', 'bytes', 'sha256']) && typeof resource.role === 'string' && resource.role, 'resource role invalid')
        const { role, ...ref } = resource
        await boundRead(ref, readEvidence)
      }
      if (row.method === 'automated') {
        for (const channel of ['stdout', 'stderr']) {
          // Empty output is represented by a nonempty raw transport receipt, not
          // a fabricated command exit or a missing log.
          const bytes = await boundRead(row.command?.[channel], readEvidence)
          const transport = JSON.parse(bytes.toString('utf8'))
          insist(transport.channel === channel && typeof transport.text === 'string' && transport.eof === true
            && transport.truncated === false && transport.error === null, 'command transport incomplete')
        }
      }
      const context = ['silentOfflineInstall', 'offlinePlayback', 'offlineFailureRecovery'].includes(id)
        ? assertInstalledImageContext(report.observations?.exe, provenance, 'exe') : undefined
      assertFunctionalCaseObservation(row, id, row.resources, artifact, context)
    }
  }
}

// Shared production measurement writer. It records observations only and cannot
// issue reviewer acceptance, fill unavailable cases, or turn a workflow green.
export async function writeFunctionalMeasurement(root, directory, binding, check, rows, context) {
  insist(Object.hasOwn(FUNCTIONAL_CHECK_CASES, check), 'unknown measured check')
  const references = []
  async function write(name, value) {
    const absolute = await assertQaPath(root, path.join(directory, name))
    const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`)
    await writeFile(absolute, bytes, { flag: 'wx' })
    return { path: path.relative(root, absolute).replaceAll('\\', '/'), bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  for (const row of rows) {
    assertFunctionalCaseObservation(row, row.caseId, row.resources, binding.artifact, context)
    references.push({ id: row.caseId, raw: await write(`${check}-${row.caseId}.json`,
      { ...binding, ...row, schemaVersion: 1, kind: 'karaoke-installed-case-observation', check }) })
  }
  insist(isDeepStrictEqual(references.map(row => row.id).sort(), [...FUNCTIONAL_CHECK_CASES[check]].sort()), 'partial measured case set')
  const ref = await write(`${check}.json`, { ...binding, schemaVersion: 1, kind: 'karaoke-installed-functional-check',
    check, status: 'measured', startedAt: rows[0].startedAt, completedAt: rows.at(-1).completedAt, cases: references })
  // Re-read the actual persisted bytes before handing their identity to a caller.
  insist(createHash('sha256').update(await readFile(path.resolve(root, ref.path))).digest('hex') === ref.sha256, 'measurement readback differs')
  return ref
}
