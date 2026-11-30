import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { releaseTarget } from './release-target-policy.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Bind the small reviewed scope-selection hook; edits require independent review.
const INSTALLER_INCLUDE_SHA256 = 'b08cbb364663dc75aacc64a4acd9de046a4034937cae013f037a1501f82f5def'
const NSIS_KEYS = new Set([
  'oneClick', 'perMachine', 'include', 'uninstallDisplayName',
  'deleteAppDataOnUninstall', 'allowToChangeInstallationDirectory',
  'createDesktopShortcut', 'createStartMenuShortcut',
  'useZip', 'differentialPackage',
])

export async function verifyWindowsInstallerPolicy(sourceRoot, metadata, { target = 'full' } = {}) {
  releaseTarget(target)
  const pkg = metadata ?? JSON.parse(await readFile(path.join(sourceRoot, 'package.json'), 'utf8'))
  const lock = JSON.parse(await readFile(path.join(sourceRoot, 'package-lock.json'), 'utf8'))
  const build = pkg.build ?? {}
  const nsis = build.nsis ?? {}
  const requirePolicy = (condition, message) => {
    if (!condition) throw new Error(`Windows installer policy: ${message}`)
  }
  requirePolicy(/^\d+\.\d+\.\d+$/.test(pkg.version)
    && lock.version === pkg.version && lock.packages?.['']?.version === pkg.version,
  'package and lockfile root versions must agree.')
  requirePolicy(pkg.author?.name === 'Karaoke Studio'
    && build.productName === 'Karaoke Studio'
    && nsis.uninstallDisplayName === build.productName
    && (target === 'exe' || build.appx?.publisherDisplayName === pkg.author.name),
  'explicit Publisher and DisplayName must consistently identify Karaoke Studio.')
  requirePolicy(build.appId === 'com.karaokestudio.desktop',
    'the existing appId must be preserved for upgrades and uninstall registration.')
  requirePolicy(JSON.stringify(build.win?.target) === '["nsis"]' && !build.nsisWeb,
    'use the standalone NSIS installer, not a downloader or additional installer target.')
  requirePolicy(nsis.oneClick === false && nsis.perMachine === false
    && nsis.deleteAppDataOnUninstall === false
    && nsis.include === 'build/installer.nsh',
  'retain the assisted installer, silent per-user hook, and default data preservation.')
  requirePolicy(Object.keys(nsis).every((key) => NSIS_KEYS.has(key)),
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
    console.log(JSON.stringify(await verifyWindowsInstallerPolicy(root), null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
