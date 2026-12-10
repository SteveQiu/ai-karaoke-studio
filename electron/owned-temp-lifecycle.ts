import { lstat, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'

export type TempFileObservation = {
  path: string; fileId: string; bytes: string; birthtimeNs: string; mtimeNs: string; ctimeNs: string
}
export type TempCensus = {
  startedAt: string; completedAt?: string; files: TempFileObservation[]; error?: string
  identityKind: 'node-stat-dev-ino-not-native-ownership'
}

// These identities detect a changed/reused baseline, but never assert a creator,
// owning PID, or native FILE_ID_INFO. Keep them separate from native witnesses.
export async function censusOwnedTemp(root: string): Promise<TempCensus> {
  const result: TempCensus = { startedAt: new Date().toISOString(), files: [],
    identityKind: 'node-stat-dev-ino-not-native-ownership' }
  const deadline = Date.now() + 2000
  try {
    const info = await lstat(root)
    if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(root)).toLowerCase() !== root.toLowerCase()) {
      throw new Error('Temporary census root type/alias refused.')
    }
    const identities = new Set<string>()
    for await (const entry of await opendir(root)) {
      if (result.files.length >= 256) throw new Error('Temporary census exceeds 256 entries.')
      if (Date.now() > deadline) throw new Error('Temporary census deadline exceeded.')
      const file = path.join(root, entry.name)
      const before = await lstat(file, { bigint: true })
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.ino === 0n
        || (await realpath(file)).toLowerCase() !== file.toLowerCase()) throw new Error('Temporary file type/link/identity refused.')
      const row = { path: file, fileId: `${before.dev}:${before.ino}`, bytes: String(before.size),
        birthtimeNs: String(before.birthtimeNs), mtimeNs: String(before.mtimeNs), ctimeNs: String(before.ctimeNs) }
      const after = await lstat(file, { bigint: true })
      if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size
        || after.birthtimeNs !== before.birthtimeNs || after.mtimeNs !== before.mtimeNs
        || after.ctimeNs !== before.ctimeNs || after.nlink !== 1n || !after.isFile()) {
        throw new Error('Temporary file identity/timestamps changed during census.')
      }
      if (identities.has(row.fileId)) throw new Error('Temporary file identity alias refused.')
      identities.add(row.fileId)
      result.files.push(row)
    }
    if (Date.now() > deadline) throw new Error('Temporary census deadline exceeded.')
  } catch (error) {
    result.error = String(error)
  }
  result.completedAt = new Date().toISOString()
  return result
}

export function requireValidTempCensus(census: TempCensus) {
  if (census.error || !census.completedAt) throw new Error('Temporary census incomplete.')
}

export function separateTempBaseline(baseline: TempCensus, current: TempCensus) {
  // Preservation is not ownership or emptiness. Whole-root emptiness is a
  // separate native observation after the app and known child lifetimes exit.
  requireValidTempCensus(baseline)
  requireValidTempCensus(current)
  for (const before of baseline.files) {
    const after = current.files.find(file => file.path === before.path)
    if (!after || Object.keys(before).some(key =>
      before[key as keyof TempFileObservation] !== after[key as keyof TempFileObservation])) {
      throw new Error('Immutable startup baseline changed; creator remains unknown and cleanup is refused.')
    }
  }
  const delta = current.files.filter(file => !baseline.files.some(before =>
    before.path === file.path || before.fileId === file.fileId))
  if (current.files.length !== baseline.files.length + delta.length) {
    throw new Error('Baseline identity/path reuse refused.')
  }
  return delta
}

export function requireBaselineRestored(baseline: TempCensus, current: TempCensus) {
  if (separateTempBaseline(baseline, current).length) throw new Error('Request resource delta remains; no files deleted.')
}

export function requireFreshStreamCensus(baseline: TempCensus, stream: TempCensus) {
  const delta = separateTempBaseline(baseline, stream)
  if (!delta.length || delta.length > 32 || delta.some(file => BigInt(file.bytes) <= 0n)) {
    throw new Error('Actual fresh regular Chromium IO temporary file census is incomplete.')
  }
  return delta
}
