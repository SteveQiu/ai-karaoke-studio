import { randomBytes, createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFile, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  readPackageMetadata, releaseVersionDirectory, verifyApprovedRelease, verifyCandidateRelease, verifyInstallerAcceptance,
} from './release-artifact-verification.mjs'
import { assertQaPath } from './release-target-policy.mjs'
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
