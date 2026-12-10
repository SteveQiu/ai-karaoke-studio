import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { createRequire } from 'node:module'
import { assertQaPath } from './release-target-policy.mjs'
import { snapshotProtectedSources, validateApproval } from './release-artifact-verification.mjs'
import { assertOwnedNetworkDiagnostic, assertOwnedTempNativeObservation, readOwnedTempObjectNameMeasurement } from './capture-release-ui.mjs'

export const ORIGINAL_CANDIDATE = Object.freeze({
  repository: 'SteveQiu/ai-karaoke-studio', runId: '48466413766', attempt: 1, artifactId: '16363703730',
  archiveBytes: 2248363425, archiveSha256: 'c36d4a4d0321d8aa0774fa719abdab0b6aae6e24023760c0abe8a56665d99a6b',
  sourceCommit: 'ab9a32e28f6436a4cb5c696d6798d93bd23918c2',
  approvalCommit: '4792efc4300ea46621389803e4a5bdd47d937fc1',
  approvalPath: '.squad/approvals/release-1.0.0-full-ghost-run16-ab9a32e2-20261209.json',
})
const WORKFLOW = '.github/workflows/windows-owned-temp-diagnostic.yml'
const hash = data => createHash('sha256').update(data).digest('hex')
const safeError = (message, details) => Object.assign(new Error(message), { diagnosticSafe: true, details })
const fail = message => { throw safeError(message) }
const RECEIPT_BOUND_BYTES = 131072
const PREPARE_ENTRY_RECEIPT = 'qa/owned-temp-diagnostic-prepare-entry.json'
const PREPARE_ERROR_RECEIPT = 'qa/owned-temp-diagnostic-prepare-error.json'
const MULTI_ABSOLUTE_PATH = /[A-Za-z]:\\[^\r\n]*\s+[A-Za-z]:\\/
async function fileHash(file) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}
function sanitizeToolPath(name, value) {
  if (typeof value !== 'string') fail(`Explicit ${name} diagnostic tool path missing`)
  if (value !== value.trim() || !value.length || /[\r\n\0]/.test(value) || MULTI_ABSOLUTE_PATH.test(value)) {
    fail(`Explicit ${name} diagnostic tool path is not a single executable path`)
  }
  if (!path.win32.isAbsolute(value)) fail(`Explicit ${name} diagnostic tool path missing`)
  return value
}
function diagnosticToolPaths() {
  return {
    node: sanitizeToolPath('node', process.execPath),
    pwsh: sanitizeToolPath('pwsh', process.env.DIAGNOSTIC_PWSH),
    python: sanitizeToolPath('python', process.env.DIAGNOSTIC_PYTHON),
    git: sanitizeToolPath('git', process.env.DIAGNOSTIC_GIT),
    npmCommand: sanitizeToolPath('npm-command', process.env.DIAGNOSTIC_NPM_COMMAND),
  }
}
function typedError(error) {
  return {
    name: ['Error', 'TypeError', 'SyntaxError', 'RangeError', 'ArtifactVerificationError'].includes(error?.name) ? error.name : 'Error',
    code: ['EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'ENOSPC', 'EIO', 'EINVAL', 'EMFILE', 'ENFILE', 'EROFS'].includes(error?.code)
      ? error.code : 'UNCLASSIFIED',
  }
}
function prepareFailureReceipt(error, phase, tool, areaCreated) {
  return {
    kind: 'diagnostic-preparation-failed',
    phase,
    tool,
    ...typedError(error),
    areaCreated,
    errorReceipt: 'unavailable',
    areaReceipt: 'unavailable',
  }
}
function preparationReceipt(receipt) {
  return {
    kind: receipt.kind,
    phase: receipt.phase,
    tool: receipt.tool,
    name: receipt.name,
    code: receipt.code,
    areaCreated: receipt.areaCreated,
    context: {
      area: 'qa/owned-temp-diagnostic',
    },
    observedAt: new Date().toISOString(),
  }
}
async function writeBoundedReceipt(file, payload) {
  const body = JSON.stringify(payload)
  if (Buffer.byteLength(body) > RECEIPT_BOUND_BYTES) fail('Diagnostic receipt exceeds safe bound')
  await writeFile(file, body, { flag: 'wx' })
}
function run(program, args, cwd, { input, limit = 1048576 } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }; delete env.GITHUB_TOKEN
    const child = spawn(program, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let output = '', error = '', bytes = 0, overflow = false
    const capture = (chunk, stderr) => {
      bytes += chunk.length
      if (bytes > limit) { overflow = true; child.kill(); return }
      if (stderr) error += chunk.toString(); else output += chunk.toString()
    }
    child.stdout.on('data', b => capture(b, false)); child.stderr.on('data', b => capture(b, true))
    child.on('error', () => reject(safeError('Diagnostic child could not start')))
    child.on('close', code => code === 0 && !overflow && !error ? resolve(output.trim())
      : reject(safeError(`Diagnostic child failed (exit ${code}, outputBound=${overflow})`,
        { program: path.basename(program), exitCode: code, stdout: output, stderr: error, outputBound: overflow })))
    child.stdin.end(input)
  })
}
export function assertOfficialMetadata(artifact, attempt) {
  const p = ORIGINAL_CANDIDATE
  if (!Number.isSafeInteger(attempt?.repository?.id) || attempt.repository.id <= 0
    || String(artifact?.id) !== p.artifactId || artifact.expired !== false
    || artifact.name !== `windows-full-CANDIDATE-${p.approvalCommit}-${p.runId}`
    || artifact.size_in_bytes !== p.archiveBytes || String(artifact.workflow_run?.id) !== p.runId
    || artifact.workflow_run.head_sha !== p.approvalCommit
    || artifact.workflow_run.repository_id !== attempt?.repository?.id
    || artifact.workflow_run.head_repository_id !== attempt.repository.id
    || (artifact.digest != null && artifact.digest !== `sha256:${p.archiveSha256}`)
    || String(attempt.id) !== p.runId || attempt.run_attempt !== p.attempt
    || attempt.repository.full_name !== p.repository || attempt.head_repository.full_name !== p.repository
    || attempt.head_sha !== p.approvalCommit || attempt.event !== 'workflow_dispatch'
    || attempt.path !== '.github/workflows/windows-exe-candidate.yml' || attempt.status !== 'completed') {
    fail('Original official artifact/run/attempt metadata differs')
  }
}
export function artifactLocation(location) {
  const url = new URL(location)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
    || !/^productionresultssa[0-9]+\.blob\.core\.windows\.net$/.test(url.hostname)
    || !url.pathname.startsWith('/actions-results/')) fail('Artifact redirect outside approved result storage')
  return url.href
}
export function assertDiagnosticPurpose(reports, approval) {
  if (!reports.some(report => report.purpose === 'owned-temp-diagnostic-only'
    && report.sourceCommit === approval.targetCommit
    && report.protectedSourceSha256 === approval.source.sha256
    && isDeepStrictEqual(report.originalCandidate, ORIGINAL_CANDIDATE))) {
    fail('Canonical Tank evidence does not authorize this exact diagnostic-only dual-source reuse')
  }
}
export function validateDiagnosticProbe(envelope, expected) {
  assertOwnedNetworkDiagnostic(envelope.result, expected)
  if (envelope.result.resource?.success !== true || envelope.result.resource.httpStatusCode !== 200) {
    fail('Diagnostic positive resource result is not HTTP200')
  }
  const samples = envelope.attempt?.nativeCheckpoints
  if (!Array.isArray(samples) || !isDeepStrictEqual(samples.map(s => s.state?.phase),
    ['baseline', 'before-resource', 'stream-held', 'after-close', 'resources-destroyed'])) fail('Diagnostic checkpoint sequence differs')
  const measurements = []
  for (const sample of samples) {
    const o = sample.native, n = JSON.parse(o?.stdout ?? 'null')
    if (o?.diagnosticRequestBound !== true || o.exitConfirmed !== true
      || o.stdoutCapture?.eof !== true || o.stdoutCapture.truncated !== false || o.stdoutCapture.error !== null
      || o.stderrCapture?.eof !== true || o.stderrCapture.truncated !== false || o.stderrCapture.error !== null
      || o.stderr !== '' || Buffer.byteLength(o.stdout) > 2097152
      || !isDeepStrictEqual(o.expected, expected) || n?.requestNonce !== expected.nonce
      || n.kind !== 'owned-temp-native-observation' || n.complete !== false || n.coverage !== 'incomplete'
      || !Array.isArray(n.handles) || n.handles.length > 8192
      || sample.state.nonce !== expected.nonce || sample.state.startTicks !== expected.startTicks
      || sample.state.released !== false || sample.release?.nonce !== expected.nonce
      || sample.release.startTicks !== expected.startTicks
      || sample.release.phase !== sample.state.phase || sample.release.released !== true) fail('Diagnostic native raw/request/transport binding differs')
    let adopted = false
    try { assertOwnedTempNativeObservation({ ...o, result: n }, expected); adopted = true } catch { /* Expected refusal, never acceptance. */ }
    if (adopted) fail('Diagnostic native observation unexpectedly eligible for ownership adoption')
    for (const row of n.handles.filter(r => r?.objectName != null)) {
      try { measurements.push({ phase: sample.state.phase, pid: row.pid, handleValue: row.handleValue,
        ...readOwnedTempObjectNameMeasurement(n, row) }) }
      catch { measurements.push({ phase: sample.state.phase, pid: row.pid, handleValue: row.handleValue, status: 'invalid' }) }
    }
  }
  if (!measurements.length || measurements.length > 80) fail('No bounded namespace attempt data collected')
  if (measurements.some(m => m.status === 'invalid')) fail('Namespace measurement binding malformed; raw data remains unresolved')
  return { kind: 'owned-temp-diagnostic-probe-only', ownershipAcceptance: 'refused-incomplete',
    independentApproval: false, measurements }
}
async function sourceGate(root, toolPaths) {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true'
    || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.env.RUNNER_OS !== 'Windows'
    || process.env.ImageOS !== 'win22' || !process.env.ImageVersion
    || process.env.GITHUB_REPOSITORY !== ORIGINAL_CANDIDATE.repository
    || !/^[1-9][0-9]*$/.test(process.env.GITHUB_RUN_ID ?? '')
    || !/^[1-9][0-9]*$/.test(process.env.GITHUB_RUN_ATTEMPT ?? '')) fail('Diagnostic requires genuine canonical hosted Windows')
  const commit = process.env.APPROVAL_COMMIT, approvalPath = process.env.APPROVAL_PATH
  if (!/^[0-9a-f]{40}$/.test(commit ?? '') || !/^\.squad\\approvals\\[a-z0-9][a-z0-9._-]*\.json$/.test(approvalPath ?? '')
    || approvalPath.includes('..')) fail('Invalid explicit diagnostic approval inputs')
  if (await run(toolPaths.git, ['rev-parse', 'HEAD'], root) !== commit
    || await run(toolPaths.git, ['status', '--porcelain=v1', '--untracked-files=all'], root)) fail('Diagnostic checkout is not clean approval HEAD')
  const source = await snapshotProtectedSources(root)
  if (!source.files.some(f => f.path === WORKFLOW)) fail('Diagnostic workflow absent from actual protected source inventory')
  const approval = await validateApproval(root, approvalPath, { expectedHead: commit, expectedSource: source, expectedTarget: 'full' })
  const executing = process.env.GITHUB_WORKFLOW_SHA
  if (!/^[0-9a-f]{40}$/.test(executing ?? '')
    || await run(toolPaths.git, ['rev-parse', `${executing}:${WORKFLOW}`], root)
      !== await run(toolPaths.git, ['rev-parse', `${approval.targetCommit}:${WORKFLOW}`], root)) fail('Executing workflow differs from reviewed source')
  const reports = []
  for (const item of approval.approval.evidence) {
    const bytes = await readFile(path.join(root, item.path))
    if (hash(bytes) !== item.sha256) fail('Diagnostic purpose evidence changed after canonical validation')
    reports.push(JSON.parse(bytes))
  }
  assertDiagnosticPurpose(reports, approval)
  const tools = []
  for (const [name, program] of [['node', toolPaths.node], ['pwsh', toolPaths.pwsh],
    ['python', toolPaths.python], ['git', toolPaths.git],
    ['npm-command', toolPaths.npmCommand],
    ['npm-cli', path.join(path.dirname(toolPaths.node), 'node_modules', 'npm', 'bin', 'npm-cli.js')]]) {
    const item = await lstat(program)
    if (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1) fail('Diagnostic tool is not an unlinked regular file')
    tools.push({ name, path: program, bytes: item.size, sha256: await fileHash(program) })
  }
  if (process.version !== 'v25.8.1') fail('Diagnostic Node version differs from pinned workflow')
  return { sourceCommit: approval.targetCommit, approvalCommit: commit, approvalSha256: approval.sha256,
    protectedSourceSha256: source.sha256, protectedFiles: source.files, tools,
    workflowSha: executing, runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT }
}
async function jsonApi(suffix, token) {
  const response = await fetch(`https://api.github.com/repos/${ORIGINAL_CANDIDATE.repository}/actions/${suffix}`, {
    redirect: 'manual', signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
  })
  if (response.status !== 200) fail('Original GitHub metadata unavailable; no redirect accepted')
  const chunks = []; let count = 0
  for await (const chunk of response.body) {
    count += chunk.length
    if (count > 1048576) fail('Original metadata bound exceeded')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
async function downloadArchive(file, token) {
  const p = ORIGINAL_CANDIDATE
  const response = await fetch(`https://api.github.com/repos/${p.repository}/actions/artifacts/${p.artifactId}/zip`, {
    redirect: 'manual', signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  })
  if (response.status !== 302) fail('Official artifact did not return expected storage redirect')
  const location = artifactLocation(response.headers.get('location'))
  await response.body?.cancel()
  const body = await fetch(location, { redirect: 'manual', signal: AbortSignal.timeout(600000) })
  if (body.status !== 200 || (body.headers.has('content-length') && Number(body.headers.get('content-length')) !== p.archiveBytes)) {
    fail('Original archive response status/length differs')
  }
  const stream = await open(file, 'wx')
  const h = createHash('sha256'); let bytes = 0
  try {
    for await (const chunk of body.body) {
      bytes += chunk.length
      if (bytes > p.archiveBytes) fail('Original archive exceeds bound')
      h.update(chunk)
      await stream.writeFile(chunk)
    }
  } catch {
    fail('Original archive transfer failed; partial bytes retained, signed URL not logged')
  } finally { await stream.close() }
  if (bytes !== p.archiveBytes || h.digest('hex') !== p.archiveSha256) fail('Original full archive digest differs')
}
async function originalVerification(root, candidatePath, toolPaths) {
  const p = ORIGINAL_CANDIDATE, original = path.join(root, 'qa', 'diagnostic-original-source')
  await assertQaPath(root, original)
  if (await run(toolPaths.git, ['rev-parse', 'HEAD'], original) !== p.approvalCommit
    || await run(toolPaths.git, ['status', '--porcelain=v1', '--untracked-files=all'], original)) fail('Original canonical checkout differs')
  const originalSource = await snapshotProtectedSources(original)
  await validateApproval(original, p.approvalPath, {
    expectedHead: p.approvalCommit, expectedSource: originalSource, expectedTarget: 'full',
  })
  for (const name of ['package.json', 'package-lock.json']) {
    if (await fileHash(path.join(root, name)) !== await fileHash(path.join(original, name))) {
      fail('Minimal diagnostic runtime metadata/dependency contract differs from original')
    }
  }
  const input = JSON.stringify({ root: original, releaseDir: candidatePath })
  const script = `import {verifyCandidateRelease} from './scripts/release-artifact-verification.mjs';
const r=await verifyCandidateRelease(${input});
console.log(JSON.stringify({kind:'original-canonical-candidate-verification',source:r.provenance.source,
approval:r.provenance.approval,artifacts:r.artifacts,provenanceSha256:${JSON.stringify(await fileHash(path.join(candidatePath, 'provenance.json')))}}));`
  const verified = JSON.parse(await run(process.execPath, ['--input-type=module', '-e', script], original))
  if (verified.source.head !== p.sourceCommit || verified.source.approvalCommit !== p.approvalCommit
    || verified.approval.path.replaceAll('\\', '/') !== p.approvalPath) fail('Original canonical package provenance differs')
  const require = createRequire(path.join(original, 'package.json'))
  const asar = require.resolve('@electron/asar')
  if (!asar.toLowerCase().startsWith(`${original}${path.sep}node_modules${path.sep}`.toLowerCase())) fail('Original verifier dependency escaped original checkout')
  return { ...verified, verifierSha256: await fileHash(path.join(original, 'scripts', 'release-artifact-verification.mjs')),
    asar: { path: asar, sha256: await fileHash(asar) }, observedAt: new Date().toISOString() }
}
async function main() {
  const [mode, raw] = process.argv.slice(2)
  if (mode === '--validate-diagnostic-probe') {
    const chunks = []; let count = 0
    for await (const chunk of process.stdin) {
      count += chunk.length; if (count > 33554432) fail('Diagnostic validation input bound exceeded')
      chunks.push(chunk)
    }
    console.log(JSON.stringify(validateDiagnosticProbe(JSON.parse(Buffer.concat(chunks).toString('utf8')), JSON.parse(raw))))
    return
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const token = process.env.GITHUB_TOKEN; delete process.env.GITHUB_TOKEN
  const area = path.join(root, 'qa', 'owned-temp-diagnostic')
  const authorization = path.join(area, 'authorization.json')
  const prepareEntryPath = path.join(root, PREPARE_ENTRY_RECEIPT.replaceAll('/', path.sep))
  const prepareErrorPath = path.join(root, PREPARE_ERROR_RECEIPT.replaceAll('/', path.sep))
  if (mode === '--prepare') {
    let phase = 'preflight-entry', tool = 'path-policy'
    let areaCreated = false, errorPathSafe = false
    try {
      await assertQaPath(root, prepareEntryPath)
      phase = 'preflight-error'
      await assertQaPath(root, prepareErrorPath)
      errorPathSafe = true
      try {
        await lstat(prepareErrorPath)
        throw Object.assign(safeError('Preparation error receipt already exists'), { code: 'EEXIST' })
      } catch (error) { if (error.code !== 'ENOENT') throw error }
      phase = 'preflight-area'
      await assertQaPath(root, area)
      phase = 'preflight-authorization'
      await assertQaPath(root, authorization)
      phase = 'prepare-entry'; tool = 'filesystem'
      await writeBoundedReceipt(prepareEntryPath, {
        kind: 'diagnostic-preparation-entry',
        phase,
        mode,
        observedAt: new Date().toISOString(),
      })
      if (!token) fail('Read-only official artifact token missing')
      phase = 'source-gate'; tool = 'source-gate'
      const toolPaths = diagnosticToolPaths()
      const diagnosticSource = await sourceGate(root, toolPaths)
      phase = 'prepare-area'; tool = 'filesystem'
      const files = ['candidate.zip', 'official-metadata.json', 'extraction.json', 'original-verification.json', 'authorization.json', 'error.json']
      for (const name of files) await assertQaPath(root, path.join(area, name))
      await mkdir(area, { recursive: false })
      areaCreated = true
      phase = 'official-metadata'; tool = 'github-api'
      const artifact = await jsonApi(`artifacts/${ORIGINAL_CANDIDATE.artifactId}`, token)
      const attempt = await jsonApi(`runs/${ORIGINAL_CANDIDATE.runId}/attempts/${ORIGINAL_CANDIDATE.attempt}`, token)
      assertOfficialMetadata(artifact, attempt)
      await writeFile(path.join(area, 'official-metadata.json'), JSON.stringify({ artifact, attempt }), { flag: 'wx' })
      phase = 'complete-original-archive'; tool = 'archive-download'
      await downloadArchive(path.join(area, 'candidate.zip'), token)
      phase = 'safe-bounded-extraction'; tool = 'python-extractor'
      await assertQaPath(root, path.join(root, 'qa', 'diagnostic-original-source'))
      const extraction = JSON.parse(await run(toolPaths.python, ['-B',
        path.join(root, 'scripts', 'extract-owned-diagnostic-candidate.py'), path.join(area, 'candidate.zip'),
        path.join(root, 'qa', 'diagnostic-original-source'), path.join(area, 'extraction.json')], root))
      phase = 'original-canonical-source-verification'; tool = 'original-verifier'
      const originalVerificationReceipt = await originalVerification(root, extraction.candidatePath, toolPaths)
      await writeFile(path.join(area, 'original-verification.json'), JSON.stringify(originalVerificationReceipt), { flag: 'wx' })
      await writeFile(authorization, JSON.stringify({ kind: 'dual-source-owned-temp-diagnostic-only', independentApproval: false,
        originalCandidate: ORIGINAL_CANDIDATE, diagnosticSource, candidatePath: extraction.candidatePath,
        originalVerification: originalVerificationReceipt }), { flag: 'wx' })
    } catch (error) {
      const receipt = prepareFailureReceipt(error, phase, tool, areaCreated)
      if (errorPathSafe) {
        try {
          await writeBoundedReceipt(prepareErrorPath, preparationReceipt(receipt))
          receipt.errorReceipt = 'created'
        }
        catch (receiptError) {
          receipt.errorReceipt = typedError(receiptError).code
        }
      }
      if (areaCreated) {
        try {
          await writeBoundedReceipt(path.join(area, 'error.json'), preparationReceipt(receipt))
          receipt.areaReceipt = 'created'
        } catch (receiptError) { receipt.areaReceipt = typedError(receiptError).code }
      }
      // Workflow filters this fixed schema into its independently preflighted, exclusively owned log.
      console.error(JSON.stringify(receipt))
      throw error
    }
  } else if (mode === '--authorize-runtime') {
    await assertQaPath(root, prepareEntryPath); await assertQaPath(root, prepareErrorPath)
    await assertQaPath(root, area); await assertQaPath(root, authorization)
    const toolPaths = diagnosticToolPaths()
    const diagnosticSource = await sourceGate(root, toolPaths)
    const record = JSON.parse(await readFile(authorization, 'utf8'))
    if (record.kind !== 'dual-source-owned-temp-diagnostic-only' || record.independentApproval !== false
      || !isDeepStrictEqual(record.originalCandidate, ORIGINAL_CANDIDATE)
      || !isDeepStrictEqual(record.diagnosticSource, diagnosticSource)) fail('Diagnostic dual-source authorization drifted')
    const stage = path.join(root, 'qa', 'diagnostic-original-source', 'qa', path.basename(record.candidatePath))
    if (record.candidatePath !== stage || !/^\.release-staging-[0-9a-f]{24}$/.test(path.basename(stage))) fail('Original candidate location changed')
    await assertQaPath(root, stage)
    const verified = await originalVerification(root, stage, toolPaths)
    if (!isDeepStrictEqual(verified.artifacts, record.originalVerification.artifacts)
      || verified.provenanceSha256 !== record.originalVerification.provenanceSha256) fail('Original candidate changed before runtime')
    console.log(JSON.stringify({ ...record, originalVerification: verified }))
  } else fail('Explicit diagnostic preparation/runtime mode required')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => {
    console.error(JSON.stringify({ kind: 'diagnostic-command-failed', ...typedError(error) }))
    process.exitCode = 1
  })
}
