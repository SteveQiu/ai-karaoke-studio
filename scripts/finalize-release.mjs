import { randomBytes, createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  readPackageMetadata, releaseVersionDirectory, verifyApprovedRelease, verifyCandidateRelease, verifyInstallerAcceptance,
} from './release-artifact-verification.mjs'
import { acceptanceProfile, assertQaPath, provenancePackageFormat, releaseArtifactNames } from './release-target-policy.mjs'
import { promoteOwnedRelease } from './deploy-release.mjs'
import { acquireOperationLock } from './release-operation-lock.mjs'
import { publishAcceptedWebsite } from './publish-website-release.mjs'
import { captureLocalDownloads, syncAcceptedLocalDownloads } from './local-website-downloads.mjs'

async function copyRegularTree(from, to, root, existingRoot = false) {
  await assertQaPath(root, to)
  const info = await lstat(from)
  if (info.isDirectory() && !info.isSymbolicLink()) {
    if (!existingRoot) await mkdir(to)
    for (const entry of await readdir(from)) await copyRegularTree(path.join(from, entry), path.join(to, entry), root)
  } else if (info.isFile() && info.nlink === 1) {
    await copyFile(from, to)
  } else {
    throw new Error('Finalization refuses links or non-regular candidate files.')
  }
}

export async function hasAcceptedRelease(root) {
  const { version } = await readPackageMetadata(root)
  try {
    await lstat(path.join(releaseVersionDirectory(root, version), 'provenance.json'))
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

function committedGit(root, args) {
  const result = spawnSync('git', args, { cwd: root, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`Cannot discover installed acceptance: ${result.stderr?.toString().trim() || 'git failed'}`)
  return result.stdout
}

export async function discoverAcceptedCandidate(root, dependencies = {}) {
  const git = dependencies.git ?? committedGit
  const head = (await git(root, ['rev-parse', 'HEAD'])).toString().trim()
  const changed = (await git(root, ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', head]))
    .toString().split('\0').filter(Boolean)
  const attestations = []
  for (const relative of changed) {
    if (!/^\.squad\/agents\/tank\/[A-Za-z0-9._/-]+\.json$/.test(relative) || relative.includes('..')) continue
    const content = await git(root, ['cat-file', 'blob', `${head}:${relative}`])
    let attestation
    try { attestation = JSON.parse(content.toString()) } catch {
      throw new Error(`Cannot discover installed acceptance: invalid committed Tank JSON ${relative}.`)
    }
    if (attestation.kind === 'karaoke-installer-acceptance-attestation') {
      attestations.push({ relative, attestation, sha256: createHash('sha256').update(content).digest('hex') })
    }
  }
  if (!attestations.length) return null
  if (attestations.length !== 1) throw new Error('Ambiguous installed acceptance attestations at current HEAD.')
  const { relative, attestation, sha256 } = attestations[0]
  const profile = acceptanceProfile(attestation, 'attestation')
  const { version } = await readPackageMetadata(root)
  if (attestation.packageVersion !== version) {
    throw new Error('Current installed acceptance is for a different package version; refusing to rebuild or publish.')
  }
  const qaRoot = path.join(root, 'qa')
  await assertQaPath(root, path.join(qaRoot, '.release-discovery'))
  const matches = []
  let entries
  try { entries = await readdir(qaRoot) } catch (error) {
    throw new Error(`Accepted candidate directory is unavailable; refusing to rebuild. ${error.message}`)
  }
  for (const name of entries) {
    if (!/^\.release-staging-[0-9a-f]{24}$/.test(name)) continue
    const directory = await assertQaPath(root, path.join(qaRoot, name))
    if (!(await lstat(directory)).isDirectory()) throw new Error(`Canonical candidate is not a directory: ${name}.`)
    const provenancePath = await assertQaPath(root, path.join(directory, 'provenance.json'))
    let provenance
    try { provenance = JSON.parse(await readFile(provenancePath, 'utf8')) } catch (error) {
      throw new Error(`Cannot inspect canonical candidate ${name}; refusing to rebuild. ${error.message}`)
    }
    if (provenance.packageVersion !== version) continue
    if (acceptanceProfile(provenance, 'provenance') !== profile) continue
    if (provenance.target !== attestation.target
      || provenance.source?.head !== attestation.sourceCommit
      || provenance.source?.approvalCommit !== attestation.sourceApprovalCommit
      || provenance.approval?.sha256 !== attestation.sourceApprovalSha256) continue
    const inventory = (items, recorded = false) => Array.isArray(items) ? JSON.stringify(items.map((item) =>
      ({ name: recorded ? path.posix.basename(String(item.path).replaceAll('\\', '/')) : item.name,
        sha256: item.sha256, bytes: item.bytes })).sort((a, b) => String(a.name).localeCompare(String(b.name)))) : null
    if (!inventory(attestation.artifacts) || inventory(provenance.artifacts, true) !== inventory(attestation.artifacts)) continue
    matches.push(directory)
  }
  if (matches.length !== 1) {
    throw new Error(`Expected one exact accepted candidate, found ${matches.length}; restore the bound candidate, do not rebuild.`)
  }
  const matchedProvenance = JSON.parse(await readFile(path.join(matches[0], 'provenance.json'), 'utf8'))
  for (const relativePath of [
    'SHA256SUMS.txt', path.join('win-unpacked', 'resources', 'app.asar'),
    ...releaseArtifactNames(version, provenancePackageFormat(matchedProvenance)),
  ]) await assertQaPath(root, path.join(matches[0], relativePath))
  const candidate = await (dependencies.verifyCandidateRelease ?? verifyCandidateRelease)({ root, releaseDir: matches[0] })
  const provenance = {
    ...candidate.provenance, verdict: 'APPROVE', publishable: true,
    installerAcceptance: { status: 'passed', path: relative, sha256 },
  }
  await (dependencies.verifyInstallerAcceptance ?? verifyInstallerAcceptance)(root, provenance, candidate.artifacts, candidate.approval)
  if ((await git(root, ['rev-parse', 'HEAD'])).toString().trim() !== head) {
    throw new Error('HEAD changed during installed acceptance discovery; retry without changing source.')
  }
  return { candidate: path.relative(root, matches[0]), acceptance: relative, target: candidate.provenance.target }
}

async function finalizeCandidate(root, candidatePath, acceptancePath, target) {
  const candidateDir = await assertQaPath(root, path.resolve(root, candidatePath))
  const candidate = await verifyCandidateRelease({ root, releaseDir: candidateDir })
  if (target && target !== candidate.provenance.target) throw new Error('Requested target differs from the accepted candidate.')
  const relative = String(acceptancePath).replaceAll('\\', '/')
  if (!/^\.squad\/agents\/tank\/[A-Za-z0-9._/-]+\.json$/.test(relative)
    || relative.includes('..') || relative.includes('//')) {
    throw new Error('Acceptance must reference a new committed Tank attestation under .squad/agents/tank/.')
  }
  const committed = spawnSync('git', ['cat-file', 'blob', `HEAD:${relative}`], { cwd: root, windowsHide: true })
  if (committed.status !== 0) throw new Error('Committed installed-acceptance attestation is missing.')
  const provenance = structuredClone(candidate.provenance)
  provenance.verdict = 'APPROVE'
  provenance.publishable = true
  provenance.installerAcceptance = {
    status: 'passed', path: relative,
    sha256: createHash('sha256').update(committed.stdout).digest('hex'),
  }
  // Verify independent committed acceptance before writing any promoted provenance.
  await verifyInstallerAcceptance(root, provenance, candidate.artifacts, candidate.approval)
  const token = randomBytes(16).toString('hex')
  const stage = path.join(root, 'qa', `.release-staging-finalize-${token}`)
  await assertQaPath(root, stage)
  await mkdir(stage)
  try {
    await copyRegularTree(candidateDir, stage, root, true)
    provenance.hashesPath = `release/${candidate.version}/SHA256SUMS.txt`
    for (const artifact of provenance.artifacts) {
      artifact.path = `release/${candidate.version}/${path.basename(artifact.path)}`
    }
    await writeFile(path.join(stage, 'provenance.json'), `${JSON.stringify(provenance, null, 2)}\n`)
    await promoteOwnedRelease(stage, root, candidate.version, token)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function completeArtifactRelease(root, options = {}) {
  if (!options.candidate || !options.acceptance) {
    throw new Error('Artifact-only finalization requires an explicit candidate and committed installed acceptance.')
  }
  let deployLock
  let releaseLock
  try {
    deployLock = await acquireOperationLock({ lockPath: path.join(root, '.deploy-release.lock'), command: 'finalize-artifacts' })
    releaseLock = await acquireOperationLock({ lockPath: path.join(root, '.release.lock'), command: 'finalize-artifacts' })
    await finalizeCandidate(root, options.candidate, options.acceptance, options.target)
    const approved = await verifyApprovedRelease({ root })
    return {
      code: 0, packaged: true, publishable: true, version: approved.version,
      artifacts: approved.artifacts, websitePublished: false,
      msixSigning: approved.provenance.verification?.msixSigning?.mode ?? 'none',
      acceptanceProfile: acceptanceProfile(approved.provenance, 'provenance'),
      text: `Accepted artifacts delivered to release\\${approved.version} (${acceptanceProfile(approved.provenance, 'provenance')}); no website publication or Store readiness/certification. Finalization does not sign/rebuild.\n`
        + `MSIX signing: ${approved.provenance.verification?.msixSigning?.mode ?? 'none'} (no public trusted-signature claim).\n`
        + Object.values(approved.artifacts).map(artifact =>
          `${artifact.name}: ${artifact.bytes} bytes, SHA256 ${artifact.sha256}`).join('\n'),
    }
  } finally {
    if (releaseLock) await releaseLock.release()
    if (deployLock) await deployLock.release()
  }
}

export async function completeWebsiteRelease(root, options = {}, dependencies = {}) {
  let deployLock
  let releaseLock
  try {
    deployLock = await acquireOperationLock({ lockPath: path.join(root, '.deploy-release.lock'), command: 'publish-website-release' })
    releaseLock = await acquireOperationLock({ lockPath: path.join(root, '.release.lock'), command: 'publish-website-release' })
    if (options.candidate) await finalizeCandidate(root, options.candidate, options.acceptance, options.target)
    const approved = await (dependencies.verifyApprovedRelease ?? verifyApprovedRelease)({ root })
    if (options.target && options.target !== approved.provenance.target) throw new Error('Requested target differs from the accepted release.')
    if (options.approval && options.approval !== approved.provenance.approval.path) {
      throw new Error('Requested approval differs from the accepted release.')
    }
    const snapshot = await captureLocalDownloads(root)
    const published = await (dependencies.publishAcceptedWebsite ?? publishAcceptedWebsite)(root)
    let local
    try {
      local = await (dependencies.syncAcceptedLocalDownloads ?? syncAcceptedLocalDownloads)(root, approved, published, snapshot)
    } catch (error) {
      throw new Error(`Website was published, but local downloads synchronization failed; release is NOT complete. ${error.message} Preserve local work and retry npm run release.`)
    }
    return {
      code: 0, packaged: true, publishable: true, version: approved.version, published, local,
      text: `Released Karaoke Studio ${approved.version}: ${published.url}\nVerified website and ${local.path}: ${published.bytes} bytes, SHA256 ${published.sha256}. No Store submission.`,
    }
  } finally {
    if (releaseLock) await releaseLock.release()
    if (deployLock) await deployLock.release()
  }
}
