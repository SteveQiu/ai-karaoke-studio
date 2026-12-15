import { spawn } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const STRICT_ACCEPTANCE_PROFILE = 'strict-native-v1'
export const STORE_ACCEPTANCE_PROFILE = 'store-functional-v1'

// Only canonical source approval selects a contract. Other records must agree;
// none is an alternate selector, and historical absence means strict only.
export function acceptanceProfile(record, kind) {
  const generations = {
    approval: [ [2, 3], 4 ], provenance: [ [undefined, 2], 3 ],
    capability: [ [2], 3 ], report: [ [undefined, 1], 2 ],
    attestation: [ [1], 2 ], observation: [ [undefined, 1], 2 ],
  }
  const pair = generations[kind]
  if (!pair || !record || typeof record !== 'object') throw new Error('Missing acceptance contract record.')
  if (Object.hasOwn(record, kind === 'capability' ? 'schemaVersion' : 'schema')) {
    throw new Error('Mixed acceptance schema discriminators.')
  }
  const schema = kind === 'capability' ? record.schema : record.schemaVersion
  if (pair[0].includes(schema) && !Object.hasOwn(record, 'acceptanceProfile')) return STRICT_ACCEPTANCE_PROFILE
  if (schema === pair[1] && record.acceptanceProfile === STORE_ACCEPTANCE_PROFILE
    && (!['approval', 'provenance', 'capability', 'report', 'attestation'].includes(kind) || record.target === 'full')) {
    return STORE_ACCEPTANCE_PROFILE
  }
  throw new Error(`Unsupported or mixed ${kind} acceptance schema/profile.`)
}

export function assertAcceptanceProfileBinding(approval, record, kind) {
  const selected = acceptanceProfile(approval, 'approval')
  if (acceptanceProfile(record, kind) !== selected) throw new Error(`Approval/${kind} acceptance profiles differ.`)
  return selected
}

export function releaseTarget(value = 'full') {
  if (!['full', 'exe'].includes(value)) throw new Error('--target requires full or exe.')
  return value
}

export function releaseTargets(target) {
  return releaseTarget(target) === 'exe' ? ['nsis'] : ['nsis', 'appx']
}

export function assertApprovalTarget(approval, target = 'full') {
  if (releaseTarget(approval.target) !== releaseTarget(target)) {
    throw new Error('Release target differs from the committed reviewer approval.')
  }

}

export function assertApprovalVersions(approval, version, target = 'full') {
  assertApprovalTarget(approval, target)
  acceptanceProfile(approval, 'approval')
  const storeVersion = [3, 4].includes(approval.schemaVersion) ? approval.msixVersion : approval.appxVersion
  if (approval.packageVersion !== version
    || (target === 'full' ? storeVersion !== `${version}.0` : storeVersion !== null)) {
    throw new Error('Approval version does not match package metadata and selected target.')
  }
}

export function approvalPackageFormat(approval) {
  acceptanceProfile(approval, 'approval')
  return releaseTarget(approval.target) === 'exe' ? null : [3, 4].includes(approval.schemaVersion) ? 'msix' : 'appx'
}

export function provenancePackageFormat(provenance) {
  acceptanceProfile(provenance, 'provenance')
  const expected = releaseTarget(provenance.target) === 'exe' ? null : 'msix'
  if (provenance.schemaVersion === undefined) {
    if (Object.hasOwn(provenance, 'storePackageFormat')) throw new Error('Legacy provenance cannot declare a new package format.')
    return expected === null ? null : 'appx'
  }
  if (![2, 3].includes(provenance.schemaVersion) || provenance.storePackageFormat !== expected) {
    throw new Error('Unsupported release provenance schema or Store package format.')
  }
  return expected
}

export function assertFreshPackagingApproval(approval, target) {
  assertApprovalTarget(approval, target)
  if (target === 'full' && approvalPackageFormat(approval) !== 'msix') {
    throw new Error('Fresh full packaging requires schema-3 strict or schema-4 Store-functional MSIX approval; historical APPX approval is not MSIX approval.')
  }
}

export function releaseArtifactNames(version, format) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || ![null, 'appx', 'msix'].includes(format)) {
    throw new Error('Invalid artifact version or package format.')
  }
  return [`Karaoke Studio-Setup-${version}.exe`,
    ...(format ? [`Karaoke Studio-Setup-${version}.${format}`] : [])]
}

export const PENDING_INSTALLER_ACCEPTANCE = Object.freeze({
  status: 'unexecuted',
  environment: 'disposable-windows-required',
  silentInstall: false,
  renderedUi: false,
  arp: false,
  uninstall: false,
})

function git(root, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout }))
  })
}

// The owned Windows probe binds the container itself, not an artifact permission.
export async function assertQaContainer(root, target) {
  const canonical = value => typeof value === 'string' && /^[a-z]:\\/i.test(value)
    && !value.slice(2).includes(':') && path.resolve(value) === value
  const samePath = (left, right) => left.toLowerCase() === right.toLowerCase()
  const sourceRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  if (process.platform !== 'win32' || !canonical(root) || !canonical(target)
    || path.basename(target) !== 'qa' || !samePath(target, path.join(root, 'qa'))
    || !samePath(root, process.cwd()) || !samePath(root, sourceRoot)) {
    throw new Error('Owned diagnostic QA container must be the canonical source repository root qa.')
  }
  let current = target
  while (current !== path.parse(current).root) {
    const info = await lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink()
      || !samePath(path.resolve(await realpath(current)), current)) {
      throw new Error('QA container ancestry contains a link, reparse point, or non-directory.')
    }
    current = path.dirname(current)
  }
  const repository = await git(root, ['rev-parse', '--show-toplevel'])
  const ignored = await git(root, ['check-ignore', '-v', '--', 'qa'])
  const tracked = await git(root, ['ls-files', '--', 'qa'])
  if (repository.code !== 0 || !repository.stdout.trim()
    || !samePath(path.resolve(repository.stdout.trim()), root)
    || ignored.code !== 0 || !ignored.stdout.trim()
    || ignored.stdout.split('\t')[0].split(':').at(-1).startsWith('!')
    || tracked.code !== 0 || tracked.stdout.trim()) {
    throw new Error('QA container must belong to the source repository and be ignored and untracked.')
  }
  return target
}

export async function assertQaPath(root, target) {
  const resolvedRoot = path.resolve(root)
  const absolute = path.resolve(target)
  const relative = path.relative(resolvedRoot, absolute)
  const components = relative.split(path.sep)
  if (components[0] !== 'qa' || components.length < 2 || relative.startsWith('..')
    || path.isAbsolute(relative) || components.some((item) =>
      !item || item.includes(':') || /[. ]$/.test(item))) {
    throw new Error('Fresh release candidate builds and evidence must be contained under root qa.')
  }
  let current = resolvedRoot
  for (const component of components) {
    current = path.join(current, component)
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())
        || (info.isFile() && info.nlink > 1)
        || path.resolve(await realpath(current)).toLowerCase() !== current.toLowerCase()) {
        throw new Error('QA path contains a link, reparse point, or unsafe file.')
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const ignored = await git(resolvedRoot, ['check-ignore', '-v', '--', relative])
  const tracked = await git(resolvedRoot, ['ls-files', '--', relative])
  if (ignored.code !== 0 || !ignored.stdout.trim()
    || ignored.stdout.split('\t')[0].split(':').at(-1).startsWith('!')
    || tracked.code !== 0 || tracked.stdout.trim()) {
    throw new Error(`QA path must be ignored and untracked: ${relative}.`)
  }
  return absolute
}
