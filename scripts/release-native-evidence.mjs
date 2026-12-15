import path from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { acceptanceProfile, STRICT_ACCEPTANCE_PROFILE, STORE_ACCEPTANCE_PROFILE } from './release-target-policy.mjs'

export function readOwnedTempObjectNameMeasurement(native, row) {
  const require = (condition, message) => { if (!condition) throw new Error(`Native namespace measurement: ${message}`) }
  const uint = value => Number.isInteger(value) && value >= 0 && value <= 4294967295
  const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  require(native?.classificationPolicy === 'file-id-device-or-directory-namespace-measurement-v3'
    && native.fileObjectTypeVerified === true && Number.isInteger(native.fileObjectTypeIndex)
    && native.fileObjectTypeIndex > 0 && native.fileObjectTypeIndex <= 65535
    && row?.objectTypeIndex === native.fileObjectTypeIndex && row.fileType === 0
    && row.win32Error === 0 && row.getFileTypeWin32Error === 0 && row.identityQuerySucceeded === false
    && row.fileId === null && row.identityRaw === null && Number.isInteger(row.identityWin32Error)
    && row.identityWin32Error >= -2147483648 && row.identityWin32Error <= 2147483647
    && typeof row.identityError === 'string' && row.identityError.length > 0
    && row.alternateIdentity === null && row.standardFile === null && uint(row.deviceCharacteristics)
    && uint(row.pid) && row.pid > 0 && uint(row.parentPid) && uint(row.observedParentPid)
    && uint(row.grantedAccess) && uint(row.attributes)
    && typeof row.handleValue === 'string' && /^[0-9a-f]{1,16}$/.test(row.handleValue)
    && BigInt(`0x${row.handleValue}`) > 0n && typeof row.startTicks === 'string'
    && /^[0-9]{1,19}$/.test(row.startTicks) && BigInt(row.startTicks) > 0n
    && row.deviceType === 0x22 && ['00000000', '00000103'].includes(row.deviceCallStatus)
    && row.deviceIoStatus === '00000000' && row.deviceReturnedBytes === '8'
    && row.deviceRequestRetained === false && row.error === null && row.outcome === 'unknown-file-type'
    && row.operation === 'NtQueryObject(ObjectNameInformation=1)'
    && Array.isArray(native.processes) && native.processes.some(p =>
      p.pid === row.pid && p.parentPid === row.parentPid && p.observedParentPid === row.observedParentPid
      && p.startTicks === row.startTicks)
    && (row.parentPid === 0 ? row.parentStartTicks === null : native.processes.some(p =>
      p.pid === row.parentPid && p.startTicks === row.parentStartTicks && typeof p.startTicks === 'string'
      && /^[0-9]{1,19}$/.test(p.startTicks) && BigInt(p.startTicks) > 0n && BigInt(p.startTicks) < BigInt(row.startTicks))),
  'same-snapshot held owner/device binding differs')
  require([native.startedAt, native.completedAt, row.beforeChainValidatedAt, row.afterChainValidatedAt,
    row.classificationChainValidatedAt].every(time)
    && Date.parse(row.beforeChainValidatedAt) >= Date.parse(native.startedAt)
    && Date.parse(row.afterChainValidatedAt) >= Date.parse(row.beforeChainValidatedAt)
    && Date.parse(row.classificationChainValidatedAt) >= Date.parse(row.afterChainValidatedAt)
    && Date.parse(row.classificationChainValidatedAt) <= Date.parse(native.completedAt), 'held chain interval differs')
  require(Array.isArray(row.objectName) && row.objectName.length > 0 && row.objectName.length <= 2, 'attempt bound differs')
  let capacity = 1024, prior = row.afterChainValidatedAt
  for (const [i, q] of row.objectName.entries()) {
    require(q?.attempt === i + 1 && q.informationClass === 1 && q.bufferBytes === capacity && capacity <= 8192
      && typeof q.bufferAddress === 'string' && /^[0-9a-f]{16}$/.test(q.bufferAddress)
      && BigInt(`0x${q.bufferAddress}`) > 0n && BigInt(`0x${q.bufferAddress}`) + BigInt(capacity) <= 18446744073709551615n
      && q.requestRetained === false && typeof q.callStatus === 'string' && /^[0-9a-f]{8}$/.test(q.callStatus)
      && uint(q.returnLength) && typeof q.raw === 'string' && q.raw.length === capacity * 2 && /^[0-9a-f]+$/.test(q.raw)
      && time(q.startedAt) && time(q.completedAt) && Date.parse(q.startedAt) >= Date.parse(prior)
      && Date.parse(q.completedAt) >= Date.parse(q.startedAt)
      && Date.parse(q.completedAt) <= Date.parse(row.classificationChainValidatedAt), 'attempt type/status/raw/interval differs')
    if (q.callStatus !== '00000000') {
      require(q.name === null && typeof q.error === 'string' && q.error.length > 0, 'failed query claims a name')
      if (i === row.objectName.length - 1) return { status: 'failed', name: null, classification: 'unresolved' }
      require(['c0000004', 'c0000023', '80000005'].includes(q.callStatus)
        && q.returnLength > capacity && q.returnLength <= 8192, 'unbounded or unjustified retry')
      capacity = q.returnLength; prior = q.completedAt; continue
    }
    require(i === row.objectName.length - 1 && q.error === null && q.returnLength >= 16
      && q.returnLength <= capacity, 'success length/error/retry differs')
    const raw = Buffer.from(q.raw, 'hex')
    const length = raw.readUInt16LE(0), maximum = raw.readUInt16LE(2), pointer = raw.readBigUInt64LE(8)
    const address = BigInt(`0x${q.bufferAddress}`)
    let name = ''
    if (length !== 0 || maximum !== 0 || pointer !== 0n) {
      require(length % 2 === 0 && maximum % 2 === 0 && length <= maximum && pointer % 2n === 0n
        && pointer >= address + 16n && pointer + BigInt(maximum) <= address + BigInt(capacity)
        && pointer + BigInt(length) <= address + BigInt(q.returnLength), 'UNICODE_STRING pointer/length escapes buffer')
      const offset = Number(pointer - address)
      name = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true }).decode(raw.subarray(offset, offset + length))
      require(!name.includes('\0'), 'embedded NUL')
    }
    require(typeof q.name === 'string' && q.name === name, 'decoded name differs from original UTF16 bytes')
    return { status: name ? 'measured' : 'empty', name, classification: 'unresolved' }
  }
}

