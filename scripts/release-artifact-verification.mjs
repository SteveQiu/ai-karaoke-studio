import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { spawn } from 'node:child_process'
import { lstat, readFile, realpath, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import { verifyPinnedNsisPolicy } from './windows-installer-policy.mjs'
import {
  approvalPackageFormat, assertApprovalTarget, assertApprovalVersions, assertQaPath, PENDING_INSTALLER_ACCEPTANCE,
  provenancePackageFormat, releaseArtifactNames, releaseTarget, releaseTargets,
  acceptanceProfile, assertAcceptanceProfileBinding, STORE_ACCEPTANCE_PROFILE,
} from './release-target-policy.mjs'
import { assertMsixIdentity, MSIX_KITS_SHA256, MSIX_MAKEAPPX_PATH, MSIX_TOOLSET, verifyActualMsix } from './windows-store-package.mjs'
import { assertDevelopmentMsixSigning, DEVELOPMENT_MSIX_SIGNING } from './windows-msix-signing.mjs'
import { assertOwnedNetworkDiagnostic, nativeReaderForProfile, assertStoreObservationBinding, assertOwnedTempLifecycleMeasurements } from './release-native-evidence.mjs'
import { assertFunctionalEvidenceReferences, verifyFunctionalEvidence } from './release-functional-evidence.mjs'

const require = createRequire(import.meta.url)
const asar = require('@electron/asar')

export class ArtifactVerificationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ArtifactVerificationError'
    this.exitCode = 5
  }
}

export async function hashFile(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

export async function readPackageMetadata(root) {
  const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  const packageLock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'))
  const lockVersion = packageLock.version ?? packageLock.packages?.['']?.version
  const rootLockVersion = packageLock.packages?.['']?.version ?? lockVersion
  if (!packageJson.version || packageJson.version !== lockVersion
    || packageJson.version !== rootLockVersion) {
    throw new ArtifactVerificationError('package.json and package-lock.json versions differ.')
  }
  return { packageJson, packageLock, version: packageJson.version }
}

export const PACKAGE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/

export function releaseVersionDirectory(root, version) {
  if (!PACKAGE_VERSION_PATTERN.test(version)) {
    throw new ArtifactVerificationError('Release version folder is not a safe package version.')
  }
  const releaseRoot = path.resolve(root, 'release')
  const versionDir = path.resolve(releaseRoot, version)
  if (path.dirname(versionDir) !== releaseRoot || path.basename(versionDir) !== version) {
    throw new ArtifactVerificationError('Release version folder escapes the release directory.')
  }
  return versionDir
}

function captured(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0
      ? resolve(stdout.trim())
      : reject(new ArtifactVerificationError(stderr.trim() || `${command} failed.`)))
  })
}

function capturedBuffer(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout = []
    let stderr = ''
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0
      ? resolve(Buffer.concat(stdout))
      : reject(new ArtifactVerificationError(stderr.trim() || `${command} failed.`)))
  })
}

function gitQuiet(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(true)
      else if (code === 1) resolve(false)
      else reject(new ArtifactVerificationError(stderr.trim() || 'git failed.'))
    })
  })
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ArtifactVerificationError(`${label} must be an object.`)
  }
  const actual = Object.keys(value).sort()
  const allowed = [...expected].sort()
  if (JSON.stringify(actual) !== JSON.stringify(allowed)) {
    throw new ArtifactVerificationError(`${label} contains missing or unknown fields.`)
  }
}

const APPROVAL_PATH_PREFIX = '.squad/approvals/'
const TANK_EVIDENCE_PREFIXES = ['.squad/agents/tank/', '.squad/decisions/inbox/']
const APPROVAL_COMMIT_PATHS = [APPROVAL_PATH_PREFIX, ...TANK_EVIDENCE_PREFIXES]
const PROTECTED_SOURCE_PATHS = [
  '.github/workflows/build-nsis-toolchain.yml',
  '.github/workflows/windows-owned-temp-diagnostic.yml',
  '.gitattributes',
  '.gitignore',
  '.squad/reviewers.json',
  'README.md',
  'index.html',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.electron.json',
  'tsconfig.node.json',
  'vite.config.ts',
  'electron',
  'src',
  'build',
  'scripts',
  '.squad/skills',
  '.copilot/skills',
]

function safeRepositoryPath(root, relative, label) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)
    || relative.includes('\0') || relative.includes('\\') || relative.includes(':')
    || relative.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new ArtifactVerificationError(`${label} must be a repository-relative path.`)
  }
  const absolute = path.resolve(root, relative)
  const prefix = `${path.resolve(root)}${path.sep}`.toLowerCase()
  if (!absolute.toLowerCase().startsWith(prefix)) {
    throw new ArtifactVerificationError(`${label} escapes the repository.`)
  }
  return absolute
}

const SAFE_COMMITTED_FILE_ATTRIBUTES = [
  'filter',
  'ident',
  'working-tree-encoding',
  'text',
  'eol',
]

const GIT_ENVIRONMENT_OVERRIDES = [
  'GIT_DIR',
  'GIT_COMMON_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_ATTR_SOURCE',
  'GIT_ATTR_NOSYSTEM',
  'GIT_CONFIG_NOSYSTEM',
]

function assertSafeGitEnvironment() {
  const override = GIT_ENVIRONMENT_OVERRIDES.find((name) => process.env[name] !== undefined)
  if (override) {
    throw new ArtifactVerificationError(
      `Git repository or attribute environment override is not allowed: ${override}.`,
    )
  }
}

function parseAttributeRecords(buffer, label) {
  const records = buffer.toString('utf8').split('\0')
  const paths = new Map()
  for (let index = 0; index + 2 < records.length; index += 3) {
    const relative = records[index]
    const attribute = records[index + 1]
    if (!relative || !SAFE_COMMITTED_FILE_ATTRIBUTES.includes(attribute)) {
      throw new ArtifactVerificationError(`${label} has invalid Git attribute output.`)
    }
    const attributes = paths.get(relative) ?? new Map()
    if (attributes.has(attribute)) {
      throw new ArtifactVerificationError(`${label} has ambiguous Git attributes.`)
    }
    attributes.set(attribute, records[index + 2])
    paths.set(relative, attributes)
  }
  return paths
}

