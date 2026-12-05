import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { releaseTarget } from './release-target-policy.mjs'
import { assertMsixConfiguration } from './windows-store-package.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Bind the small reviewed scope-selection hook; edits require independent review.
const INSTALLER_INCLUDE_SHA256 = 'b08cbb364663dc75aacc64a4acd9de046a4034937cae013f037a1501f82f5def'
const NSIS_BUILD_INPUTS_SHA256 = 'cd894a57a1e2b1c4c1dab1a19ece138801e36e418f3421809a08308444187e27'
const NSIS_RUNTIME_MANIFEST_SHA256 = '484c993a575d4abdda62ed6c8fe8b0fb752ceca08b8fb08959865b0e112fe35b'
const NSIS_KEYS = new Set([
  'oneClick', 'perMachine', 'include', 'uninstallDisplayName',
  'deleteAppDataOnUninstall', 'allowToChangeInstallationDirectory',
  'createDesktopShortcut', 'createStartMenuShortcut',
  'useZip', 'differentialPackage',
])

export async function verifyNsisToolchainBuildInputs(sourceRoot) {
  let text = (await readFile(path.join(sourceRoot, 'build', 'nsis-toolchain.json'), 'utf8'))
    .replaceAll('\r\n', '\n')
  let manifest = JSON.parse(text)
  if (manifest.phase === 'published-approved') {
    await verifyPinnedNsisPolicy(sourceRoot)
    // Keep the accepted producer's build-only source identity after integration.
    manifest = { ...manifest, phase: 'build-only', artifact: null }
    text = JSON.stringify(manifest, null, 2) + '\n'
  }
  if (createHash('sha256').update(text).digest('hex') !== NSIS_BUILD_INPUTS_SHA256) {
    throw new Error('NSIS toolchain build manifest changed; independent review is required.')
  }
  const fail = (condition) => {
    if (!condition) throw new Error('NSIS toolchain build inputs differ from the reviewed build-only policy.')
  }
  fail(manifest.schemaVersion === 1 && manifest.kind === 'karaoke-nsis-toolchain'
    && manifest.phase === 'build-only' && manifest.artifact === null
    && manifest.version === '3.11-karaoke-crc1'
    && manifest.workflow === '.github/workflows/build-nsis-toolchain.yml')
  const urls = {
    nsis: 'https://codeload.github.com/NSIS-Dev/nsis/zip/7359413009afd4f0fff472d841fc2f2cc0e0a5f8',
    zlib: 'https://codeload.github.com/madler/zlib/zip/51b7f2abdade71cd9bb0e7a373ef2610ec6f9daf',
    python: 'https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip',
    scons: 'https://files.pythonhosted.org/packages/b8/a7/823091100c88d7d992c8c608d82a88ed59e227d13f8ccb33ea7a96d43d51/SCons-4.8.1-py3-none-any.whl',
    legacy: 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z',
  }
  fail(JSON.stringify(Object.keys(manifest.inputs ?? {}).sort()) === JSON.stringify(Object.keys(urls).sort()))
  for (const [name, url] of Object.entries(urls)) {
    const input = manifest.inputs[name]
    fail(input.url === url && /^[0-9a-f]{64}$/.test(input.sha256)
      && /^[0-9a-f]{128}$/.test(input.sha512)
      && Number.isSafeInteger(input.bytes) && input.bytes > 0
      && Object.keys(input).sort().join(',') === 'bytes,sha256,sha512,url')
  }
  fail(JSON.stringify(manifest.configuration) === JSON.stringify({
    targetArch: 'x86', unicode: true, maxStringLength: 8192,
    logging: false, crc: true, silent: true,
  }))
  fail(manifest.patch?.path === 'build/nsis-silent.patch'
    && manifest.patch.sha256 === '1ff0694ee4d1f8ba3be6ac73e271dfef054e05cabb1b6e7fa60aa411a86cff5f'
    && manifest.patch.originalMainSha256 === '3e0720bf3a9efdd9a4358bf687f55815cfd61c047d820f3c3243653915ac4fe5')
  const patch = (await readFile(path.join(sourceRoot, 'build', 'nsis-silent.patch'), 'utf8'))
    .replaceAll('\r\n', '\n')
  fail(createHash('sha256').update(patch).digest('hex') === manifest.patch.sha256)
  return manifest
}