export function hasCompleteOwnedTempHandleClassification(native) {
  const uint = value => Number.isSafeInteger(value) && value >= 0 && value <= 4294967295
  const counters = ['unknownFileTypes', 'resolvedUnknownFileTypes', 'unresolvedUnknownFileTypes',
    'unknownTypeIdentityMatches', 'unknownTypeOtherFiles', 'unknownTypeNonFilesystemDevices', 'unknownTypeDirectories']
  if (native?.classificationPolicy !== 'file-id-device-or-directory-namespace-measurement-v3'
    || !counters.every(key => uint(native[key]) && native[key] <= 8192)
    || native.unresolvedUnknownFileTypes !== 0 || native.unknownFileTypes !== native.resolvedUnknownFileTypes
    || native.resolvedUnknownFileTypes !== native.unknownTypeIdentityMatches + native.unknownTypeOtherFiles
      + native.unknownTypeNonFilesystemDevices + native.unknownTypeDirectories
    || !Array.isArray(native.handles) || !Array.isArray(native.files) || native.handles.length > 1024) return false
  const unknown = native.handles.filter(row => row?.fileType === 0)
  if (unknown.length !== native.unknownFileTypes
    || unknown.filter(row => row.outcome === 'matched-file').length !== native.unknownTypeIdentityMatches
    || unknown.filter(row => row.outcome === 'other-identity-file').length !== native.unknownTypeOtherFiles
    || unknown.filter(row => row.outcome === 'non-filesystem-device').length !== native.unknownTypeNonFilesystemDevices
    || unknown.filter(row => row.outcome === 'other-directory').length !== native.unknownTypeDirectories) return false
  return native.handles.every(row => isPositivelyClassifiedOwnedTempHandleRow(native, row))
}

