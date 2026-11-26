import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { appendDownload, assertDownloadContinuity, downloadFiles, LATEST_INSTALLER, validateDownloads } from './website-downloads.mjs'
import { verifyInstaller } from './prepare-pages.mjs'

const sameText = (left, right) => left.toString('utf8').replaceAll('\r\n', '\n') === right.replaceAll('\r\n', '\n')
const missing = error => {
  if (error.code !== 'ENOENT') throw error
  return null
}

async function regularFile(file) {
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1) throw new Error(`Local downloads refuses linked or non-regular files: ${file}`)
  return info
}

export async function captureLocalDownloads(root) {
  for (const relative of ['docs', path.join('docs', 'downloads')]) {
    const info = await lstat(path.join(root, relative))
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Local downloads directory must not be a link')
  }
  const registry = path.join(root, 'docs', 'downloads', 'releases.json')
  await regularFile(registry)
  const catalog = validateDownloads(JSON.parse(await readFile(registry, 'utf8')))
  const files = {}
  for (const [relative, expected] of Object.entries(downloadFiles(catalog))) {
    const file = path.join(root, ...relative.split('/'))
    await regularFile(file)
    const bytes = await readFile(file)
    if (!sameText(bytes, expected)) throw new Error(`Local downloads metadata has user changes; refusing to overwrite ${relative}`)
    files[relative] = bytes
  }
  return { catalog, files }
}

export function assertAcceptedDownload(approved, catalog) {
  validateDownloads(catalog)
  const latest = catalog.releases.at(-1)
  if (approved.provenance?.verdict !== 'APPROVE' || approved.provenance.publishable !== true
    || catalog.latest !== approved.version || latest.size !== approved.artifacts.exe.bytes
    || latest.sha256 !== approved.artifacts.exe.sha256) {
    throw new Error('Local downloads must match the independently accepted release version, size and SHA256')
  }
  return latest
}

export async function syncAcceptedLocalDownloads(root, approved, published, snapshot, dependencies = {}) {
  const latest = assertAcceptedDownload(approved, published.catalog)
  if (published.version !== latest.version || published.bytes !== latest.size || published.sha256 !== latest.sha256) {
    throw new Error('Published website result differs from the accepted local installer')
  }
  assertDownloadContinuity(snapshot.catalog, published.catalog)
  const files = downloadFiles(published.catalog)
  const alias = path.join(root, 'docs', 'downloads', LATEST_INSTALLER)
  const previous = await regularFile(alias).catch(missing)
  let installerCurrent = false
  if (previous) {
    try {
      await verifyInstaller(alias, latest)
      installerCurrent = true
    } catch {
      await verifyInstaller(alias, snapshot.catalog.releases.at(-1))
    }
  }
  const changes = Object.entries(files).filter(([relative, content]) => !sameText(snapshot.files[relative], content))
  const assertUnchanged = async () => {
    for (const [relative, before] of Object.entries(snapshot.files)) {
      const file = path.join(root, ...relative.split('/'))
      await regularFile(file)
      if (!(await readFile(file)).equals(before)) throw new Error(`Local downloads changed during publication; preserved ${relative}`)
    }
    const current = await regularFile(alias).catch(missing)
    if (Boolean(previous) !== Boolean(current) || (current && (
      current.ino !== previous.ino || current.size !== previous.size || current.mtimeMs !== previous.mtimeMs
    ))) throw new Error('Local installer changed during synchronization; no overwrite attempted')
  }
  await assertUnchanged()
  if (installerCurrent && !changes.length) return { changed: false, path: alias }

  const stage = path.join(root, 'docs', 'downloads', `.local-sync-${(dependencies.randomBytes ?? randomBytes)(12).toString('hex')}.tmp`)
  await mkdir(stage)
  const replacements = []
  let preserveBackup = false
  const move = dependencies.rename ?? rename
  try {
    if (!installerCurrent) {
      const staged = path.join(stage, LATEST_INSTALLER)
      await regularFile(approved.artifacts.exe.path)
      await (dependencies.copyFile ?? copyFile)(approved.artifacts.exe.path, staged, constants.COPYFILE_EXCL)
      await verifyInstaller(staged, latest)
      replacements.push({ file: alias, staged, existed: Boolean(previous) })
    }
    // Install the verified EXE first, then metadata; the registry is the final commit marker.
    for (const [relative, content] of changes.sort(([a], [b]) =>
      Number(a.endsWith('releases.json')) - Number(b.endsWith('releases.json')))) {
      const staged = path.join(stage, path.basename(relative))
      await writeFile(staged, content, { flag: 'wx' })
      replacements.push({ file: path.join(root, ...relative.split('/')), staged, existed: true })
    }
    await assertUnchanged()
    try {
      for (const [index, item] of replacements.entries()) {
        item.backup = path.join(stage, `previous-${index}`)
        if (item.existed) {
          await copyFile(item.file, item.backup, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        }
      }
      await assertUnchanged()
      for (const item of replacements) {
        await move(item.staged, item.file)
        item.installed = true
      }
      await verifyInstaller(alias, latest)
      for (const [relative, content] of Object.entries(files)) {
        if (!sameText(await readFile(path.join(root, ...relative.split('/'))), content)) {
          throw new Error(`Local downloads verification failed: ${relative}`)
        }
      }
    } catch (error) {
      const failures = []
      for (const item of [...replacements].reverse()) {
        try {
          if (item.installed) {
            if (item.existed) await rename(item.backup, item.file)
            else await rm(item.file)
          }
        } catch (rollback) { failures.push(rollback.message) }
      }
      if (failures.length) {
        preserveBackup = true
        throw new Error(`${error.message}. Local rollback incomplete; preserve and inspect backups at ${stage}: ${failures.join('; ')}`)
      }
      throw error
    }
    return { changed: true, path: alias }
  } finally {
    if (!preserveBackup) await rm(stage, { recursive: true, force: true })
  }
}

export async function assertGeneratedDownloadRetry(root, status, git, verify) {
  const allowed = /^ M docs\/downloads\/(?:index\.html|latest\.json|releases\.json)$/
  if (!status || status.split(/\r?\n/).some(line => !allowed.test(line))) {
    throw new Error('Only exact unstaged generated downloads metadata may be retried; preserve other work and restore a clean checkout')
  }
  if (await git(root, ['diff', '--cached', '--name-only'])) throw new Error('Release retry refuses staged changes')
  const local = await captureLocalDownloads(root)
  const original = validateDownloads(JSON.parse(await git(root, ['show', 'HEAD:docs/downloads/releases.json'])))
  assertDownloadContinuity(original, local.catalog)
  const approved = await verify({ root })
  const latest = assertAcceptedDownload(approved, local.catalog)
  const expected = appendDownload(original, latest)
  if (!sameText(local.files['docs/downloads/releases.json'], downloadFiles(expected)['docs/downloads/releases.json'])) {
    throw new Error('Release retry refuses catalog edits beyond the one accepted generated release')
  }
  await verifyInstaller(path.join(root, 'docs', 'downloads', LATEST_INSTALLER), latest)
}