function attributePatternMatches(pattern, relative) {
  if (!/^[A-Za-z0-9._/*?-]+$/.test(pattern) || pattern.startsWith('!')) {
    throw new ArtifactVerificationError(
      `Git attributes use an unsupported protected-source pattern: ${pattern}.`,
    )
  }
  const target = pattern.includes('/') ? relative : path.posix.basename(relative)
  let expression = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]
    if (character === '*' && pattern[index + 1] === '*') {
      expression += '.*'
      index += 1
    } else if (character === '*') {
      expression += '[^/]*'
    } else if (character === '?') {
      expression += '[^/]'
    } else {
      expression += character.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    }
  }
  return new RegExp(`${expression}$`).test(target)
}

function parseCommittedAttributePolicy(content, relative, label) {
  const attributes = new Map(SAFE_COMMITTED_FILE_ATTRIBUTES.map((name) => [name, 'unspecified']))
  const text = content.toString('utf8')
  if (text.includes('\0')) {
    throw new ArtifactVerificationError('Committed Git attributes contain a NUL byte.')
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const tokens = line.split(/\s+/)
    const pattern = tokens.shift()
    if (pattern.startsWith('[attr]')) {
      throw new ArtifactVerificationError('Git attribute macros are not allowed.')
    }
    const relevant = tokens.filter((token) => {
      const name = token.replace(/^[-!]/, '').split('=', 1)[0]
      return SAFE_COMMITTED_FILE_ATTRIBUTES.includes(name)
    })
    if (!relevant.length || !attributePatternMatches(pattern, relative)) continue
    for (const token of relevant) {
      const marker = token[0]
      const body = ['-', '!'].includes(marker) ? token.slice(1) : token
      const separator = body.indexOf('=')
      const name = separator === -1 ? body : body.slice(0, separator)
      const value = marker === '-' ? 'unset'
        : marker === '!' ? 'unspecified'
          : separator === -1 ? 'set' : body.slice(separator + 1)
      attributes.set(name, value)
    }
  }
  assertSafeAttributeState(attributes, label)
  return attributes
}

function assertSafeAttributeState(attributes, label) {
  for (const attribute of ['filter', 'ident', 'working-tree-encoding']) {
    if (attributes.get(attribute) !== 'unset') {
      throw new ArtifactVerificationError(
        `${label} does not explicitly disable Git content transform: ${attribute}.`,
      )
    }
  }
  const text = attributes.get('text')
  const eol = attributes.get('eol')
  if (!((text === 'set' && ['lf', 'crlf'].includes(eol))
    || (text === 'unset' && eol === 'unset'))) {
    throw new ArtifactVerificationError(
      `${label} does not explicitly declare a safe Git text/EOL policy.`,
    )
  }
}

async function configuredFilterDrivers(root) {
  const output = await new Promise((resolve, reject) => {
    const child = spawn('git', [
      'config', '--null', '--name-only', '--get-regexp',
      '^filter\\..*\\.(clean|smudge|process|required)$',
    ], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const stdout = []
    let stderr = ''
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0 || code === 1) resolve(Buffer.concat(stdout))
      else reject(new ArtifactVerificationError(stderr.trim() || 'git config failed.'))
    })
  })
  return new Set(output.toString('utf8').split('\0').filter(Boolean).map((key) => {
    const match = key.toLowerCase().match(/^filter\.(.+)\.(?:clean|smudge|process|required)$/)
    return match?.[1]
  }).filter(Boolean))
}

async function committedAttributeFile(root, commit) {
  const treeLine = (await capturedBuffer(
    'git', ['ls-tree', '-z', commit, '--', '.gitattributes'], root,
  )).toString('utf8')
  const match = treeLine.match(/^100(?:644|755) blob ([0-9a-f]{40})\t\.gitattributes\0$/)
  if (!match) throw new ArtifactVerificationError('Git attributes are not committed.')
  return capturedBuffer('git', ['cat-file', 'blob', match[1]], root)
}

async function committedAttributes(root, commit, relative, label) {
  return parseCommittedAttributePolicy(
    await committedAttributeFile(root, commit),
    relative,
    label,
  )
}

async function effectiveAttributes(root, relativePaths, label) {
  const output = await capturedBuffer('git', [
    'check-attr', '-z', ...SAFE_COMMITTED_FILE_ATTRIBUTES, '--', ...relativePaths,
  ], root)
  return parseAttributeRecords(output, label)
}

async function assertSafeCommittedFileAttributes(root, relative, commit, label) {
  assertSafeGitEnvironment()
  const committed = await committedAttributes(root, commit, relative, label)
  const effective = (await effectiveAttributes(root, [relative], label)).get(relative)
  if (!effective) throw new ArtifactVerificationError(`${label} has no Git attribute state.`)
  for (const attribute of SAFE_COMMITTED_FILE_ATTRIBUTES) {
    const committedValue = committed.get(attribute)
    const effectiveValue = effective.get(attribute)
    if (committedValue !== effectiveValue) {
      throw new ArtifactVerificationError(
        `${label} has locally overridden or inherited Git attribute: ${attribute}.`,
      )
    }
  }
  const drivers = await configuredFilterDrivers(root)
  if (drivers.has(effective.get('filter')?.toLowerCase())) {
    throw new ArtifactVerificationError(
      `${label} has an ambiguous configured Git filter driver: ${effective.get('filter')}.`,
    )
  }
  return committed
}

function textNormalizationAuthorized(attributes) {
  return attributes.get('text') === 'set'
    && (attributes.get('eol') === 'lf' || attributes.get('eol') === 'crlf')
    && attributes.get('filter') === 'unset'
    && attributes.get('ident') === 'unset'
    && attributes.get('working-tree-encoding') === 'unset'
}

function isLfCanonicalText(blob) {
  return !blob.includes(0x00) && !blob.includes(0x0d)
}

function uniformCrlfCheckout(blob) {
  let lineFeeds = 0
  for (const byte of blob) if (byte === 0x0a) lineFeeds += 1
  const checkout = Buffer.allocUnsafe(blob.length + lineFeeds)
  let offset = 0
  for (const byte of blob) {
    if (byte === 0x0a) checkout[offset++] = 0x0d
    checkout[offset++] = byte
  }
  return checkout
}

function worktreeMatchesCommittedBlob(content, blob, attributes) {
  if (!textNormalizationAuthorized(attributes)) return content.equals(blob)
  if (!isLfCanonicalText(blob)) return false
  return content.equals(blob) || content.equals(uniformCrlfCheckout(blob))
}

function worktreeMismatchReason(content, blob, attributes) {
  if (!textNormalizationAuthorized(attributes) || !isLfCanonicalText(blob)) {
    return 'content differs from committed bytes'
  }
  let crlf = 0
  let loneCr = 0
  let bareLf = 0
  let doubledCr = false
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== 0x0d) {
      if (content[index] === 0x0a) bareLf += 1
      continue
    }
    if (content[index + 1] === 0x0d) doubledCr = true
    if (content[index + 1] === 0x0a) {
      crlf += 1
      index += 1
    } else {
      loneCr += 1
    }
  }
  if (doubledCr) return 'malformed EOL conversion'
  if (crlf > 0 && bareLf > 0) return 'mixed EOL'
  if (loneCr > 0) return 'lone CR'
  return 'content differs from the authorized checkout'
}

async function exactPhysicalFile(root, relative, label) {
  const absolute = safeRepositoryPath(root, relative, label)
  const rootReal = await realpath(root)
  let cursor = root
  for (const component of relative.split('/')) {
    const names = await readdir(cursor)
    if (!names.includes(component)) {
      throw new ArtifactVerificationError(
        `${label} path case or identity is not canonical: ${relative}.`,
      )
    }
    cursor = path.join(cursor, component)
    let info
    try { info = await lstat(cursor) } catch (error) {
      if (error.code === 'ENOENT') {
        throw new ArtifactVerificationError(`${label} is missing: ${relative}.`)
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      throw new ArtifactVerificationError(`${label} contains a symlink or reparse point: ${relative}.`)
    }
    if (cursor === absolute && !info.isFile()) {
      throw new ArtifactVerificationError(`${label} is not a regular worktree file: ${relative}.`)
    }
    if (info.nlink > 1 && info.isFile()) {
      throw new ArtifactVerificationError(`${label} has ambiguous hard links: ${relative}.`)
    }
  }
  const resolved = await realpath(absolute)
  const prefix = `${rootReal}${path.sep}`.toLowerCase()
  if (!resolved.toLowerCase().startsWith(prefix)) {
    throw new ArtifactVerificationError(`${label} resolves outside the repository.`)
  }
  return { absolute, info: await lstat(absolute) }
}

async function readValidatedWorktreeFile(root, relative, label, blob, attributes) {
  const physical = await exactPhysicalFile(root, relative, label)
  const content = await readFile(physical.absolute)
  const after = await lstat(physical.absolute)
  if (!after.isFile() || after.isSymbolicLink() || after.nlink > 1
    || after.dev !== physical.info.dev || after.ino !== physical.info.ino
    || after.size !== physical.info.size
    || Math.trunc(after.mtimeMs) !== Math.trunc(physical.info.mtimeMs)) {
    throw new ArtifactVerificationError(`${label} changed while it was being validated: ${relative}.`)
  }
  if (textNormalizationAuthorized(attributes) && !isLfCanonicalText(blob)) {
    throw new ArtifactVerificationError(
      `${label} committed text is not LF-canonical: ${relative}.`,
    )
  }
  if (!worktreeMatchesCommittedBlob(content, blob, attributes)) {
    throw new ArtifactVerificationError(
      `${label} physical bytes differ from committed content (${worktreeMismatchReason(content, blob, attributes)}): ${relative}.`,
    )
  }
  return {
    absolute: physical.absolute,
    content,
    size: after.size,
    mtimeMs: Math.trunc(after.mtimeMs),
    sha256: createHash('sha256').update(content).digest('hex'),
  }
}

async function assertCanonicalCommittedFile(root, relative, commit, label) {
  const attributes = await assertSafeCommittedFileAttributes(root, relative, commit, label)
  const treeLine = (await capturedBuffer(
    'git', ['ls-tree', '-z', commit, '--', relative], root,
  )).toString('utf8')
  const match = treeLine.match(/^100(644|755) blob ([0-9a-f]{40})\t([^\0]+)\0$/)
  if (!match || match[3] !== relative) {
    throw new ArtifactVerificationError(`${label} is not an exact tracked regular file: ${relative}.`)
  }
  const index = (await capturedBuffer(
    'git', ['ls-files', '--stage', '-z', '--', relative], root,
  )).toString('utf8')
  const indexMatch = index.match(/^100(644|755) ([0-9a-f]{40}) 0\t([^\0]+)\0$/)
  if (!indexMatch || indexMatch[3] !== relative
    || indexMatch[1] !== match[1] || indexMatch[2] !== match[2]) {
    throw new ArtifactVerificationError(`${label} index differs from the committed blob: ${relative}.`)
  }
  const trackedCase = await captured('git', ['ls-files', '--full-name', '--', relative], root)
  if (trackedCase !== relative || indexMatch[3] !== relative) {
    throw new ArtifactVerificationError(`${label} path case is not canonical: ${relative}.`)
  }
  const ignored = await new Promise((resolve, reject) => {
    const child = spawn('git', ['check-ignore', '--quiet', '--', relative], {
      cwd: root, windowsHide: true, stdio: 'ignore',
    })
    child.on('error', reject)
    child.on('close', (code) => resolve(code === 0))
  })
  if (ignored) throw new ArtifactVerificationError(`${label} is ignored: ${relative}.`)
  const blob = await capturedBuffer('git', ['cat-file', 'blob', match[2]], root)
  const worktree = await readValidatedWorktreeFile(root, relative, label, blob, attributes)
  return {
    absolute: worktree.absolute,
    content: blob,
    objectId: match[2],
    sha256: createHash('sha256').update(blob).digest('hex'),
  }
}

const APPROVAL_KEYS = [
  'schemaVersion', 'kind', 'reviewer', 'verdict', 'packageVersion', 'appxVersion',
  'branch', 'targetCommit', 'source', 'evidence', 'createdAt', 'expiresAt',
]
const REVIEWER_REGISTRY_PATH = '.squad/reviewers.json'

function canonicalRegistryValue(value) {
  return value.normalize('NFKC').trim().toLowerCase()
}

function validateRegistryEntry(entry, fields, label) {
  exactKeys(entry, fields, label)
  for (const field of fields) {
    const value = entry[field]
    if (typeof value !== 'string' || !value || value !== value.trim()
      || value !== value.normalize('NFKC') || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new ArtifactVerificationError('Reviewer registry contains invalid entries.')
    }
    if (field === 'email' && !/^[^\s<>@]+@[^\s<>@]+$/.test(value)) {
      throw new ArtifactVerificationError('Reviewer registry contains invalid entries.')
    }
  }
}

function assertUniqueRegistryFields(entries, fields) {
  for (const field of fields) {
    const seen = new Set()
    for (const entry of entries) {
      const canonical = canonicalRegistryValue(entry[field])
      if (seen.has(canonical)) {
        throw new ArtifactVerificationError('Reviewer registry contains ambiguous identities.')
      }
      seen.add(canonical)
    }
  }
}

function validateReviewerRegistry(registry) {
  for (const reviewer of registry.reviewers) {
    validateRegistryEntry(
      reviewer, ['identity', 'role', 'name', 'email'], 'Reviewer registry entry',
    )
  }
  const committers = registry.approvalPolicy.allowedCommitters
  for (const committer of committers) {
    validateRegistryEntry(committer, ['identity', 'name', 'email'], 'Allowed committer')
  }
  for (const value of [
    registry.approvalPolicy.reviewerIdentity,
    registry.approvalPolicy.requiredTrailers['Reviewed-by'],
    registry.approvalPolicy.requiredTrailers['Reviewer-Role'],
  ]) {
    if (typeof value !== 'string' || !value || value !== value.trim()
      || value !== value.normalize('NFKC') || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new ArtifactVerificationError('Reviewer registry contains invalid policy.')
    }
  }
  assertUniqueRegistryFields(registry.reviewers, ['identity', 'name', 'email'])
  assertUniqueRegistryFields(committers, ['identity', 'name', 'email'])

  for (const reviewer of registry.reviewers) {
    const reviewerValues = ['identity', 'name', 'email']
      .map((field) => canonicalRegistryValue(reviewer[field]))
    for (const committer of committers) {
      const committerValues = ['identity', 'name', 'email']
        .map((field) => canonicalRegistryValue(committer[field]))
      if (reviewerValues.some((value, index) => value === committerValues[index])
        && (reviewer.identity !== committer.identity
          || reviewer.name !== committer.name
          || reviewer.email !== committer.email)) {
        throw new ArtifactVerificationError('Reviewer registry contains ambiguous mappings.')
      }
    }
  }
}

function parseCommitTrailers(message) {
  const lines = String(message).replace(/\r\n/g, '\n').split('\n')
  while (lines.at(-1) === '') lines.pop()
  const trailers = []
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line) break
    const match = line.match(/^([^:\s][^:]*):[ \t]+(.+)$/)
    if (!match) break
    trailers.unshift({ key: match[1], value: match[2].trim() })
  }
  return trailers
}

async function readReviewerPolicy(root, commit) {
  const registryFile = await assertCanonicalCommittedFile(
    root, REVIEWER_REGISTRY_PATH, commit, 'Reviewer registry',
  )
  let registry
  try { registry = JSON.parse(registryFile.content.toString('utf8')) } catch {
    throw new ArtifactVerificationError('Reviewer registry is invalid.')
  }
  exactKeys(registry, ['schemaVersion', 'reviewers', 'approvalPolicy'], 'Reviewer registry')
  exactKeys(
    registry.approvalPolicy,
    ['reviewerIdentity', 'requiredTrailers', 'allowedCommitters'],
    'Reviewer approval policy',
  )
  if (registry.schemaVersion !== 1 || !Array.isArray(registry.reviewers)
    || registry.reviewers.length === 0 || !Array.isArray(registry.approvalPolicy.allowedCommitters)
    || registry.approvalPolicy.allowedCommitters.length === 0) {
    throw new ArtifactVerificationError('Reviewer registry schema or policy is invalid.')
  }
  exactKeys(
    registry.approvalPolicy.requiredTrailers,
    ['Reviewed-by', 'Reviewer-Role'],
    'Required reviewer trailers',
  )
  validateReviewerRegistry(registry)
  const reviewer = registry.reviewers.find(
    (entry) => entry.identity === registry.approvalPolicy.reviewerIdentity,
  )
  if (!reviewer || !reviewer.identity || !reviewer.role || !reviewer.name || !reviewer.email
    || registry.approvalPolicy.requiredTrailers['Reviewed-by']
      !== `${reviewer.identity} <${reviewer.email}>`
    || registry.approvalPolicy.requiredTrailers['Reviewer-Role'] !== reviewer.role) {
    throw new ArtifactVerificationError('Reviewer registry policy is inconsistent.')
  }
  return { registry, reviewer, sha256: registryFile.sha256 }
}

export async function validateApproval(root, approvalPath, {
  now = new Date(),
  expectedSource,
  expectedBranch,
  expectedHead,
  expectedTarget = 'full',
  maxAgeMs = 7 * 24 * 60 * 60 * 1000,
} = {}) {
  if (!approvalPath) throw new ArtifactVerificationError('Reviewer approval evidence is required.')
  const relativeApproval = String(approvalPath).replaceAll('\\', '/')
  if (!relativeApproval.startsWith(APPROVAL_PATH_PREFIX)) {
    throw new ArtifactVerificationError('Approval must use the repository approval path.')
  }
  const approvalCommit = expectedHead ?? await captured('git', ['rev-parse', 'HEAD'], root)
  const parents = (await captured('git', ['rev-list', '--parents', '-n', '1', approvalCommit], root))
    .split(/\s+/).slice(1)
  if (parents.length !== 1) {
    throw new ArtifactVerificationError('Approval commit must have exactly one target parent.')
  }
  const [parent] = parents
  await assertCanonicalCommittedFile(root, '.gitattributes', approvalCommit, 'Git attributes')
  const approvalFile = await assertCanonicalCommittedFile(
    root, relativeApproval, approvalCommit, 'Approval',
  )
  const reviewerPolicy = await readReviewerPolicy(root, approvalCommit)
  const absolute = approvalFile.absolute
  let approval
  try {
    approval = JSON.parse(approvalFile.content.toString('utf8'))
  } catch {
    throw new ArtifactVerificationError('Reviewer approval evidence is missing or invalid.')
  }
  const approvalKeys = [3, 4].includes(approval.schemaVersion)
    ? APPROVAL_KEYS.map(key => key === 'appxVersion' ? 'msixVersion' : key) : APPROVAL_KEYS
  if (approval.schemaVersion === 4) approvalKeys.push('acceptanceProfile')
  exactKeys(approval, Object.hasOwn(approval, 'target') ? [...approvalKeys, 'target'] : approvalKeys, 'Approval')
  assertApprovalTarget(approval, expectedTarget)
  exactKeys(approval.reviewer, ['identity', 'role'], 'Approval reviewer')
  exactKeys(approval.source, ['sha256', 'fileCount'], 'Approval source')
  acceptanceProfile(approval, 'approval')
  if (![2, 3, 4].includes(approval.schemaVersion) || approval.kind !== 'karaoke-release-approval'
    || approval.verdict !== 'APPROVE') {
    throw new ArtifactVerificationError('Approval schema, kind, or verdict is invalid.')
  }
  const configured = reviewerPolicy.reviewer
  if (approval.reviewer.identity !== configured.identity
    || approval.reviewer.role !== configured.role) {
    throw new ArtifactVerificationError('Approval reviewer does not match repository reviewer configuration.')
  }
  const format = '%an%x00%ae%x00%cn%x00%ce%x00%B'
  const commitIdentity = (await captured('git', ['show', '-s', `--format=${format}`, approvalCommit], root)).split('\0')
  const [authorName, authorEmail, committerName, committerEmail, message = ''] = commitIdentity
  const trailers = parseCommitTrailers(message)
  const requiredTrailers = reviewerPolicy.registry.approvalPolicy.requiredTrailers
  const exactTrailer = (key) => trailers.filter((trailer) => trailer.key === key)
  const requiredKeys = Object.keys(requiredTrailers)
  const confusingTrailer = trailers.some(({ key }) => {
    if (requiredKeys.includes(key)) return false
    if (!/^[\x21-\x7e]+$/.test(key)) return true
    const folded = key.toLowerCase()
    return requiredKeys.some((required) => folded.includes(required.toLowerCase()))
  })
  const committerAllowed = reviewerPolicy.registry.approvalPolicy.allowedCommitters.some(
    (entry) => entry.name === committerName && entry.email === committerEmail,
  )
  if (authorName !== configured.name || authorEmail !== configured.email
    || !committerAllowed || confusingTrailer
    || exactTrailer('Reviewed-by').length !== 1
    || exactTrailer('Reviewed-by')[0].value !== requiredTrailers['Reviewed-by']
    || exactTrailer('Reviewer-Role').length !== 1
    || exactTrailer('Reviewer-Role')[0].value !== requiredTrailers['Reviewer-Role']) {
    throw new ArtifactVerificationError('Approval commit reviewer provenance is invalid.')
  }
  const targetAuthor = await captured('git', ['show', '-s', '--format=%ae', parent], root)
  if (targetAuthor.toLowerCase() === configured.email.toLowerCase()) {
    throw new ArtifactVerificationError('Source and approval commits must have different authors.')
  }
  const changed = (await captured('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', parent, approvalCommit], root))
    .split(/\r?\n/).filter(Boolean)
  if (!changed.length || changed.some((entry) =>
    !APPROVAL_COMMIT_PATHS.some((prefix) => entry.startsWith(prefix)))) {
    throw new ArtifactVerificationError('Approval commit changes product or release implementation files.')
  }
  const { version } = await readPackageMetadata(root)
  assertApprovalVersions(approval, version, expectedTarget)
  const branch = expectedBranch ?? await captured('git', ['branch', '--show-current'], root)
  if (!branch || approval.branch !== branch || approval.targetCommit !== parent
    || !/^[0-9a-f]{40}$/i.test(approval.targetCommit)) {
    throw new ArtifactVerificationError('Approval branch or target-parent identity does not match.')
  }
  const source = await snapshotProtectedCommit(root, parent)
  if (approval.source.sha256 !== source.sha256
    || approval.source.fileCount !== source.files.length) {
    throw new ArtifactVerificationError('Approval source aggregate or protected file count differs.')
  }
  const createdAt = Date.parse(approval.createdAt)
  const expiresAt = Date.parse(approval.expiresAt)
  const current = now.getTime()
  if (!Number.isFinite(createdAt) || !Number.isFinite(expiresAt)
    || createdAt > current + 60_000 || expiresAt <= createdAt || current > expiresAt
    || current - createdAt > maxAgeMs) {
    throw new ArtifactVerificationError('Approval is stale, expired, or has invalid timestamps.')
  }
  if (!Array.isArray(approval.evidence) || approval.evidence.length === 0) {
    throw new ArtifactVerificationError('Approval must reference reviewer-owned evidence.')
  }
  const names = new Set()
  for (const item of approval.evidence) {
    exactKeys(item, [
      'name', 'path', 'sha256', 'status', 'passed', 'total', 'createdAt',
    ], 'Approval evidence item')
    if (typeof item.name !== 'string' || !item.name || names.has(item.name)
      || item.status !== 'passed' || !Number.isInteger(item.passed)
      || !Number.isInteger(item.total) || item.total <= 0 || item.passed !== item.total
      || !/^[0-9a-f]{64}$/.test(item.sha256 ?? '')) {
      throw new ArtifactVerificationError('Approval evidence status or pass counts are invalid.')
    }
    names.add(item.name)
    const evidenceCreatedAt = Date.parse(item.createdAt)
    if (!Number.isFinite(evidenceCreatedAt) || evidenceCreatedAt > createdAt
      || createdAt - evidenceCreatedAt > maxAgeMs) {
      throw new ArtifactVerificationError(`Approval evidence is stale: ${item.name}.`)
    }
    if (!TANK_EVIDENCE_PREFIXES.some((prefix) => item.path.startsWith(prefix))) {
      throw new ArtifactVerificationError(`Approval evidence is outside Tank-owned paths: ${item.name}.`)
    }
    const evidenceFile = await assertCanonicalCommittedFile(
      root, item.path, approvalCommit, 'Approval evidence',
    )
    if (evidenceFile.sha256 !== item.sha256) {
      throw new ArtifactVerificationError(`Approval evidence hash mismatch: ${item.name}.`)
    }
    let report
    try { report = JSON.parse(evidenceFile.content.toString('utf8')) } catch {
      throw new ArtifactVerificationError(`Approval evidence is not a structured report: ${item.name}.`)
    }
    if (report.kind !== 'karaoke-release-evidence'
      || report.reviewer?.identity !== configured.identity
      || report.reviewer?.role !== configured.role
      || report.verdict !== 'APPROVE'
      || report.status !== item.status
      || report.passed !== item.passed
      || report.total !== item.total
      || report.createdAt !== item.createdAt) {
      throw new ArtifactVerificationError(`Approval evidence claims do not match: ${item.name}.`)
    }
  }
  if (expectedSource && (expectedSource.sha256 !== source.sha256
    || expectedSource.files.length !== source.files.length)) {
    throw new ArtifactVerificationError('Expected source does not match the approved target commit.')
  }
  return {
    absolute,
    approval,
    approvalCommit,
    targetCommit: parent,
    source,
    sha256: approvalFile.sha256,
  }
}

function aggregateSource(entries) {
  const aggregate = createHash('sha256')
  for (const entry of entries) aggregate.update(`${entry.path}\0${entry.sha256}\n`)
  return aggregate.digest('hex')
}

function parseTreeEntries(buffer) {
  const entries = []
  for (const record of buffer.toString('utf8').split('\0').filter(Boolean)) {
    const match = record.match(/^(\d{6}) (blob|tree|commit) ([0-9a-f]{40})\t(.+)$/s)
    if (!match) throw new ArtifactVerificationError('Protected Git tree inventory is invalid.')
    const [, mode, type, objectId, relative] = match
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) {
      throw new ArtifactVerificationError(
        `Protected source is not a tracked regular file: ${relative}.`,
      )
    }
    entries.push({ path: relative, mode, objectId })
  }
  return entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
}

async function protectedTreeEntries(root, commit) {
  const resolved = await captured('git', ['rev-parse', `${commit}^{commit}`], root)
  if (!/^[0-9a-f]{40}$/.test(resolved)) {
    throw new ArtifactVerificationError('Protected source commit is invalid.')
  }
  const output = await capturedBuffer(
    'git', ['ls-tree', '-r', '-z', resolved, '--', ...PROTECTED_SOURCE_PATHS], root,
  )
  return { commit: resolved, entries: parseTreeEntries(output) }
}

async function assertProtectedWorktree(root, commit, treeEntries) {
  const relativePaths = treeEntries.map((entry) => entry.path)
  assertSafeGitEnvironment()

  const index = await capturedBuffer(
    'git', ['ls-files', '--stage', '-z', '--', ...relativePaths], root,
  )
  const indexEntries = new Map()
  for (const record of index.toString('utf8').split('\0').filter(Boolean)) {
    const match = record.match(/^(\d{6}) ([0-9a-f]{40}) 0\t(.+)$/s)
    if (!match || indexEntries.has(match[3])) {
      throw new ArtifactVerificationError('Protected source index inventory is invalid.')
    }
    indexEntries.set(match[3], { mode: match[1], objectId: match[2] })
  }
  if (indexEntries.size !== treeEntries.length || treeEntries.some((entry) => {
    const indexed = indexEntries.get(entry.path)
    return !indexed || indexed.mode !== entry.mode || indexed.objectId !== entry.objectId
  })) {
    throw new ArtifactVerificationError('Protected source index differs from the committed tree.')
  }

  const effective = await effectiveAttributes(root, relativePaths, 'Protected source')
  const drivers = await configuredFilterDrivers(root)
  const attributeFile = await committedAttributeFile(root, commit)
  const worktree = new Map()
  const mismatches = []
  for (const entry of treeEntries) {
    const committed = parseCommittedAttributePolicy(
      attributeFile, entry.path, `Protected source ${entry.path}`,
    )
    const current = effective.get(entry.path)
    if (!current) {
      throw new ArtifactVerificationError(`Protected source has no Git attributes: ${entry.path}.`)
    }
    for (const attribute of SAFE_COMMITTED_FILE_ATTRIBUTES) {
      if (committed.get(attribute) !== current.get(attribute)) {
        throw new ArtifactVerificationError(
          `Protected source has overridden Git attribute ${attribute}: ${entry.path}.`,
        )
      }
    }
    if (drivers.has(current.get('filter')?.toLowerCase())) {
      throw new ArtifactVerificationError(
        `Protected source has an ambiguous configured Git filter: ${entry.path}.`,
      )
    }
    const blob = await capturedBuffer('git', ['cat-file', 'blob', entry.objectId], root)
    let physical
    try {
      physical = await readValidatedWorktreeFile(
        root, entry.path, 'Protected source', blob, committed,
      )
    } catch (error) {
      if (!(error instanceof ArtifactVerificationError)
        || (!error.message.includes('physical bytes differ from committed content')
          && !error.message.includes('committed text is not LF-canonical'))) {
        throw error
      }
      mismatches.push(error.message)
      continue
    }
    worktree.set(entry.path, {
      worktreeBytes: physical.size,
      worktreeSha256: physical.sha256,
      mtimeMs: physical.mtimeMs,
    })
  }
  if (mismatches.length > 0) {
    throw new ArtifactVerificationError(
      `Protected source physical bytes differ from committed content (${mismatches.length} file${mismatches.length === 1 ? '' : 's'}):\n${mismatches.join('\n')}`,
    )
  }
  return worktree
}

export async function snapshotProtectedSources(root) {
  const head = await captured('git', ['rev-parse', 'HEAD'], root)
  const { entries: treeEntries } = await protectedTreeEntries(root, head)
  const canonical = await snapshotProtectedCommit(root, head)
  const worktree = await assertProtectedWorktree(root, head, treeEntries)
  const entries = canonical.files.map((entry) => ({ ...entry, ...worktree.get(entry.path) }))
  return { files: entries, sha256: aggregateSource(entries) }
}

export async function snapshotProtectedCommit(root, commit) {
  const { entries: treeEntries } = await protectedTreeEntries(root, commit)
  const entries = []
  for (const { path: relative, objectId } of treeEntries) {
    const content = await capturedBuffer('git', ['cat-file', 'blob', objectId], root)
    entries.push({
      path: relative,
      bytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    })
  }
  return { files: entries, sha256: aggregateSource(entries) }
}

function compareProtectedSources(provenance, current) {
  const expected = new Map(
    provenance.source.files.map((entry) => [entry.path, entry.sha256]),
  )
  const actual = new Map(current.files.map((entry) => [entry.path, entry.sha256]))
  const missing = [...expected.keys()].filter((entry) => !actual.has(entry))
  const extra = [...actual.keys()].filter((entry) => !expected.has(entry))
  const mismatched = [...expected.keys()].filter((entry) =>
    actual.has(entry) && actual.get(entry) !== expected.get(entry))
  if (missing.length || extra.length || mismatched.length) {
    throw new ArtifactVerificationError(
      `Current package source differs from approved provenance `
      + `(missing=${missing.length}, extra=${extra.length}, mismatched=${mismatched.length}).`,
    )
  }
}

function parseHashFile(contents) {
  const result = new Map()
  for (const line of contents.split(/\r?\n/).filter(Boolean)) {
    const match = line.match(/^([0-9a-f]{64})  ([^\\/]+)$/)
    if (!match || result.has(match[2].toLowerCase())) {
      throw new ArtifactVerificationError('SHA256SUMS.txt has invalid or duplicate entries.')
    }
    result.set(match[2].toLowerCase(), match[1])
  }
  return result
}

export async function verifyNsisToolchainProvenance(root, recorded, metadata) {
  const approved = await verifyPinnedNsisPolicy(root, metadata)
  const expected = approved
    ? { manifestSha256: approved.manifestSha256, manifest: approved.manifest }
    : null
  if (expected === null ? recorded != null : !isDeepStrictEqual(recorded, expected)) {
    throw new ArtifactVerificationError('NSIS toolchain provenance is missing or differs from the reviewed manifest/configuration.')
  }
  return expected
}

export function verifyProvenanceShape(provenance, version, { candidate = false } = {}) {
  const target = releaseTarget(provenance.target)
  const format = provenancePackageFormat(provenance)
  if (candidate && format === 'appx') {
    throw new ArtifactVerificationError('Historical APPX provenance cannot authorize a fresh full candidate.')
  }
  if (provenance.verdict !== (candidate ? 'CANDIDATE' : 'APPROVE')
    || provenance.publishable !== !candidate || provenance.packageVersion !== version) {
    throw new ArtifactVerificationError('Release provenance is not approved for the current version; candidates are not publishable.')
  }
  if (candidate) {
    const acceptance = provenance.installerAcceptance
    if (!acceptance || Object.keys(acceptance).length !== Object.keys(PENDING_INSTALLER_ACCEPTANCE).length
      || Object.entries(PENDING_INSTALLER_ACCEPTANCE).some(([key, value]) => acceptance[key] !== value)) {
      throw new ArtifactVerificationError('Candidate provenance must record installer/UI/ARP acceptance as unexecuted.')
    }
  } else if (provenance.installerAcceptance?.status !== 'passed'
    || !provenance.installerAcceptance.path || !/^[0-9a-f]{64}$/.test(provenance.installerAcceptance.sha256 ?? '')) {
    throw new ArtifactVerificationError('Final release requires independent exact-hash installed acceptance from disposable Windows.')
  }
  if (JSON.stringify(provenance.verification?.targetsBuiltSequentially) !== JSON.stringify(releaseTargets(target))
    || provenance.verification?.oneBuildForBothTargets !== (target === 'full')) {
    throw new ArtifactVerificationError('Provenance packaging targets differ from the selected target.')
  }
  if (!Array.isArray(provenance.source?.files)
    || provenance.source.fileCount !== provenance.source.files.length
    || !provenance.source.branch
    || !/^[0-9a-f]{40}$/i.test(provenance.source.head ?? '')
    || aggregateSource(provenance.source.files) !== provenance.source.sha256) {
    throw new ArtifactVerificationError('Release provenance source aggregate is invalid.')
  }
  const comparison = provenance.verification?.sourceComparison
  if (acceptanceProfile(provenance, 'provenance') === STORE_ACCEPTANCE_PROFILE) {
    const images = provenance.verification?.installedImages
    if (!images || Object.keys(images).sort().join(',') !== 'exe,msix'
      || Object.values(images).some(image => !image
        || Object.keys(image).sort().join(',') !== 'bytes,relativePath,sha256'
        || image.relativePath !== 'Karaoke Studio.exe' || !Number.isSafeInteger(image.bytes) || image.bytes <= 0
        || !/^[0-9a-f]{64}$/.test(image.sha256 ?? ''))) {
      throw new ArtifactVerificationError('Store provenance requires exact independently packaged EXE/MSIX image identities.')
    }
  }
  const liveComparison = provenance.verification?.liveSourceComparison
  const canonicalStaging = provenance.verification?.canonicalStaging
  if (!provenance.verification?.sourceUnchangedDuringRelease
    || comparison?.missing?.length || comparison?.extra?.length || comparison?.mismatched?.length
    || liveComparison?.missing?.length || liveComparison?.extra?.length
    || liveComparison?.mismatched?.length
    || canonicalStaging?.commit !== provenance.source.head
    || canonicalStaging?.sha256 !== provenance.source.sha256
    || canonicalStaging?.fileCount !== provenance.source.fileCount
    || canonicalStaging?.fullTreeFileCount < canonicalStaging?.fileCount
    || !/^[0-9a-f]{64}$/.test(canonicalStaging?.fullTreeSha256 ?? '')
    || canonicalStaging?.dependencyMode
      !== 'fresh-lockfile-npm-ci-isolated-read-only'
    || !/^[0-9a-f]{64}$/.test(canonicalStaging?.dependencies?.sha256 ?? '')
    || !/^[0-9a-f]{64}$/.test(canonicalStaging?.dependencies?.cacheSha256 ?? '')
    || !/^[0-9a-f]{64}$/.test(canonicalStaging?.dependencies?.packageJsonSha256 ?? '')
    || !/^[0-9a-f]{64}$/.test(canonicalStaging?.dependencies?.lockfileSha256 ?? '')
    || canonicalStaging?.dependencies?.fileCount < 1
    || canonicalStaging?.dependencies?.cacheFileCount < 1
    || canonicalStaging?.dependencies?.verifiedAfterPackaging !== true
    || !['windows-acl-read-execute', 'read-only-mode-bits']
      .includes(canonicalStaging?.dependencies?.mutationProtection)
    || !/^\d+\.\d+\.\d+$/.test(canonicalStaging?.dependencies?.npm?.version ?? '')
    || !/^[0-9a-f]{64}$/.test(canonicalStaging?.dependencies?.npm?.cliSha256 ?? '')
    || !/^[0-9a-f]{64}$/.test(
      canonicalStaging?.dependencies?.npm?.nodeExecutableSha256 ?? '',
    )
    || !canonicalStaging?.dependencies?.tools
    || Object.values(canonicalStaging.dependencies.tools).some((tool) =>
      !tool.path?.startsWith('node_modules/')
      || !/^[0-9a-f]{64}$/.test(tool.sha256 ?? ''))
    || canonicalStaging?.cleanedAfterRelease !== true) {
    throw new ArtifactVerificationError('Release provenance reports source differences.')
  }
  const scans = provenance.verification?.secretScans
  if (scans?.verdict !== 'APPROVE' || scans.findings !== 0
    || !Array.isArray(scans.scans) || scans.scans.length === 0
    || scans.scans.some((scan) => scan.findings?.length
      || scan.prohibitedPathFindings !== 0 || scan.credentialContentFindings !== 0)) {
    throw new ArtifactVerificationError('Release provenance does not prove clean secret scans.')
  }
  const requiredScopes = [
    'NSIS staging tree', 'NSIS staging packed ASAR', 'NSIS staging ASAR unpacked',
    ...(target === 'full' ? [
      ...['staging', 'payload'].flatMap(scope => ['tree', 'packed ASAR', 'ASAR unpacked']
        .map(kind => `${format.toUpperCase()} ${scope} ${kind}`)),
    ] : []),
  ]
  if (requiredScopes.some((label) => !scans.scans.some((scan) => scan.label === label))
    || provenance.verification?.archiveReadability?.nsisAsar !== true
    || provenance.verification?.nsisStagingDemucsRuntime?.verdict !== 'PASS'
    || (target === 'full' && (
      provenance.verification?.archiveReadability?.[`${format}Zip`] !== true
      || provenance.verification?.archiveReadability?.[`${format}Asar`] !== true
      || provenance.verification?.[`${format}StagingDemucsRuntime`]?.verdict !== 'PASS'
      || provenance.verification?.[`${format}ExtractedDemucsRuntime`]?.verdict !== 'PASS'))) {
    throw new ArtifactVerificationError('Target-specific archive, runtime, or secret-scan verification is incomplete.')
  }
  const manifest = provenance.verification?.[`${format}Manifest`]
  if (target === 'full' && (manifest?.identity?.version !== `${version}.0`
    || (format === 'appx' ? manifest.identity.name !== 'KaraokeStudio' : !manifest.identity.name)
    || manifest.identity.processorArchitecture !== 'x64'
    || !manifest.microphoneCapability)) {
    throw new ArtifactVerificationError('Release provenance has an unexpected Store package identity.')
  }
  if (format === 'msix') {
    const producer = provenance.verification?.msixProducer
    if (producer?.tool !== 'MakeAppx.exe' || producer.builderTarget !== 'appx'
      || producer.toolset !== MSIX_TOOLSET || producer.kitsArchiveSha256 !== MSIX_KITS_SHA256
      || !MSIX_MAKEAPPX_PATH.test(producer.path ?? '')
      || !/^[0-9a-f]{64}$/.test(producer.sha256 ?? '') || !Number.isSafeInteger(producer.bytes) || producer.bytes < 1
      || manifest.actual?.blockMapVerified !== true || manifest.actual?.contentTypesVerified !== true
      || ['name', 'publisher', 'version', 'processorArchitecture']
        .some(key => manifest.identity[key] !== manifest.actual?.[key])) {
      throw new ArtifactVerificationError('MSIX provenance lacks the isolated MakeAppx producer or package validation.')
    }
  }
}

async function verifyActualAppx(appxPath, packageJson, version) {
  if (process.platform !== 'win32') {
    throw new ArtifactVerificationError('Actual APPX identity verification requires Windows.')
  }
  const escaped = appxPath.replaceAll("'", "''")
  const stdout = await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem;`
        + `$z=[IO.Compression.ZipFile]::OpenRead('${escaped}');try{`
        + `$e=$z.Entries|Where-Object FullName -eq 'AppxManifest.xml';`
        + `if(!$e){throw 'missing manifest'};`
        + `$r=[IO.StreamReader]::new($e.Open());try{$x=[xml]$r.ReadToEnd()}finally{$r.Dispose()};`
        + `$i=$x.Package.Identity;$a=$x.Package.Applications.Application;`
        + `$mic=[bool]($x.SelectSingleNode(\"//*[local-name()='DeviceCapability' and @Name='microphone']\"));`
        + `[pscustomobject]@{Name=[string]$i.Name;Version=[string]$i.Version;`
        + `Architecture=[string]$i.ProcessorArchitecture;ApplicationId=[string]$a.Id;`
        + `Executable=[string]$a.Executable;EntryPoint=[string]$a.EntryPoint;Microphone=$mic}`
        + `|ConvertTo-Json -Compress}finally{$z.Dispose()}`,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0
      ? resolve(output.trim())
      : reject(new ArtifactVerificationError('APPX manifest is unreadable.')))
  })
  let identity
  try { identity = JSON.parse(stdout) } catch {
    throw new ArtifactVerificationError('APPX manifest identity is invalid.')
  }
  if (identity.Name !== packageJson.build?.appx?.identityName
    || identity.Version !== `${version}.0`
    || identity.Architecture !== 'x64'
    || identity.ApplicationId !== packageJson.build?.appx?.applicationId
    || identity.Executable !== `app\\${packageJson.build?.productName}.exe`
    || identity.EntryPoint !== 'Windows.FullTrustApplication'
    || identity.Microphone !== true) {
    throw new ArtifactVerificationError('Actual APPX identity does not match package metadata.')
  }
}

async function verifyAsarOutputs(releaseDir, provenance) {
  const asarPath = path.join(releaseDir, 'win-unpacked', 'resources', 'app.asar')
  await stat(asarPath)
  const listed = new Set(asar.listPackage(asarPath).map((entry) => entry.replaceAll('\\', '/')))
  for (const [relative, expectedHash] of Object.entries(provenance.buildOutputs ?? {})) {
    if (!listed.has(`/${relative}`)) {
      throw new ArtifactVerificationError(`Approved NSIS staging ASAR is missing ${relative}.`)
    }
    const archivePath = process.platform === 'win32' ? relative.replaceAll('/', '\\') : relative
    const actual = createHash('sha256').update(asar.extractFile(asarPath, archivePath)).digest('hex')
    if (actual !== expectedHash) {
      throw new ArtifactVerificationError(`Approved NSIS staging ASAR contains stale ${relative}.`)
    }
  }
  return { asarPath, sha256: await hashFile(asarPath) }
}

async function verifyRelease({
  root,
  releaseDir,
  requireCurrentSource = true,
}, candidate) {
  const { packageJson, version } = await readPackageMetadata(root)
  const versionDir = releaseVersionDirectory(root, version)
  const resolvedReleaseDir = releaseDir ? path.resolve(releaseDir) : versionDir
  const ownedStage = path.dirname(resolvedReleaseDir) === path.join(path.resolve(root), 'qa')
    && path.basename(resolvedReleaseDir).startsWith('.release-staging-')
  if ((candidate || resolvedReleaseDir !== versionDir) && !ownedStage) {
    throw new ArtifactVerificationError(
      'Release verification must use the version folder or an owned staging directory.',
    )
  }
  if (ownedStage) await assertQaPath(root, resolvedReleaseDir)
  let provenance
  try {
    provenance = JSON.parse(await readFile(path.join(resolvedReleaseDir, 'provenance.json'), 'utf8'))
  } catch {
    throw new ArtifactVerificationError('Release provenance is missing or invalid.')
  }
  const recordedRoot = candidate ? `qa/${path.basename(resolvedReleaseDir)}` : `release/${version}`
  if (provenance.hashesPath !== `${recordedRoot}/SHA256SUMS.txt`) {
    throw new ArtifactVerificationError('Release hash file is not recorded in the version folder.')
  }
  await verifyNsisToolchainProvenance(root,
    provenance.verification?.canonicalStaging?.dependencies?.nsisToolchain, packageJson)
  verifyProvenanceShape(provenance, version, { candidate })
  if (provenance.approval?.verdict !== 'APPROVE' || !provenance.approval.path
    || !/^[0-9a-f]{64}$/.test(provenance.approval.sha256 ?? '')) {
    throw new ArtifactVerificationError('Release provenance lacks reviewer approval evidence.')
  }
  const currentSource = await snapshotProtectedSources(root)
  const approval = await validateApproval(root, provenance.approval.path, {
    expectedSource: currentSource,
    expectedHead: provenance.source.approvalCommit,
    expectedTarget: provenance.target,
  })
  assertAcceptanceProfileBinding(approval.approval, provenance, 'provenance')
  if (approval.sha256 !== provenance.approval.sha256
    || approval.approval.branch !== provenance.source.branch
    || approval.approval.targetCommit !== provenance.source.head
    || approval.approvalCommit !== provenance.source.approvalCommit
    || approval.approval.source.sha256 !== provenance.source.sha256
    || approval.approval.source.fileCount !== provenance.source.fileCount
    || approval.approval.evidence.reduce((sum, item) => sum + item.passed, 0)
      !== provenance.approval.passed
    || approval.approval.evidence.reduce((sum, item) => sum + item.total, 0)
      !== provenance.approval.total) {
    throw new ArtifactVerificationError('Reviewer approval evidence no longer matches provenance.')
  }
  if (requireCurrentSource) compareProtectedSources(provenance, currentSource)
  const format = provenancePackageFormat(provenance)
  if (approvalPackageFormat(approval.approval) !== format) {
    throw new ArtifactVerificationError('Approval and provenance package formats differ; APPX evidence is not MSIX approval.')
  }
  const expectedNames = releaseArtifactNames(version, format)
  const artifacts = new Map((provenance.artifacts ?? []).map((item) => [
    path.basename(item.path).toLowerCase(),
    item,
  ]))
  const sums = parseHashFile(await readFile(path.join(resolvedReleaseDir, 'SHA256SUMS.txt'), 'utf8'))
  if (artifacts.size !== expectedNames.length || provenance.artifacts.length !== expectedNames.length
    || sums.size !== expectedNames.length) {
    throw new ArtifactVerificationError('Artifact inventory differs from the approval-bound target.')
  }
  const verifiedArtifacts = {}
  for (const name of expectedNames) {
    const recorded = artifacts.get(name.toLowerCase())
    const sum = sums.get(name.toLowerCase())
    if (!recorded || recorded.sha256 !== sum) {
      throw new ArtifactVerificationError(`Provenance/hash identity is missing for ${name}.`)
    }
    if (String(recorded.path).replaceAll('\\', '/') !== `${recordedRoot}/${name}`) {
      throw new ArtifactVerificationError(`${name} is not recorded under ${recordedRoot}.`)
    }
    const artifactPath = path.join(resolvedReleaseDir, name)
    const info = await stat(artifactPath)
    const actual = await hashFile(artifactPath)
    if (actual !== recorded.sha256 || info.size !== recorded.bytes) {
      throw new ArtifactVerificationError(`${name} does not match approved provenance.`)
    }
    verifiedArtifacts[path.extname(name).slice(1)] = {
      path: artifactPath,
      name,
      sha256: actual,
      bytes: info.size,
    }
  }
  if (verifiedArtifacts.appx) await verifyActualAppx(verifiedArtifacts.appx.path, packageJson, version)
  if (verifiedArtifacts.msix) {
    assertDevelopmentMsixSigning(provenance.verification.msixSigning, packageJson, verifiedArtifacts.msix)
    assertMsixIdentity(provenance.verification.msixManifest.actual, packageJson, version)
    const actual = await verifyActualMsix(verifiedArtifacts.msix.path, packageJson, version)
    if (!isDeepStrictEqual(actual, provenance.verification.msixManifest.actual)) {
      throw new ArtifactVerificationError('Actual MSIX manifest differs from provenance.')
    }
    if (packageJson.karaokeRelease?.msixSigning === DEVELOPMENT_MSIX_SIGNING && !actual.signaturePresent) {
      throw new ArtifactVerificationError('Development-signed MSIX has no package signature.')
    }
  }
  const staging = await verifyAsarOutputs(resolvedReleaseDir, provenance)
  if (!candidate) await verifyInstallerAcceptance(root, provenance, verifiedArtifacts, approval)
  return { packageJson, version, provenance, approval, artifacts: verifiedArtifacts, staging }
}

export async function verifyCandidateRelease(options) {
  return verifyRelease(options, true)
}

export async function verifyApprovedRelease(options) {
  return verifyRelease(options, false)
}

async function readLocalInstallerEvidence(root, relative, commit) {
  const label = 'Installed runtime evidence'
  const absolute = safeRepositoryPath(root, relative, label)
  await assertQaPath(root, absolute)
  await assertSafeCommittedFileAttributes(root, relative, commit, label)
  const before = await exactPhysicalFile(root, relative, label)
  if (process.platform === 'win32') {
    const components = [path.resolve(root)]
    for (const component of relative.split('/')) components.push(path.join(components.at(-1), component))
    const literals = components.map((item) => `'${item.replaceAll("'", "''")}'`).join(',')
    await captured('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$ErrorActionPreference='Stop';foreach($p in @(${literals})){`
      + `if(([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'Runtime evidence contains a reparse point.'}}`,
    ], root)
  }
  const content = await readFile(absolute)
  const after = await exactPhysicalFile(root, relative, label)
  if (before.info.dev !== after.info.dev || before.info.ino !== after.info.ino
    || before.info.size !== after.info.size || content.length !== after.info.size
    || before.info.mtimeMs !== after.info.mtimeMs) {
    throw new ArtifactVerificationError('Installed runtime evidence changed while being read.')
  }
  return { content, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') }
}

export async function verifyInstallerAcceptance(root, provenance, artifacts, approval) {
  const profile = assertAcceptanceProfileBinding(approval.approval, provenance, 'provenance')
  const head = await captured('git', ['rev-parse', 'HEAD'], root)
  const parents = (await captured('git', ['rev-list', '--parents', '-n', '1', head], root)).split(/\s+/).slice(1)
  const changed = (await captured('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', approval.approvalCommit, head], root))
    .split(/\r?\n/).filter(Boolean)
  if (parents.length !== 1 || parents[0] !== approval.approvalCommit || !changed.length
    || changed.some((entry) => !TANK_EVIDENCE_PREFIXES.some((prefix) => entry.startsWith(prefix)))) {
    throw new ArtifactVerificationError('Installed acceptance must be a dedicated Tank attestation commit immediately after source approval.')
  }
  const { reviewer, registry } = await readReviewerPolicy(root, head)
  const identity = (await captured('git', ['show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', head], root)).split('\0')
  const [authorName, authorEmail, committerName, committerEmail, message] = identity
  const trailers = parseCommitTrailers(message)
  const required = registry.approvalPolicy.requiredTrailers
  if (authorName !== reviewer.name || authorEmail !== reviewer.email
    || !registry.approvalPolicy.allowedCommitters.some((item) => item.name === committerName && item.email === committerEmail)
    || Object.entries(required).some(([key, value]) => {
      const found = trailers.filter((item) => item.key === key)
      return found.length !== 1 || found[0].value !== value
    })
    || trailers.some(({ key }) => !Object.hasOwn(required, key)
      && (!/^[\x21-\x7e]+$/.test(key) || Object.keys(required).some((item) => key.toLowerCase().includes(item.toLowerCase()))))) {
    throw new ArtifactVerificationError('Installed acceptance lacks independent reviewer commit provenance.')
  }
  const acceptance = provenance.installerAcceptance
  if (typeof acceptance?.path !== 'string'
    || !TANK_EVIDENCE_PREFIXES.some((prefix) => acceptance.path.startsWith(prefix))
    || !changed.includes(acceptance.path)) {
    throw new ArtifactVerificationError('Installed acceptance must reference a newly committed Tank attestation.')
  }
  const attestationFile = await assertCanonicalCommittedFile(root, acceptance.path, head, 'Installed acceptance attestation')
  if (attestationFile.sha256 !== acceptance.sha256) throw new ArtifactVerificationError('Installed acceptance attestation hash differs.')
  let attestation
  try { attestation = JSON.parse(attestationFile.content.toString('utf8')) } catch {
    throw new ArtifactVerificationError('Installed acceptance attestation is invalid.')
  }
  const attestationKeys = [
    'schemaVersion', 'kind', 'verdict', 'status', 'reviewer', 'createdAt',
    'packageVersion', 'target', 'sourceCommit', 'sourceApprovalCommit',
    'sourceApprovalSha256', 'artifacts', 'evidence',
  ]
  if (profile === STORE_ACCEPTANCE_PROFILE) attestationKeys.push('acceptanceProfile', 'runId', 'runAttempt')
  exactKeys(attestation, attestationKeys, 'Installed acceptance attestation')
  assertAcceptanceProfileBinding(approval.approval, attestation, 'attestation')
  exactKeys(attestation.reviewer, ['identity', 'role'], 'Attestation reviewer')
  exactKeys(attestation.evidence, ['path', 'sha256', 'bytes'], 'Attested runtime evidence')
  const timestamp = Date.parse(attestation.createdAt)
  if (attestation.kind !== 'karaoke-installer-acceptance-attestation'
    || attestation.verdict !== 'APPROVE' || attestation.status !== 'passed'
    || attestation.reviewer.identity !== reviewer.identity || attestation.reviewer.role !== reviewer.role
    || attestation.packageVersion !== provenance.packageVersion || attestation.target !== provenance.target
    || attestation.sourceCommit !== provenance.source.head
    || attestation.sourceApprovalCommit !== approval.approvalCommit
    || attestation.sourceApprovalSha256 !== provenance.approval.sha256
    || !Number.isFinite(timestamp) || timestamp < Date.parse(provenance.completedAt)
    || timestamp > Date.now() + 60_000 || Date.now() - timestamp > 7 * 24 * 60 * 60 * 1000
    || !/^[0-9a-f]{64}$/.test(attestation.evidence.sha256 ?? '')
    || !Number.isSafeInteger(attestation.evidence.bytes) || attestation.evidence.bytes <= 0) {
    throw new ArtifactVerificationError('Installed acceptance attestation identity, source, or freshness differs.')
  }
  const expectedArtifacts = Object.values(artifacts).sort((a, b) => a.name.localeCompare(b.name))
  if (!Array.isArray(attestation.artifacts) || attestation.artifacts.length !== expectedArtifacts.length) {
    throw new ArtifactVerificationError('Attested candidate artifact inventory differs.')
  }
  for (const [index, artifact] of attestation.artifacts.entries()) {
    exactKeys(artifact, ['name', 'sha256', 'bytes'], 'Attested candidate artifact')
    if (['name', 'sha256', 'bytes'].some((key) => artifact[key] !== expectedArtifacts[index][key])) {
      throw new ArtifactVerificationError('Attested candidate artifact inventory differs.')
    }
  }
  const evidence = await readLocalInstallerEvidence(root, attestation.evidence.path, head)
  if (evidence.sha256 !== attestation.evidence.sha256 || evidence.bytes !== attestation.evidence.bytes) {
    throw new ArtifactVerificationError('Attested runtime evidence hash or byte length differs.')
  }
  let report
  try { report = JSON.parse(evidence.content.toString('utf8')) } catch {
    throw new ArtifactVerificationError('Installed acceptance report is invalid.')
  }
  assertInstalledAcceptanceReport(report, { provenance, exe: artifacts.exe, msix: artifacts.msix, reviewer, approval })
  if (profile === STORE_ACCEPTANCE_PROFILE) {
    if (attestation.runId !== report.runId || attestation.runAttempt !== report.runAttempt) {
      throw new ArtifactVerificationError('Attestation/runtime run identity differs.')
    }
    await verifyFunctionalEvidence(report, { provenance, artifacts,
      readEvidence: relative => readLocalInstallerEvidence(root, relative, head) })
  }
  if (Date.parse(report.createdAt) > timestamp) {
    throw new ArtifactVerificationError('Runtime evidence postdates its reviewer attestation.')
  }
}

export function assertInstalledAcceptanceReport(report, { provenance, exe, msix, reviewer, approval, now = new Date() }) {
  const profile = acceptanceProfile(provenance, 'provenance')
  if (profile === STORE_ACCEPTANCE_PROFILE || approval) {
    assertAcceptanceProfileBinding(approval?.approval ?? approval, provenance, 'provenance')
  }
  if (acceptanceProfile(report, 'report') !== profile) throw new ArtifactVerificationError('Report/provenance acceptance profiles differ.')
  if (profile === STORE_ACCEPTANCE_PROFILE) {
    assertFunctionalEvidenceReferences(report)
    if (report.sourceApprovalCommit !== provenance.source.approvalCommit) {
      throw new ArtifactVerificationError('New-profile report source approval commit differs.')
    }
    assertRuntimeContract(report.observations?.exe, report, provenance, exe, 'exe')
  }
  const timestamp = Date.parse(report.createdAt)
  const packagedAt = Date.parse(provenance.completedAt)
  if (report.kind !== 'karaoke-installer-acceptance' || report.verdict !== 'APPROVE'
    || report.status !== 'passed' || report.reviewer?.identity !== reviewer.identity
    || report.reviewer?.role !== reviewer.role || report.packageVersion !== provenance.packageVersion
    || report.target !== provenance.target || report.sourceCommit !== provenance.source.head
    || report.sourceApprovalSha256 !== provenance.approval.sha256
    || report.installerSha256 !== exe.sha256 || report.installerBytes !== exe.bytes
    || report.environment?.kind !== 'disposable-windows'
    || report.environment?.isolatedFromLiveAccount !== true
    || !Number.isFinite(timestamp) || !Number.isFinite(packagedAt) || timestamp < packagedAt
    || timestamp > now.getTime() + 60_000 || now.getTime() - timestamp > 7 * 24 * 60 * 60 * 1000
    || ['silentInstall', 'renderedUi', 'arp', 'uninstall'].some((check) => report.checks?.[check] !== 'passed')) {
    throw new ArtifactVerificationError('Final release requires fresh independent exact-hash installer/UI/ARP/uninstall acceptance in disposable Windows.')
  }
  if (provenancePackageFormat(provenance) === 'msix'
    && (!msix || report.msixSha256 !== msix.sha256 || report.msixBytes !== msix.bytes
      || ['msixInstall', 'msixRenderedUi', 'msixOffline', 'msixRestartPersistence',
        'msixUninstall', 'exeMsixCoexistence', 'separateDataLocations', 'msixIsolationCleanup']
        .some(check => report.checks?.[check] !== 'passed'))) {
    throw new ArtifactVerificationError('MSIX requires separate exact-hash disposable Windows install/UI/offline/persistence/uninstall, isolation cleanup and EXE coexistence/data acceptance.')
  }
  if (provenancePackageFormat(provenance) === 'msix') {
    if (profile === STORE_ACCEPTANCE_PROFILE) assertRuntimeContract(report.observations?.msix, report, provenance, msix, 'msix')
    assertFinalMsixDenial(report.observations?.msix, { provenance, msix, profile })
  }
  if (provenance.verification?.msixSigning?.mode === DEVELOPMENT_MSIX_SIGNING
    && (report.msixSigningMode !== DEVELOPMENT_MSIX_SIGNING
      || report.checks?.developmentCertificateCleanup !== 'passed')) {
    throw new ArtifactVerificationError('Development-signed MSIX acceptance must identify its exact signing mode and prove disposable certificate/private-key cleanup.')
  }
}

function validNativePackageIntent(rule) {
  if (!rule || ['packageIntent', 'package', 'packagePresent', 'packageCimType', 'packageClrType']
    .some(key => !Object.hasOwn(rule, key))
    || rule.packagePresent !== true || rule.packageCimType !== 'String'
    || typeof rule.program !== 'string' || !rule.program
    || typeof rule.service !== 'string' || !rule.service
    || ['rule', 'application', 'service', 'port', 'address'].some(key => rule.filterCounts?.[key] !== 1)) return false
  if (rule.packageIntent === 'omitted') {
    return rule.package === null && rule.packageClrType === null && /^[a-z]:\\/i.test(rule.program)
  }
  return rule.packageIntent === 'sid' && rule.packageClrType === 'System.String'
    && typeof rule.package === 'string' && /^S-1-15-2-(?:[0-9]+-){6}[0-9]+$/.test(rule.package)
}

function assertMsixPackageIntentContract(runtime, { group, packageSid, hostProgram, bindingMatches }) {
  const contract = runtime?.observations?.packageScopeContract
  const offline = runtime?.observations?.offline
  const sameProgram = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()
  const stores = rows => Array.isArray(rows) && rows.length === 2
    && ['PersistentStore', 'ActiveStore'].every(store => rows.filter(row => row.policyStore === store).length === 1)
  const removed = (receipt, target, requirePresent) => receipt?.name === target?.name && receipt.group === group
    && receipt.token === group && receipt.packageIntent === target.packageIntent && receipt.package === target.package
    && stores(receipt.before) && stores(receipt.after)
    && receipt.before.every(row => requirePresent ? row.count === 1 : [0, 1].includes(row.count))
    && receipt.before[0].count === receipt.before[1].count && receipt.after.every(row => row.count === 0)
  const entries = contract?.readbacks
  const watchdog = offline?.watchdog
  const targets = offline?.targets
  if (runtime?.checks?.packageScopeContract !== 'measured' || contract?.status !== 'verified'
    || contract.token !== group || contract.normalization !== 'none' || !bindingMatches(contract.binding)
    || contract.readbackCount !== 4 || !Array.isArray(entries) || entries.length !== 4
    || !Array.isArray(contract.errors) || contract.errors.length
    || !Array.isArray(contract.removals) || contract.removals.length !== 2
    || !['omitted', 'sid'].every(intent => {
      const pair = entries.filter(entry => entry.target?.packageIntent === intent)
      if (pair.length !== 2 || !['PersistentStore', 'ActiveStore'].every(store => pair.filter(entry => entry.store === store).length === 1)) return false
      const target = pair[0].target
      return target.phase === 'package-contract' && typeof target.name === 'string' && target.name
        && pair.every(entry => entry.target.name === target.name && entry.target.package === target.package
          && validNativePackageIntent(entry.actual) && entry.actual.name === target.name && entry.actual.group === group
          && entry.actual.enabled === 'False' && entry.actual.direction === 'Outbound' && entry.actual.action === 'Block'
          && entry.actual.profile === 'Any' && entry.actual.protocol === 'Any'
          && ['localPort', 'remotePort', 'localAddress', 'remoteAddress'].every(key =>
            Array.isArray(entry.actual[key]) && entry.actual[key].length === 1 && entry.actual[key][0] === 'Any')
          && entry.actual.packageIntent === intent && entry.actual.package === target.package
          && sameProgram(entry.actual.program, target.program) && entry.actual.service === target.service
          && (intent === 'omitted' ? sameProgram(target.program, hostProgram) && target.service === 'Any' && target.package === null
            : target.program === 'Any' && target.service === 'Any' && target.package === packageSid))
        && contract.removals.filter(receipt => removed(receipt, target, true)).length === 1
    })
    || new Set(entries.map(entry => entry.target?.name)).size !== 2
    || watchdog?.token !== group || watchdog.reason !== 'requested' || watchdog.restored !== true
    || !Array.isArray(watchdog.errors) || watchdog.errors.length || !Array.isArray(targets) || !targets.length
    || !Array.isArray(watchdog.removals) || watchdog.removals.length !== targets.length
    || new Set(targets.map(target => target.name)).size !== targets.length
    || !targets.every(target => Object.hasOwn(target, 'package') && typeof target.program === 'string'
      && typeof target.service === 'string' && target.service
      && (target.packageIntent === 'omitted' ? target.package === null && /^[a-z]:\\/i.test(target.program)
        : target.packageIntent === 'sid' && target.package === packageSid)
      && watchdog.removals.filter(receipt => removed(receipt, target, false)).length === 1)) {
    throw new ArtifactVerificationError('MSIX acceptance requires explicit omitted/default-None and exact-SID native roundtrips plus verified both-store owned cleanup.')
  }
}

function assertRuntimeContract(runtime, report, provenance, artifact, format) {
  const prefix = format === 'exe' ? 'installer' : 'msix'
  if (acceptanceProfile(runtime, 'observation') !== STORE_ACCEPTANCE_PROFILE
    || runtime.kind !== (format === 'exe' ? 'karaoke-installer-runtime-observations' : 'karaoke-msix-runtime-observations')
    || runtime.status !== 'observations-complete' || runtime.independentApproval !== false
    || runtime.environment?.kind !== 'disposable-windows' || runtime.environment.isolatedFromLiveAccount !== true
    || !['runId', 'runAttempt'].every(key => typeof report[key] === 'string' && /^[1-9][0-9]*$/.test(report[key])
      && runtime[key] === report[key] && runtime.environment?.[key] === report[key]
      && runtime.binding?.[key] === report[key])
    || runtime.binding.acceptanceProfile !== STORE_ACCEPTANCE_PROFILE || runtime.binding.schemaVersion !== 2
    || runtime.binding[`${prefix}Sha256`] !== artifact.sha256 || runtime.binding[`${prefix}Bytes`] !== artifact.bytes
    || runtime.binding.sourceCommit !== provenance.source.head
    || runtime.binding.sourceApprovalCommit !== provenance.source.approvalCommit
    || runtime.binding.sourceApprovalSha256 !== provenance.approval.sha256
    || runtime.binding.packageVersion !== provenance.packageVersion
    || !Array.isArray(runtime.errors) || runtime.errors.length
    || !Number.isFinite(Date.parse(runtime.createdAt)) || !Number.isFinite(Date.parse(runtime.completedAt))
    || Date.parse(runtime.createdAt) < Date.parse(provenance.completedAt)
    || Date.parse(runtime.completedAt) < Date.parse(runtime.createdAt)
    || Date.parse(runtime.completedAt) > Date.parse(report.createdAt)) {
    throw new ArtifactVerificationError('Raw installed runtime contract/source/run/artifact binding differs.')
  }
}

function assertFinalMsixDenial(runtime, { provenance, msix, profile }) {
  if (acceptanceProfile(runtime, 'observation') !== profile) throw new ArtifactVerificationError('MSIX runtime acceptance generation differs.')
  const readNative = nativeReaderForProfile(profile)
  const offline = runtime?.observations?.offline
  const final = offline?.finalDenial
  const app = final?.appNegative
  const host = final?.installHostNegative
  const process = final?.restartedProcess
  const positiveHost = offline?.installHostPositive
  const sameProgram = (left, right) => typeof left === 'string' && typeof right === 'string'
    && left.toLowerCase() === right.toLowerCase()
  const bindingMatches = binding => binding?.msixSha256 === msix.sha256 && binding?.msixBytes === msix.bytes
    && binding?.sourceCommit === provenance.source.head && binding?.sourceApprovalSha256 === provenance.approval.sha256
    && binding?.packageVersion === provenance.packageVersion
    && acceptanceProfile(binding, 'observation') === profile
    && (profile !== STORE_ACCEPTANCE_PROFILE || ['runId', 'runAttempt'].every(key => binding[key] === runtime[key]))
  const identityMatches = value => value && Number.isSafeInteger(value.pid) && value.pid > 0
    && typeof value.startTicks === 'string' && /^[1-9][0-9]{17}$/.test(value.startTicks)
    && value.pid === process?.pid && value.startTicks === process?.startTicks
    && value.program === process?.program && value.packageFullName === process?.packageFullName
  const filters = final?.beforeFilters
  const start = Date.parse(final?.startedAt)
  const end = Date.parse(final?.completedAt)
  const inFinalInterval = value => Number.isFinite(Date.parse(value))
    && Date.parse(value) >= start && Date.parse(value) <= end
  const nativeStartedAt = typeof host?.startTicks === 'string' && /^[1-9][0-9]{17}$/.test(host.startTicks)
    ? Number(BigInt(host.startTicks) - 621355968000000000n) / 10000 : NaN
  const denyFilter = rule => validNativePackageIntent(rule) && rule.group === final?.group && rule.enabled === 'True'
    && rule.direction === 'Outbound' && rule.action === 'Block' && rule.profile === 'Any'
    && rule.protocol === 'Any' && ['localPort', 'remotePort', 'localAddress', 'remoteAddress']
      .every(key => Array.isArray(rule[key]) && rule[key].length === 1 && rule[key][0] === 'Any')
  if (runtime?.kind !== 'karaoke-msix-runtime-observations' || runtime.status !== 'observations-complete'
    || !Array.isArray(runtime.errors) || runtime.errors.length || !bindingMatches(runtime.binding)
    || !bindingMatches(final?.binding)
    || ['msixOffline', 'msixRestartPersistence', 'msixIsolationCleanup'].some(key => runtime.checks?.[key] !== 'measured')
    || !Number.isFinite(start) || !Number.isFinite(end) || end < start
    || start < Date.parse(offline?.appIsolationStartedAt) || end > Date.parse(runtime.completedAt)
    || !Number.isFinite(Date.parse(offline?.appIsolationStartedAt)) || !Number.isFinite(Date.parse(runtime.completedAt))
    || !inFinalInterval(app?.measuredAt) || !inFinalInterval(host?.measuredAt)
    || Date.parse(host?.measuredAt) < Date.parse(app?.measuredAt)
    || !identityMatches(app) || typeof app?.program !== 'string' || !app.program
    || app.packageFullName !== runtime.observations?.installed?.packageFullName
    || BigInt(app.startTicks) <= BigInt(offline?.appNegative?.startTicks ?? app.startTicks)
    || offline?.appPositive?.result?.resource?.success !== true || offline?.appPositive?.result?.resource?.httpStatusCode !== 200
    || offline?.appNegative?.result?.resource?.success !== false || offline?.appNegative?.result?.resource?.netError !== -138
    || offline?.installHostNegative?.connected !== false || offline?.installHostNegative?.socketError !== 'AccessDenied'
    || offline?.installHostNegative?.nativeErrorCode !== 10013
    || app.result?.resource?.success !== false || app.result?.resource?.netError !== -138
    || !sameProgram(host?.program, positiveHost?.program) || !/\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i.test(host?.program ?? '')
    || !/^5\.1\./.test(host?.powerShellVersion ?? '')
    || !Number.isSafeInteger(host?.pid) || host.pid <= 0 || !Number.isFinite(nativeStartedAt)
    || nativeStartedAt < start - 1 || nativeStartedAt > end + 1
    || host.connected !== false || host.socketError !== 'AccessDenied' || host.nativeErrorCode !== 10013
    || host.programSha256 !== positiveHost?.programSha256 || !/^[0-9a-f]{64}$/.test(host.programSha256 ?? '')
    || host.address !== positiveHost?.address || typeof host.address !== 'string' || !/^[0-9.]+$/.test(host.address)
    || host.port !== 443 || positiveHost?.port !== 443 || positiveHost?.connected !== true
    || typeof final?.group !== 'string' || !final.group || !Array.isArray(filters) || !filters.length
    || !filters.every(denyFilter)
    || !Array.isArray(offline?.targets) || !filters.every(rule => offline.targets.filter(target =>
      target.name === rule.name && ['install', 'app'].includes(target.phase)
      && sameProgram(target.program, rule.program) && sameProgram(target.service, rule.service)
      && target.packageIntent === rule.packageIntent && Object.hasOwn(target, 'package') && target.package === rule.package).length === 1)
    || !isDeepStrictEqual(filters, final?.afterFilters) || !isDeepStrictEqual(filters, offline?.appFilters)
    || !isDeepStrictEqual(filters, offline?.finalFilters)
    || !filters.some(rule => sameProgram(rule.program, host.program) && rule.service === 'Any' && rule.packageIntent === 'omitted' && rule.package === null)
    || !filters.some(rule => sameProgram(rule.program, app.program) && rule.service === 'Any' && rule.packageIntent === 'omitted' && rule.package === null)
    || typeof offline?.packageSid !== 'string' || !/^S-1-15-2-/.test(offline.packageSid)
    || !filters.some(rule => rule.program === 'Any' && rule.service === 'Any' && rule.packageIntent === 'sid' && rule.package === offline.packageSid)) {
    throw new ArtifactVerificationError('MSIX acceptance requires recorded final restarted-package -138 and native install-host AccessDenied/WSA10013 under unchanged exact isolation filters.')
  }
  for (const probe of [offline.appPositive, offline.appNegative, app]) {
    try {
      assertOwnedNetworkDiagnostic(probe.result, { nonce: probe.result?.nonce, pid: probe.pid,
        startTicks: probe.startTicks, program: probe.program, profile: probe.profile,
        qaRoot: probe.result?.binding?.qaRoot, outputRoot: probe.result?.binding?.outputRoot,
        packageFullName: probe.packageFullName, programSha256: probe.programSha256 })
      const attempts = offline.packagedProbeAttempts?.filter(attempt =>
        attempt?.expected?.nonce === probe.result.nonce)
      const attempt = attempts?.[0]
      const expected = attempt?.expected
      if (attempts?.length !== 1 || attempt.exitCode !== 0
        || expected.pid !== probe.pid || expected.startTicks !== probe.startTicks
        || expected.profile !== probe.profile || expected.program !== probe.program
        || expected.packageFullName !== probe.packageFullName || expected.programSha256 !== probe.programSha256
        || expected.qaRoot !== runtime.observations.ownedOutputQaRoot
        || expected.qaRoot !== probe.result.binding.qaRoot || expected.outputRoot !== probe.result.binding.outputRoot
        || probe.packageFullName !== runtime.observations.installed.packageFullName || probe.program !== app.program
        || !isDeepStrictEqual(JSON.parse(attempt.stdout), probe.result)
        || attempt.rpcCapture?.eof !== true || attempt.rpcCapture.truncated || attempt.rpcCapture.error
        || typeof attempt.rpcStdout !== 'string' || Buffer.byteLength(attempt.rpcStdout) > 2097152
        || JSON.parse(attempt.rpcStdout).ok !== true || !isDeepStrictEqual(JSON.parse(attempt.rpcStdout).result, probe.result)
        || !Number.isFinite(Date.parse(attempt.startedAt)) || !Number.isFinite(Date.parse(attempt.completedAt))
        || Date.parse(attempt.startedAt) < probe.result.binding.processCreationTime
        || Date.parse(attempt.completedAt) < Date.parse(attempt.startedAt)
        || Date.parse(attempt.completedAt) > Date.parse(probe.measuredAt)
        || !probe.result.attempts.every(rpc => Date.parse(rpc.startedAt) >= Date.parse(attempt.startedAt)
          && Date.parse(rpc.completedAt) <= Date.parse(attempt.completedAt))) {
        throw new Error('Owned diagnostic caller/attempt interval or raw receipt differs.')
      }
      if (profile === STORE_ACCEPTANCE_PROFILE && (!['runId', 'runAttempt'].every(key => expected[key] === runtime[key])
        || expected.acceptanceProfile !== profile || expected.schemaVersion !== 2)) {
        throw new Error('Native request differs from the approved runtime profile/run.')
      }
      readNative(attempt.nativeBefore, expected)
      readNative(attempt.nativeAfter, expected)
      assertOwnedTempLifecycleMeasurements(attempt, probe.result, expected, profile)
      for (const observation of [attempt.nativeBefore, ...attempt.nativeCheckpoints.map(row => row.native), attempt.nativeAfter]) {
        if (!sameProgram(observation.collector.program, positiveHost.program)
          || observation.collector.programSha256 !== positiveHost.programSha256) {
          throw new Error('Collector identity differs from independently measured native host.')
        }
      }
      const stops = runtime.observations.ownedTempAppStops?.filter(stop =>
        stop.pid === probe.pid && stop.startTicks === probe.startTicks && stop.profile === probe.profile
        && stop.outputRoot === expected.outputRoot)
      const stop = stops?.[0]
      const post = stop?.nativeFiles
      const native = post?.diagnosticResult
      if (profile === STORE_ACCEPTANCE_PROFILE) {
        assertStoreObservationBinding(post, post.expected)
        if (!['runId', 'runAttempt'].every(key => post.expected[key] === runtime[key])) {
          throw new Error('Post-stop native census run differs.')
        }
      } else if (acceptanceProfile(post, 'observation') !== profile
        || acceptanceProfile(native, 'observation') !== profile
        || Object.hasOwn(post.expected, 'acceptanceProfile') || Object.hasOwn(post.expected, 'schemaVersion')) {
        throw new Error('Strict post-stop native census generation differs.')
      }
      if (stops?.length !== 1 || stop.error || stop.rootExitConfirmed !== true || stop.observedLifetimesExited !== true
        || stop.ownerRetained !== false || stop.tempEmpty !== true || stop.wholeTreeExitVerified !== false
        || !Array.isArray(stop.childWitnessErrors) || stop.childWitnessErrors.length
        || !Array.isArray(stop.terminationErrors) || stop.terminationErrors.length
        || post?.error || post.exitConfirmed !== true || post.exitCode !== 0 || post.stderr !== ''
        || !sameProgram(post.collector?.program, positiveHost.program)
        || post.collector.programSha256 !== positiveHost.programSha256
        || !isDeepStrictEqual(post.expectedCollector, {
          program: post.collector.program, programSha256: post.collector.programSha256 })
        || post.stdoutCapture?.eof !== true || post.stderrCapture?.eof !== true
        || post.stdoutCapture.truncated || post.stderrCapture.truncated || post.stdoutCapture.error || post.stderrCapture.error
        || post.diagnosticRequestBound !== true || post.acceptedOwnership !== false
        || !isDeepStrictEqual(JSON.parse(post.stdout), native)
        || native?.kind !== 'owned-temp-native-post-stop-files' || native.complete !== true || native.error !== null
        || native.phase !== 'complete' || native.ownership !== 'unproven-stream-association'
        || native.fileIdKind !== 'FILE_ID_INFO-volume64-file128-le' || native.fileTimeEpoch !== '1601-01-01'
        || native.stoppedPid !== probe.pid || native.stoppedStartTicks !== probe.startTicks
        || native.requestNonce !== post.expected?.nonce || native.root !== `${expected.outputRoot}\\temp`
        || native.coverage !== 'file-census-only-no-handle-or-tree-proof' || native.fileCensusRechecked !== true
        || native.processLifetimesRechecked !== false || native.handleTableScanComplete !== false
        || !Array.isArray(native.handles) || native.handles.length || native.fileObjectTypeVerified !== false
        || ['inspectedOwnedHandles', 'unreadableOwnedDiskHandles', 'duplicateFailures', 'duplicateSuccesses',
          'unknownFileTypes', 'resolvedUnknownFileTypes', 'unresolvedUnknownFileTypes', 'skippedNonFileHandles',
          'otherDiskFiles', 'nonDiskFiles', 'unknownTypeIdentityMatches', 'unknownTypeOtherFiles',
          'unknownTypeNonFilesystemDevices', 'unknownTypeDirectories', 'fileObjectTypeIndex'].some(key => native[key] !== 0)
        || !Array.isArray(native.files) || native.files.length || !Array.isArray(native.processes) || native.processes.length
        || post.expected.rootExitConfirmed !== true || post.expected.profile !== expected.profile
        || post.expected.mode !== 'post-stop-files' || post.expected.pid !== probe.pid
        || post.expected.qaRoot !== expected.qaRoot || post.expected.program !== expected.program
        || post.expected.packageFullName !== expected.packageFullName
        || post.expected.outputRoot !== expected.outputRoot || post.expected.startTicks !== probe.startTicks
        || ![stop.startedAt, stop.rootExitConfirmedAt, stop.completedAt, native.startedAt, native.completedAt,
          post.startedAt, post.completedAt].every(value => Number.isFinite(Date.parse(value)))
        || Date.parse(stop.startedAt) < Date.parse(probe.measuredAt)
        || Date.parse(stop.rootExitConfirmedAt) < Date.parse(stop.startedAt)
        || Date.parse(native.startedAt) < Date.parse(stop.rootExitConfirmedAt)
        || Date.parse(native.startedAt) < Date.parse(post.startedAt)
        || Date.parse(native.completedAt) < Date.parse(native.startedAt)
        || Date.parse(native.completedAt) > Date.parse(post.completedAt)
        || Date.parse(post.completedAt) > Date.parse(stop.completedAt)) {
        throw new Error('Final actual whole-root emptiness after exact app/known-child exit is unproven.')
      }
      const known = new Map()
      for (const observation of [attempt.nativeBefore, ...attempt.nativeCheckpoints.map(row => row.native), attempt.nativeAfter]) {
        for (const child of readNative(observation, expected).processes.filter(row => row.pid !== probe.pid)) {
          known.set(`${child.pid}:${child.startTicks}`, child)
        }
      }
      if (!Array.isArray(stop.childExits) || stop.childExits.length !== known.size
        || ![...known.values()].every(child => stop.childExits.some(exit => exit.pid === child.pid
          && exit.startTicks === child.startTicks && exit.exactLifetimeAbsent === true
          && ['pid-not-present', 'pid-reused-original-lifetime-absent', 'queried-process-exited'].includes(exit.status)
          && Number.isFinite(Date.parse(exit.observedAt)) && Number.isFinite(Date.parse(exit.completedAt))
          && Date.parse(exit.observedAt) >= Date.parse(stop.rootExitConfirmedAt)
          && Date.parse(exit.completedAt) >= Date.parse(exit.observedAt)
          && Date.parse(exit.completedAt) <= Date.parse(native.startedAt)))) {
        throw new Error('Known child lifetime exit receipts are missing, ambiguous or later than final native census.')
      }
    } catch (error) {
      throw new ArtifactVerificationError(`Packaged positive/initial/final owned diagnostic provenance: ${error.message}`)
    }
  }
  if (offline.appPositive.profile !== offline.appPositiveProfile || offline.appNegative.profile !== app.profile
    || offline.appPositive.profile === app.profile
    || BigInt(offline.appPositive.startTicks) >= BigInt(offline.appNegative.startTicks)
    || !Array.isArray(offline.packagedProbeAttempts) || offline.packagedProbeAttempts.length !== 3
    || offline.appPositive.programSha256 !== app.programSha256 || offline.appNegative.programSha256 !== app.programSha256
    || new Set([offline.appPositive.result.nonce, offline.appNegative.result.nonce, app.result.nonce]).size !== 3
    || new Set([offline.appPositive.result.binding.targetId, offline.appNegative.result.binding.targetId, app.result.binding.targetId]).size !== 3) {
    throw new ArtifactVerificationError('Packaged diagnostic requires fresh owned targets/nonces and isolated positive profile.')
  }
  assertMsixPackageIntentContract(runtime, { group: final.group, packageSid: offline.packageSid, hostProgram: host.program, bindingMatches })
}

export function compareSnapshots(before, after) {
  const left = JSON.stringify(before)
  const right = JSON.stringify(after)
  if (left !== right) throw new ArtifactVerificationError('Source changed during the operation.')
}

export async function snapshotTree(rootPath) {
  const output = []
  async function walk(directory, relative = '') {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      const childRelative = path.join(relative, entry.name)
      const absolute = path.join(directory, entry.name)
      const info = await lstat(absolute)
      if (info.isSymbolicLink()) {
        throw new ArtifactVerificationError('Reparse points are not allowed in protected data.')
      }
      if (info.isDirectory()) await walk(absolute, childRelative)
      else output.push({
        path: childRelative.replaceAll('\\', '/'),
        bytes: info.size,
        mtimeMs: Math.trunc(info.mtimeMs),
        sha256: await hashFile(absolute),
      })
    }
  }
  await walk(rootPath)
  output.sort((a, b) => a.path.localeCompare(b.path))
  return output
}