function isPositivelyClassifiedOwnedTempHandleRow(native, row) {
  const uint = value => Number.isSafeInteger(value) && value >= 0 && value <= 4294967295
  const int32 = value => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647
  const identity = value => typeof value === 'string' && /^[0-9a-f]{48}$/.test(value)
    && !/^0{32}$/.test(value.slice(16))
  const deviceFields = ['deviceCallStatus', 'deviceIoStatus', 'deviceReturnedBytes', 'deviceType', 'deviceCharacteristics']
  const querySucceeded = query => ['00000000', '00000103'].includes(query.callStatus)
    && query.ioStatus === '00000000' && query.returnedBytes === '24'
  const fileQuery = (query, informationClass, row) => query?.informationClass === informationClass
    && query.requestRetained === false && typeof query.callStatus === 'string' && /^[0-9a-f]{8}$/.test(query.callStatus)
    && typeof query.ioStatus === 'string' && /^[0-9a-f]{8}$/.test(query.ioStatus)
    && /^(?:0|[1-9][0-9]?)$/.test(query.returnedBytes ?? '')
    && Number(query.returnedBytes) <= 24 && typeof query.returnedBytes === 'string'
    && typeof query.raw === 'string' && /^[0-9a-f]{48}$/.test(query.raw)
    && !(query.callStatus === '00000103' && query.ioStatus === '00000103')
    && [query.startedAt, query.completedAt].every(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
    && Date.parse(query.startedAt) >= Date.parse(row.afterChainValidatedAt)
    && Date.parse(query.completedAt) >= Date.parse(query.startedAt)
    && Date.parse(query.completedAt) <= Date.parse(row.classificationChainValidatedAt)
  const directory = raw => {
    const bytes = Buffer.from(raw, 'hex')
    return bytes.readBigInt64LE(0) >= 0n && bytes.readBigInt64LE(8) >= 0n
      && bytes.readUInt32LE(16) > 0 && bytes[20] <= 1 && bytes[21] === 1
  }
  // A namespace observation cannot replace full file identity.
  if (!row || row.objectName !== null || row.error !== null || row.deviceRequestRetained !== false
    || !int32(row.getFileTypeWin32Error)) return false
  const matched = identity(row.fileId) && native.files.some(file => file?.fileId === row.fileId)
  const noDeviceQuery = deviceFields.every(key => row[key] === null)
  const noFileQuery = row.alternateIdentity === null && row.standardFile === null
  if (row.fileType === 1) return row.outcome === 'matched-file' && row.win32Error === null && matched
    && row.identityQuerySucceeded === null && row.identityWin32Error === null
    && row.identityRaw === null && row.identityError === null && row.classificationChainValidatedAt === null
    && noDeviceQuery && noFileQuery
  if (row.fileType !== 0 || row.win32Error !== 0 || row.getFileTypeWin32Error !== 0
    || typeof row.classificationChainValidatedAt !== 'string'
    || !Number.isFinite(Date.parse(row.classificationChainValidatedAt))
    || Date.parse(row.classificationChainValidatedAt) < Date.parse(row.afterChainValidatedAt)
    || Date.parse(row.classificationChainValidatedAt) > Date.parse(native.completedAt)) return false
  if (row.identityQuerySucceeded === true) return int32(row.identityWin32Error) && row.identityError === null
    && identity(row.fileId) && row.identityRaw === row.fileId && noDeviceQuery && noFileQuery
    && row.operation === 'GetFileInformationByHandleEx(FileIdInfo=18)'
    && (row.outcome === 'matched-file' ? matched : row.outcome === 'other-identity-file' && !matched)
  if (!(row.identityQuerySucceeded === false
    && int32(row.identityWin32Error) && typeof row.identityError === 'string' && row.identityError.length > 0
    && row.identityRaw === null
    && ['00000000', '00000103'].includes(row.deviceCallStatus)
    && row.deviceIoStatus === '00000000' && row.deviceReturnedBytes === '8'
    && uint(row.deviceCharacteristics))) return false
  if ([0x12, 0x39, 0x3f].includes(row.deviceType)) return row.outcome === 'non-filesystem-device'
    && row.fileId === null && noFileQuery && row.operation === 'NtQueryVolumeInformationFile(FileFsDeviceInformation=4)'
  if (row.deviceType !== 0x22 || !fileQuery(row.alternateIdentity, 59, row)) return false
  if (querySucceeded(row.alternateIdentity)) return identity(row.fileId) && row.fileId === row.alternateIdentity.raw
    && row.standardFile === null && row.operation === 'NtQueryInformationFile(FileIdInformation=59)'
    && (row.outcome === 'matched-file' ? matched : row.outcome === 'other-identity-file' && !matched)
  if (row.alternateIdentity.callStatus === '00000000'
    || (row.alternateIdentity.callStatus === '00000103' && row.alternateIdentity.ioStatus === '00000000')) return false
  return row.outcome === 'other-directory' && row.fileId === null
    && fileQuery(row.standardFile, 5, row) && querySucceeded(row.standardFile) && directory(row.standardFile.raw)
    && Date.parse(row.standardFile.startedAt) >= Date.parse(row.alternateIdentity.completedAt)
    && row.operation === 'NtQueryInformationFile(FileStandardInformation=5)'
}

export function assertOwnedTempNativeObservation(observation, expected) {
  if (acceptanceProfile(observation, 'observation') !== STRICT_ACCEPTANCE_PROFILE
    || acceptanceProfile(observation?.result, 'observation') !== STRICT_ACCEPTANCE_PROFILE
    || Object.hasOwn(expected, 'acceptanceProfile') || Object.hasOwn(expected, 'schemaVersion')) {
    throw new Error('Strict native reader refuses another acceptance generation.')
  }
  return assertNativeObservation(observation, expected, false)
}

export function hasSafeStoreOwnedTempHandleObservations(native) {
  const counters = ['unknownFileTypes', 'resolvedUnknownFileTypes', 'unresolvedUnknownFileTypes',
    'unknownTypeIdentityMatches', 'unknownTypeOtherFiles', 'unknownTypeNonFilesystemDevices', 'unknownTypeDirectories']
  if (!counters.every(key => Number.isSafeInteger(native?.[key]) && native[key] >= 0 && native[key] <= 8192)
    || native.classificationPolicy !== 'file-id-device-or-directory-namespace-measurement-v3'
    || native.unknownFileTypes !== native.resolvedUnknownFileTypes + native.unresolvedUnknownFileTypes
    || native.resolvedUnknownFileTypes !== native.unknownTypeIdentityMatches + native.unknownTypeOtherFiles
      + native.unknownTypeNonFilesystemDevices + native.unknownTypeDirectories
    || !Array.isArray(native.handles) || !Array.isArray(native.files) || native.handles.length > 1024) return false
  const unknown = native.handles.filter(row => row?.fileType === 0)
  if (unknown.length !== native.unknownFileTypes
    || unknown.filter(row => row.outcome === 'matched-file').length !== native.unknownTypeIdentityMatches
    || unknown.filter(row => row.outcome === 'other-identity-file').length !== native.unknownTypeOtherFiles
    || unknown.filter(row => row.outcome === 'non-filesystem-device').length !== native.unknownTypeNonFilesystemDevices
    || unknown.filter(row => row.outcome === 'other-directory').length !== native.unknownTypeDirectories) return false
  const unresolved = native.handles.filter(row => row?.outcome === 'unknown-file-type')
  if (unresolved.length !== native.unresolvedUnknownFileTypes
    || unresolved.filter(row => row.objectName !== null).length > 16) return false
  try {
    return native.handles.every(row => {
      if (row?.outcome !== 'unknown-file-type') return isPositivelyClassifiedOwnedTempHandleRow(native, row)
      assertSafeUnresolvedHandle(native, row)
      return true
    })
  } catch { return false }
}

function assertSafeUnresolvedHandle(native, row) {
  const require = condition => { if (!condition) throw new Error('Malformed or unsafe unresolved native handle observation.') }
  const int32 = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647
  const uint = n => Number.isInteger(n) && n >= 0 && n <= 4294967295
  const absent = keys => keys.every(key => row[key] === null)
  require(row.fileType === 0 && row.error === null && row.fileId === null && row.deviceRequestRetained === false
    && int32(row.getFileTypeWin32Error) && row.win32Error === row.getFileTypeWin32Error
    && row.alternateIdentity === null && row.standardFile === null)
  if (row.getFileTypeWin32Error !== 0) {
    require(row.operation === 'DuplicateHandle' && absent(['identityQuerySucceeded', 'identityWin32Error',
      'identityRaw', 'identityError', 'classificationChainValidatedAt', 'deviceCallStatus', 'deviceIoStatus',
      'deviceReturnedBytes', 'deviceType', 'deviceCharacteristics', 'objectName']))
    return
  }
  require(row.identityQuerySucceeded === false && int32(row.identityWin32Error) && row.identityRaw === null
    && typeof row.identityError === 'string' && row.identityError.length > 0
    && typeof row.classificationChainValidatedAt === 'string' && Number.isFinite(Date.parse(row.classificationChainValidatedAt))
    && Date.parse(row.classificationChainValidatedAt) >= Date.parse(row.afterChainValidatedAt)
    && Date.parse(row.classificationChainValidatedAt) <= Date.parse(native.completedAt)
    && /^[0-9a-f]{8}$/.test(row.deviceCallStatus) && /^[0-9a-f]{8}$/.test(row.deviceIoStatus)
    && typeof row.deviceReturnedBytes === 'string' && /^[0-8]$/.test(row.deviceReturnedBytes)
    && !(['00000000', '00000103'].includes(row.deviceCallStatus) && row.deviceIoStatus === '00000103'))
  const deviceMeasured = ['00000000', '00000103'].includes(row.deviceCallStatus)
    && row.deviceIoStatus === '00000000' && row.deviceReturnedBytes === '8'
  if (!deviceMeasured) {
    // A returned failure is a retained observation, never positive exclusion.
    // Success with a malformed byte count is not a classification-only failure.
    require(!(['00000000', '00000103'].includes(row.deviceCallStatus) && row.deviceIoStatus === '00000000')
      && row.deviceType === null && row.deviceCharacteristics === null && row.objectName === null
      && row.operation === 'NtQueryVolumeInformationFile(FileFsDeviceInformation=4)')
    return
  }
  require(uint(row.deviceType) && uint(row.deviceCharacteristics) && ![0x12, 0x39, 0x3f].includes(row.deviceType))
  if (row.deviceType === 0x22) readOwnedTempObjectNameMeasurement(native, row)
  else require(row.objectName === null && row.operation === 'NtQueryVolumeInformationFile(FileFsDeviceInformation=4)')
}

export function assertStoreObservationBinding(observation, expected) {
  if (acceptanceProfile(observation, 'observation') !== STORE_ACCEPTANCE_PROFILE
    || expected?.schemaVersion !== 2 || expected.acceptanceProfile !== STORE_ACCEPTANCE_PROFILE
    || !['runId', 'runAttempt'].every(key => typeof expected[key] === 'string'
      && /^[1-9][0-9]*$/.test(expected[key]) && observation[key] === expected[key])
    || !isDeepStrictEqual(observation.expected, expected)
    || observation.error || observation.cleanupError || observation.exitError
    || observation.fileQueryDiagnosticError || observation.fileQueryDiagnostic?.truncated
    || observation.exitConfirmed !== true || observation.exitCode !== 0 || observation.stderr !== ''
    || typeof observation.stdout !== 'string'
    || !['stdout', 'stderr'].every((key) => {
      const capture = observation[`${key}Capture`]
      return typeof observation[key] === 'string' && capture?.eof === true
        && capture.truncated === false && capture.error === null
        && capture.limit === (key === 'stdout' ? 2097152 : 65536)
        && capture.bytes === Buffer.byteLength(observation[key]) && capture.bytes <= capture.limit
    })
    || observation.termination?.exitConfirmed !== true || observation.termination.ownerRetained !== false
    || observation.termination.killRequests !== 0 || observation.termination.wholeTreeExitVerified !== false
    || !Array.isArray(observation.termination.errors) || observation.termination.errors.length
    || !Array.isArray(observation.terminationAttempts) || observation.terminationAttempts.length !== 1
    || !isDeepStrictEqual(observation.terminationAttempts[0], observation.termination)
    || !Number.isFinite(Date.parse(observation.startedAt)) || !Number.isFinite(Date.parse(observation.completedAt))
    || Date.parse(observation.completedAt) < Date.parse(observation.startedAt)
    || Date.parse(observation.completedAt) - Date.parse(observation.startedAt) > 25000) {
    throw new Error('Store lifecycle transport/run/collector exit binding incomplete.')
  }
  const native = JSON.parse(observation.stdout)
  if (acceptanceProfile(native, 'observation') !== STORE_ACCEPTANCE_PROFILE
    || !['runId', 'runAttempt'].every(key => native[key] === expected[key])
    || !Number.isSafeInteger(observation.collector?.pid) || observation.collector.pid <= 0
    || typeof observation.collector.startTicks !== 'string' || !/^[1-9][0-9]{17}$/.test(observation.collector.startTicks)
    || BigInt(observation.collector.startTicks) < BigInt(Date.parse(observation.startedAt) - 1) * 10000n + 621355968000000000n
    || BigInt(observation.collector.startTicks) > BigInt(Date.parse(native.startedAt) + 1) * 10000n + 621355968000000000n
    || ![observation.termination.startedAt, observation.termination.completedAt].every(value =>
      typeof value === 'string' && Number.isFinite(Date.parse(value))
      && Date.parse(value) >= Date.parse(observation.startedAt) && Date.parse(value) <= Date.parse(observation.completedAt))
    || Date.parse(observation.termination.completedAt) < Date.parse(observation.termination.startedAt)) {
    throw new Error('Store native DTO generation/run differs.')
  }
  return native
}

export function assertStoreOwnedTempNativeObservation(observation, expected) {
  const native = assertStoreObservationBinding(observation, expected)
  const unresolved = native.unresolvedUnknownFileTypes > 0
  if (!isDeepStrictEqual(native, observation.lifecycleResult)
    || native.lifecycleStatus !== 'measured' || !Array.isArray(native.lifecycleErrors) || native.lifecycleErrors.length
    || !isDeepStrictEqual(native.failureReasons, unresolved ? ['classification-unresolved'] : [])
    || (unresolved ? native.complete !== false || native.phase !== 'partial-owned-handles'
      || native.coverage !== 'incomplete' || typeof native.error !== 'string' || !native.error
      || Object.hasOwn(observation, 'result')
      : native.complete !== true || native.phase !== 'complete' || native.error !== null)
    || observation.classificationStatus !== (unresolved ? 'NOT VERIFIED' : 'verified')
    || !Array.isArray(native.processes) || !Array.isArray(native.handles)
    || native.processes.some(p => !Number.isSafeInteger(p.observedParentPid) || p.observedParentPid < 0
      || p.observedParentPid > 4294967295 || (p.parentPid !== 0 && p.observedParentPid !== p.parentPid))
    || native.handles.some(row => !native.processes.some(p => p.pid === row.pid
      && p.startTicks === row.startTicks && p.parentPid === row.parentPid && p.observedParentPid === row.observedParentPid)
      || (row.parentPid === 0 ? row.parentStartTicks !== null
        : !native.processes.some(p => p.pid === row.parentPid && p.startTicks === row.parentStartTicks))
      || Date.parse(row.afterChainValidatedAt) < Date.parse(row.beforeChainValidatedAt))
    || !hasSafeStoreOwnedTempHandleObservations(native)) {
    throw new Error('Store lifecycle collection unsafe, classification accounting malformed, or diagnostic-only evidence.')
  }
  return assertNativeObservation(observation, expected, true)
}

export function nativeReaderForProfile(profile = STRICT_ACCEPTANCE_PROFILE) {
  if (profile === STRICT_ACCEPTANCE_PROFILE) return assertOwnedTempNativeObservation
  if (profile === STORE_ACCEPTANCE_PROFILE) return assertStoreOwnedTempNativeObservation
  throw new Error('Unknown trusted native acceptance profile.')
}

function assertNativeObservation(observation, expected, store) {
  const native = store ? observation?.lifecycleResult : observation?.result
  const objectNamespaceMeasurements = (Array.isArray(native?.handles) ? native.handles : [])
    .filter(row => row?.objectName != null).slice(0, 16).map(row => {
      try { return { pid: row.pid, handleValue: row.handleValue, ...readOwnedTempObjectNameMeasurement(native, row) } }
      catch (error) { return { pid: row.pid, handleValue: row.handleValue, status: 'invalid', error: error.message } }
    })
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
    || observation.exitConfirmed !== true || observation.stdoutCapture?.eof !== true || observation.stderrCapture?.eof !== true
    || observation.stdoutCapture.truncated || observation.stderrCapture.truncated
    || observation.stdoutCapture.error || observation.stderrCapture.error
    || !Number.isSafeInteger(observation.collector?.pid) || observation.collector.pid <= 0
    || !ticks(observation.collector?.startTicks)
    || !/^[0-9a-f]{64}$/.test(observation.collector?.programSha256 ?? '')
    || !isDeepStrictEqual(observation.expectedCollector, {
      program: observation.collector?.program, programSha256: observation.collector?.programSha256 })
    || observation.acceptedOwnership !== false || !isDeepStrictEqual(observation.expected, expected)
    || typeof observation.stdout !== 'string' || Buffer.byteLength(observation.stdout) > 2097152
    || !isDeepStrictEqual(JSON.parse(observation.stdout), native)
    || native?.kind !== 'owned-temp-native-observation'
    || (!store && (native.complete !== true || native.error !== null || native.phase !== 'complete'))
    || native.ownership !== 'unproven-stream-association' || native.fileIdKind !== 'FILE_ID_INFO-volume64-file128-le'
    || native.fileTimeEpoch !== '1601-01-01' || native.root !== path.win32.join(expected.outputRoot, 'temp')
    || !Array.isArray(processes) || !processes.length || processes.length > 64
    || new Set(processes.map(row => row.pid)).size !== processes.length
    || processes[0].pid !== expected.pid || processes[0].parentPid !== 0
    || !ticks(processes[0].startTicks) || processes[0].startTicks !== expected.startTicks
    || !processes.every((row, index) => Number.isSafeInteger(row.pid) && row.pid > 0 && row.pid <= 4294967295 && ticks(row.startTicks)
      && row.program.toLowerCase() === expected.program.toLowerCase() && row.packageFullName === expected.packageFullName
      && BigInt(row.startTicks) >= BigInt(expected.startTicks)
      && row.tempEnvironmentVerified === true && row.environmentTemp === native.root && row.environmentTmp === native.root
      && (index === 0 || processes.slice(0, index).some(parent =>
        parent.pid === row.parentPid && BigInt(row.startTicks) > BigInt(parent.startTicks))))
    || !Number.isSafeInteger(native.inspectedOwnedHandles) || native.inspectedOwnedHandles < 0
    || native.inspectedOwnedHandles > 8192 || native.unreadableOwnedDiskHandles !== 0
    || native.requestNonce !== expected.nonce || native.fileObjectTypeVerified !== true
    || !Number.isInteger(native.fileObjectTypeIndex) || native.fileObjectTypeIndex <= 0 || native.fileObjectTypeIndex > 65535
    || ((!store || native.complete) && native.coverage !== 'same-snapshot-file-type-owned-handles-rechecked-not-creator-proof')
    || native.handleTableScanComplete !== true || native.fileCensusRechecked !== true || native.processLifetimesRechecked !== true
    || native.duplicateFailures !== 0 || !(store
      ? hasSafeStoreOwnedTempHandleObservations(native) : hasCompleteOwnedTempHandleClassification(native))
    || !['skippedNonFileHandles', 'duplicateSuccesses', 'otherDiskFiles', 'nonDiskFiles']
      .every(key => Number.isSafeInteger(native[key]) && native[key] >= 0)
    || !Array.isArray(native.handles) || native.handles.length > 1024
    || new Set(native.handles.map(row => `${row?.pid}:${row?.handleValue}`)).size !== native.handles.length
    || native.inspectedOwnedHandles !== native.skippedNonFileHandles + native.duplicateSuccesses
    || native.duplicateSuccesses !== native.otherDiskFiles + native.nonDiskFiles + native.handles.length
    || native.handles.some(row => row.objectTypeIndex !== native.fileObjectTypeIndex
      || typeof row.handleValue !== 'string' || !/^[1-9a-f][0-9a-f]{0,15}$/.test(row.handleValue)
      || !['grantedAccess', 'attributes'].every(key => Number.isSafeInteger(row[key]) && row[key] >= 0 && row[key] <= 4294967295)
      || !processes.some(owner => owner.pid === row.pid && owner.startTicks === row.startTicks
        && owner.parentPid === row.parentPid && owner.observedParentPid === row.observedParentPid)
      || (row.parentPid === 0 ? row.parentStartTicks !== null
        : !processes.some(owner => owner.pid === row.parentPid && owner.startTicks === row.parentStartTicks))
      || ![row.beforeChainValidatedAt, row.afterChainValidatedAt].every(value =>
        typeof value === 'string' && Number.isFinite(Date.parse(value)) && Date.parse(value) >= Date.parse(native.startedAt)
        && Date.parse(value) <= Date.parse(native.completedAt))
      || Date.parse(row.afterChainValidatedAt) < Date.parse(row.beforeChainValidatedAt))
    || !Array.isArray(native.files) || native.files.length > 256
    || new Set(native.files.map(row => row.fileId)).size !== native.files.length
    || new Set(native.files.map(row => row.path.toLowerCase())).size !== native.files.length
    || !native.files.every(row => path.win32.dirname(row.path) === native.root
      && /^[0-9a-f]{48}$/.test(row.fileId) && !/^0{32}$/.test(row.fileId.slice(16))
      && row.links === 1 && Number.isSafeInteger(row.bytes) && row.bytes >= 0
      && ticks(row.creationTicks) && ticks(row.writeTicks) && ticks(row.accessTicks)
      && Array.isArray(row.handleOwners) && row.handleOwners.length <= 64
      && new Set(row.handleOwners.map(owner => owner.pid)).size === row.handleOwners.length
      && row.handleOwners.every(owner => processes.some(process => sameProcess(owner, process))
        && native.handles.some(handle => handle.pid === owner.pid && handle.startTicks === owner.startTicks
          && handle.handleValue === owner.handleValue && handle.fileId === row.fileId)))
    || ![observation.startedAt, observation.completedAt, native.startedAt, native.completedAt]
      .every(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
    || Date.parse(native.startedAt) < Date.parse(observation.startedAt)
    || Date.parse(native.completedAt) > Date.parse(observation.completedAt)
    || Date.parse(native.completedAt) < Date.parse(native.startedAt)
    || Date.parse(native.completedAt) - Date.parse(native.startedAt) > 10000) {
    throw new Error('Native temporary observation is incomplete or differs from the original caller snapshot/raw witness.',
      { cause: { objectNamespaceMeasurements } })
  }
  // Returning a structurally bound observation is NOT installed/native ownership
  // acceptance: even an owned open handle does not identify the stream creator.
  return native
}

export function assertOwnedDiagnosticOutput(result, expected) {
  const output = result?.output
  const stream = result?.resource?.stream
  const hasStream = typeof stream === 'string' && stream.length > 0
  const close = result?.attempts?.at(-1)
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
  const restored = value => census(value) && census(lifecycle.baseline)
    && isDeepStrictEqual([...value.files].sort((a, b) => a.path.localeCompare(b.path)),
      [...lifecycle.baseline.files].sort((a, b) => a.path.localeCompare(b.path)))
  const streamDelta = census(lifecycle?.stream) && census(lifecycle?.baseline)
    ? lifecycle.stream.files.filter(file => !lifecycle.baseline.files.some(before =>
      before.path === file.path || before.fileId === file.fileId)) : []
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
    || lifecycle?.schemaVersion !== 2 || lifecycle.contract !== 'immutable-startup-baseline-request-delta-final-native-empty-after-exit'
    || lifecycle.baselineCreator !== 'UNKNOWN'
    || lifecycle.nativeOwnershipAccepted !== false || lifecycle.phase !== 'probe-complete'
    || lifecycle.failedPhase !== undefined || lifecycle.cleanupFailedPhase !== undefined
    || !isDeepStrictEqual(lifecycle, result.cleanup?.lifecycle)
    || !census(lifecycle.baseline)
    || !restored(lifecycle.beforeResource) || !restored(lifecycle.final)
    || lifecycle.entireTempRootEmpty !== (lifecycle.final.files.length === 0)
    || !rows(output.beforeFiles, output.outputRoot) || !rows(output.streamFiles, output.tempRoot)
    || output.streamFiles.some(row => row.directory) || output.streamFiles.length > 32
    || (result.resource?.success === true && result.resource.httpStatusCode === 200 && !hasStream)
    || (stream !== undefined && !hasStream)
    || (hasStream
      ? output.streamFiles.length !== 1 || close?.method !== 'IO.close'
        || !census(lifecycle.stream) || !census(lifecycle.streamAfterRead) || !restored(lifecycle.afterClose)
        || !isDeepStrictEqual(lifecycle.stream.files, lifecycle.streamAfterRead.files)
        || streamDelta.length !== 1 || streamDelta[0].path !== output.streamFiles[0].path
        || streamDelta[0].bytes !== String(output.streamFiles[0].bytes)
        || !lifecycle.baseline.files.every(before => lifecycle.stream.files.some(file => isDeepStrictEqual(before, file)))
        || lifecycle.streamContent?.handle !== stream || lifecycle.streamContent?.path !== streamDelta[0].path
        || lifecycle.streamContent?.bytes !== output.streamFiles[0].bytes || lifecycle.streamContent.bytes <= 0
        || lifecycle.streamContent.bytes > 2097152 || lifecycle.streamContent.eof !== true
        || lifecycle.streamContentComparison?.handle !== stream
        || lifecycle.streamContentComparison.path !== lifecycle.streamContent.path
        || lifecycle.streamContentComparison.streamBytes !== lifecycle.streamContent.bytes
        || lifecycle.streamContentComparison.fileBytes !== lifecycle.streamContent.bytes
        || lifecycle.streamContentComparison.streamSha256 !== lifecycle.streamContent.sha256
        || lifecycle.streamContentComparison.fileSha256 !== lifecycle.streamContent.sha256
        || lifecycle.streamContentComparison.eof !== true
        || !/^[0-9a-f]{64}$/.test(lifecycle.streamContent.sha256)
        || lifecycle.streamContent.attribution !== 'fresh-identity-content-match-before-matching-close-not-creator-proof'
        || Date.parse(lifecycle.stream.completedAt) > Date.parse(close.startedAt)
        || Date.parse(lifecycle.afterClose.startedAt) < Date.parse(close.completedAt)
        || close.params?.handle !== stream || close.error !== undefined
        || typeof close.startedAt !== 'string' || typeof close.completedAt !== 'string'
        || !Number.isFinite(Date.parse(close.startedAt)) || !Number.isFinite(Date.parse(close.completedAt))
        || Date.parse(close.completedAt) < Date.parse(close.startedAt)
      : output.streamFiles.length !== 0)
    || result.cleanup?.requestDeltaRemoved !== true || result.cleanup?.outputContained !== true
    || !rows(result.cleanup?.outputFiles, output.outputRoot)
    || result.cleanup.outputFiles.filter(row => row.path.startsWith(`${output.tempRoot}\\`)).length !== lifecycle.final.files.length
    || !lifecycle.final.files.every(file => result.cleanup.outputFiles.some(row =>
      !row.directory && row.path === file.path && String(row.bytes) === file.bytes))) {
    throw new Error('Owned diagnostic output roots/readback/temp-file cleanup differ or are unknown.')
  }
  return output
}