export async function verifyPinnedNsisPolicy(sourceRoot, metadata) {
  const pkg = metadata ?? JSON.parse(await readFile(path.join(sourceRoot, 'package.json'), 'utf8'))
  const text = (await readFile(path.join(sourceRoot, 'build', 'nsis-toolchain.json'), 'utf8')).replaceAll('\r\n', '\n')
  const manifest = JSON.parse(text)
  const custom = pkg.build?.nsis?.customNsisBinary
  const requirePin = (condition) => {
    if (!condition) throw new Error('NSIS custom toolchain differs from the independently reviewed published pins.')
  }
  if (manifest.phase === 'build-only') {
    await verifyNsisToolchainBuildInputs(sourceRoot)
    requirePin(custom === undefined && pkg.build?.toolsets?.nsis === undefined)
    return null
  }
  requirePin(/^[0-9a-f]{64}$/.test(NSIS_RUNTIME_MANIFEST_SHA256)
    && createHash('sha256').update(text).digest('hex') === NSIS_RUNTIME_MANIFEST_SHA256)
  const original = JSON.stringify({ ...manifest, phase: 'build-only', artifact: null }, null, 2) + '\n'
  requirePin(createHash('sha256').update(original).digest('hex') === NSIS_BUILD_INPUTS_SHA256)
  const artifact = manifest.artifact
  requirePin(manifest.phase === 'published-approved' && artifact
    && Object.keys(artifact).sort().join(',') === 'bytes,inventory,provenance,review,sha256,sha512,url')
  requirePin(/^https:\/\/github\.com\/SteveQiu\/ai-karaoke-studio\/releases\/download\/[A-Za-z0-9][A-Za-z0-9._-]*\/nsis-3\.11-karaoke-crc1\.7z$/.test(artifact.url)
    && !artifact.url.includes('..')
    && /^[0-9a-f]{64}$/.test(artifact.sha256) && /^[0-9a-f]{128}$/.test(artifact.sha512)
    && Number.isSafeInteger(artifact.bytes) && artifact.bytes > 0)
  requirePin(artifact.review?.status === 'tank-approved'
    && /^[0-9a-f]{64}$/.test(artifact.review.evidenceSha256)
    && /^[0-9a-f]{40}$/.test(artifact.provenance?.sourceCommit)
    && /^[1-9][0-9]*$/.test(artifact.provenance.runId)
    && Number.isSafeInteger(artifact.provenance.runAttempt) && artifact.provenance.runAttempt > 0
    && /^[0-9a-f]{64}$/.test(artifact.provenance.sha256))
  requirePin(Array.isArray(artifact.inventory) && artifact.inventory.length > 0)
  const seen = new Set()
  for (const entry of artifact.inventory) {
    requirePin(Object.keys(entry).sort().join(',') === 'bytes,path,sha256'
      && typeof entry.path === 'string' && entry.path === entry.path.normalize('NFC')
      && !/[\\:\u0000-\u001f]/.test(entry.path) && !entry.path.startsWith('/')
      && entry.path.split('/').every(part => part && part !== '.' && part !== '..'
        && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
      && !seen.has(entry.path.toLowerCase())
      && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0
      && /^[0-9a-f]{64}$/.test(entry.sha256))
    seen.add(entry.path.toLowerCase())
    requirePin(!/^(mac|linux)\//i.test(entry.path) && !/^NSIS\.exe$/i.test(entry.path)
      && (!/^makensis.*(?:\.exe|\.cmd)?$/i.test(path.posix.basename(entry.path))
        || entry.path === 'Bin/makensis.exe'))
  }
  const stubs = ['Stubs/uninst']
  for (const compression of ['bzip2', 'bzip2_solid', 'lzma', 'lzma_solid', 'zlib', 'zlib_solid']) {
    for (const encoding of ['ansi', 'unicode']) stubs.push(`Stubs/${compression}-x86-${encoding}`)
  }
  requirePin(JSON.stringify(artifact.inventory.map(entry => entry.path).filter(value => value.startsWith('Stubs/')).sort())
    === JSON.stringify(stubs.sort()))
  for (const required of ['Bin/makensis.exe', 'Bin/zlib1.dll', 'elevate.exe', 'COPYING',
    'Sources/nsis-original.zip', 'Sources/zlib-original.zip', 'Sources/nsis-silent.patch',
    'Sources/NSIS-COPYING.txt', 'Sources/MODIFICATIONS.txt']) {
    requirePin(artifact.inventory.some(entry => entry.path === required && entry.bytes > 0))
  }
  requirePin(pkg.build?.toolsets?.nsis === undefined
    && custom && Object.keys(custom).sort().join(',') === 'checksum,url,version'
    && custom.url === artifact.url && custom.version === manifest.version && custom.checksum === artifact.sha256)
  return { manifest, manifestSha256: NSIS_RUNTIME_MANIFEST_SHA256 }
}

export async function verifyWindowsInstallerPolicy(sourceRoot, metadata, { target = 'full' } = {}) {
  releaseTarget(target)
  const pkg = metadata ?? JSON.parse(await readFile(path.join(sourceRoot, 'package.json'), 'utf8'))
  const lock = JSON.parse(await readFile(path.join(sourceRoot, 'package-lock.json'), 'utf8'))
  const build = pkg.build ?? {}
  const nsis = build.nsis ?? {}
  if (target === 'full') assertMsixConfiguration(pkg)
  const pinnedNsis = await verifyPinnedNsisPolicy(sourceRoot, pkg)
  const requirePolicy = (condition, message) => {
    if (!condition) throw new Error(`Windows installer policy: ${message}`)
  }
  requirePolicy(/^\d+\.\d+\.\d+$/.test(pkg.version)
    && lock.version === pkg.version && lock.packages?.['']?.version === pkg.version,
  'package and lockfile root versions must agree.')
  requirePolicy(pkg.author?.name === 'Karaoke Studio'
    && build.productName === 'Karaoke Studio'
    && nsis.uninstallDisplayName === build.productName,
  'EXE Publisher and DisplayName must consistently identify Karaoke Studio; MSIX uses separately approved reserved metadata.')
  requirePolicy(build.appId === 'com.karaokestudio.desktop',
    'the existing appId must be preserved for upgrades and uninstall registration.')
  requirePolicy(JSON.stringify(build.win?.target) === '["nsis"]' && !build.nsisWeb,
    'use the standalone NSIS installer, not a downloader or additional installer target.')
  requirePolicy(nsis.oneClick === false && nsis.perMachine === false
    && nsis.deleteAppDataOnUninstall === false
    && nsis.include === 'build/installer.nsh',
  'retain the assisted installer, silent per-user hook, and default data preservation.')
  requirePolicy(Object.keys(nsis).every((key) => (NSIS_KEYS.has(key) || (pinnedNsis && key === 'customNsisBinary'))),
    'unreviewed NSIS options or replacement scripts are not allowed.')
  // useZip alone still produces 7z when differential packaging is enabled.
  requirePolicy(nsis.useZip === true && nsis.differentialPackage === false,
    'use ZIP with differentialPackage disabled to avoid unsupported ARM64 BCJ extraction.')
  requirePolicy(build.extends === undefined || build.extends === null,
    'inherited builder configuration requires review before changing the app-only installer payload.')
  requirePolicy(build.extends === null || !['react-scripts', 'electron-webpack'].some((key) =>
    key in (pkg.dependencies ?? {}) || key in (pkg.devDependencies ?? {})),
  'automatic builder presets require review before changing the app-only installer payload.')
  // Windows file matchers supplement root matchers, rather than replacing them.
  for (const key of ['files', 'extraFiles', 'extraResources']) {
    requirePolicy(build.win?.[key] === undefined,
      `win.${key} requires review before changing the app-only installer payload.`)
  }
  for (const key of [
    'extraFiles', 'extraResources', 'beforePack', 'afterPack', 'afterSign',
    'beforeBuild', 'beforeArtifactBuild', 'artifactBuildStarted', 'artifactBuildCompleted',
  ]) {
    requirePolicy(build[key] === undefined,
      `${key} requires review before changing the app-only installer payload.`)
  }
  const include = (await readFile(path.join(sourceRoot, 'build', 'installer.nsh'), 'utf8'))
    .replaceAll('\r\n', '\n')
  requirePolicy(createHash('sha256').update(include).digest('hex') === INSTALLER_INCLUDE_SHA256,
    'the reviewed scope-only NSIS include changed; review before packaging.')
  return {
    version: pkg.version,
    displayName: nsis.uninstallDisplayName,
    publisher: pkg.author.name,
    silentArguments: '/S /currentuser',
    silentDefault: 'current-user; explicit /allusers remains supported',
    bundlewareCheck: 'configuration-only: standalone app payload, no extra installers or hooks',
    archiveFormat: 'zip; differentialPackage disabled; standard nsisunz extractor',
    runtimeVerification: 'pending exact candidate installer checks',
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    if (args.length && (args.length !== 1 || args[0] !== '--verify-toolchain-build-inputs')) {
      throw new Error('Expected no arguments or --verify-toolchain-build-inputs.')
    }
    console.log(JSON.stringify(args.length
      ? await verifyNsisToolchainBuildInputs(root)
      : await verifyWindowsInstallerPolicy(root), null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