export function assertOwnedTempLifecycleMeasurements(attempt, result, expected, trustedProfile = STRICT_ACCEPTANCE_PROFILE) {
  const readNative = nativeReaderForProfile(trustedProfile)
  const lifecycle = result.output.lifecycle
  const hasStream = typeof result.resource?.stream === 'string' && result.resource.stream.length > 0
  const phases = hasStream ? ['baseline', 'before-resource', 'stream-held', 'after-close', 'resources-destroyed']
    : ['baseline', 'before-resource', 'resources-destroyed']
  const fields = { baseline: 'baseline', 'before-resource': 'beforeResource', 'stream-held': 'stream',
    'after-close': 'afterClose', 'resources-destroyed': 'final' }
  const allocation = result.attempts?.find(row => row.method === 'Network.loadNetworkResource')
  const close = result.attempts?.find(row => row.method === 'IO.close')
  if (!Array.isArray(attempt.nativeCheckpoints) || attempt.nativeCheckpoints.length !== phases.length
    || !Array.isArray(lifecycle.checkpoints) || lifecycle.checkpoints.length !== phases.length
    || ![allocation?.startedAt, allocation?.completedAt, ...(hasStream ? [close?.startedAt, close?.completedAt] : [])]
      .every(value => Number.isFinite(Date.parse(value)))) {
    throw new Error('Complete held native lifecycle measurements required.')
  }
  let baseline
  const sameFiles = (left, right) => left.length === right.length && left.every(file => right.some(other =>
    ['path', 'fileId', 'bytes', 'links', 'creationTicks', 'writeTicks', 'accessTicks'].every(key => file[key] === other[key])))
  for (const [index, phase] of phases.entries()) {
    const sample = attempt.nativeCheckpoints[index]
    const state = sample.state
    const checkpoint = lifecycle.checkpoints[index]
    const native = readNative(sample.native, expected)
    if (state?.phase !== phase || state.nonce !== expected.nonce || state.startTicks !== expected.startTicks
      || state.released !== false || checkpoint.phase !== phase
      || !isDeepStrictEqual(state.census, lifecycle[fields[phase]])
      || sample.release?.phase !== phase || sample.release.released !== true
      || sample.release.nonce !== expected.nonce || sample.release.startTicks !== expected.startTicks
      || !isDeepStrictEqual(sample.release.census, state.census)
      || Date.parse(native.startedAt) < Date.parse(state.census.completedAt)
      || Date.parse(native.startedAt) < Date.parse(checkpoint.startedAt)
      || Date.parse(native.completedAt) > Date.parse(checkpoint.releasedAt)
      || !Number.isFinite(Date.parse(checkpoint.startedAt)) || !Number.isFinite(Date.parse(checkpoint.releasedAt)))
      throw new Error(`Held native checkpoint binding/interval differs: ${phase}`)
    if ((index > 0 && Date.parse(checkpoint.startedAt) < Date.parse(lifecycle.checkpoints[index - 1].releasedAt))
      || (['baseline', 'before-resource'].includes(phase) && Date.parse(native.completedAt) > Date.parse(allocation?.startedAt))
      || (phase === 'stream-held' && (Date.parse(native.startedAt) < Date.parse(allocation?.completedAt)
        || Date.parse(native.completedAt) > Date.parse(close?.startedAt)))
      || (phase === 'after-close' && Date.parse(native.startedAt) < Date.parse(close?.completedAt))
      || (phase === 'resources-destroyed' && (![result.cleanup?.destroyedAt, result.cleanup?.sessionClearedAt]
        .every(value => Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.parse(native.startedAt))))) {
      throw new Error(`Native resource/close/destruction order differs: ${phase}`)
    }
    if (native.files.length !== state.census.files.length || !native.files.every(file =>
      state.census.files.some(row => row.path === file.path && row.bytes === String(file.bytes)
        && BigInt(row.birthtimeNs) / 100n + 116444736000000000n === BigInt(file.creationTicks)
        && BigInt(row.mtimeNs) / 100n + 116444736000000000n === BigInt(file.writeTicks)))) {
      throw new Error(`Native/Node file identities are distinct but path/size/times must corroborate: ${phase}`)
    }
    if (!baseline) baseline = native.files
    if (phase === 'stream-held') {
      const delta = native.files.filter(file => !baseline.some(before => before.path === file.path || before.fileId === file.fileId))
      const allocatedAt = Date.parse(result.attempts?.find(row => row.method === 'Network.loadNetworkResource')?.startedAt)
      if (state.streamHandle !== result.resource.stream || sample.release.streamHandle !== state.streamHandle
        || delta.length !== 1 || delta[0].path !== lifecycle.streamContent.path
        || !Number.isFinite(allocatedAt)
        || BigInt(delta[0].creationTicks) < BigInt(allocatedAt) * 10000n + 116444736000000000n
        || BigInt(delta[0].creationTicks) >= BigInt(Date.parse(native.completedAt) + 1) * 10000n + 116444736000000000n
        || !sameFiles(baseline, native.files.filter(file => !delta.includes(file)))
        || !delta[0].handleOwners.length || !delta[0].handleOwners.every(owner => native.handles.some(row =>
          row.pid === owner.pid && row.startTicks === owner.startTicks && row.handleValue === owner.handleValue
          && row.fileId === delta[0].fileId && row.outcome === 'matched-file'))) {
        throw new Error('Fresh stream file/native user/matching handle/immutable baseline proof incomplete.')
      }
    } else if (!sameFiles(baseline, native.files)) {
      throw new Error(`Native immutable baseline changed or request delta remains: ${phase}`)
    }
  }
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
    || result.cleanup.viewAllocated !== true || result.cleanup.sessionAllocated !== true
    || result.cleanup.workSettled !== true || !Array.isArray(result.cleanup.unclosedStreams) || result.cleanup.unclosedStreams.length
    || typeof expected.nonce !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(expected.nonce ?? '') || result.nonce !== expected.nonce
    || result.url !== url || result.csp !== csp || result.documentUrl !== documentUrl
    || !Number.isSafeInteger(binding?.pid) || binding.pid <= 0 || binding.pid !== expected.pid
    || typeof binding.startTicks !== 'string' || !/^[1-9][0-9]{17}$/.test(binding.startTicks) || binding.startTicks !== expected.startTicks
    || !Number.isFinite(binding.processCreationTime)
    || Math.abs(binding.processCreationTime - Number(BigInt(binding.startTicks) - 621355968000000000n) / 10000) > 1
    || !samePath(binding.profile, expected.profile) || !samePath(binding.program, expected.program)
    || binding.packageFullName !== expected.packageFullName || !binding.packageFullName
    || !/^[0-9a-f]{64}$/.test(binding.programSha256 ?? '') || binding.programSha256 !== expected.programSha256
    || !Number.isInteger(binding.webContentsId) || binding.webContentsId <= 0
    || !Number.isSafeInteger(binding.rendererPid) || binding.rendererPid <= 0 || binding.rendererPid === binding.pid
    || !Number.isFinite(binding.rendererCreationTime) || binding.rendererCreationTime < binding.processCreationTime
    || typeof binding.targetId !== 'string' || !binding.targetId || typeof binding.frameId !== 'string' || !binding.frameId
    || !Array.isArray(result.attempts) || result.attempts.length < 4 || result.attempts.length > 517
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
      ? result.attempts.length < 6 || result.attempts.at(-1).method !== 'IO.close'
        || result.attempts.at(-1).params?.handle !== result.resource.stream
        || !result.attempts.slice(4, -1).every(attempt => attempt.method === 'IO.read'
          && attempt.params?.handle === result.resource.stream && attempt.params?.size === 65536)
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
