import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { acceptanceProfile } from './release-target-policy.mjs'
import { siteSize } from './prepare-pages.mjs'
import { appendDownload, assertDownloadContinuity, downloadFiles, LATEST_INSTALLER, pagesBudget, publicInstallerPath, readDeployedDownloads, REGISTRY_PATH, validateDownloads } from './website-downloads.mjs'

function gitCommand(root, args, input) {
  const result = spawnSync('git', args, {
    cwd: root, input, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' },
  })
  if (result.status !== 0) throw new Error('Git repository/credential operation failed; no credentials were logged.')
  return result.stdout.trim()
}

function credential(root) {
  const fromEnvironment = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (fromEnvironment) return fromEnvironment
  const response = gitCommand(root, ['-c', 'credential.interactive=never', 'credential', 'fill'],
    'protocol=https\nhost=github.com\n\n')
  const token = response.split(/\r?\n/).find(line => line.startsWith('password='))?.slice(9)
  if (!token) throw new Error('GitHub publication requires GH_TOKEN, GITHUB_TOKEN, or an existing Git credential.')
  return token
}

export async function verifyHostedInstaller(url, expected, fetcher = fetch, options = {}) {
  const redirect = options.redirect === 'follow'
    && ['https://github.com', 'https://api.github.com'].includes(new URL(url).origin) ? 'follow' : 'error'
  const response = await fetcher(url, { ...options, redirect, signal: AbortSignal.timeout(10 * 60_000) })
  if (response.status !== 200 || !response.body || (redirect === 'error' && response.redirected)) {
    throw new Error(`Installer verification failed: HTTP ${response.status} or redirected response.`)
  }
  const hash = createHash('sha256')
  let size = 0
  let header = Buffer.alloc(0)
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk)
    if (header.length < 2) header = Buffer.concat([header, bytes]).subarray(0, 2)
    size += bytes.length
    if (size > expected.size) throw new Error('Hosted installer exceeds pinned size.')
    hash.update(bytes)
  }
  if (size !== expected.size || hash.digest('hex') !== expected.sha256 || header.toString('ascii') !== 'MZ') {
    throw new Error('Hosted installer size, executable header or SHA256 differs.')
  }
}

export async function publishAcceptedWebsite(root, dependencies = {}) {
  const verify = dependencies.verifyApprovedRelease
    ?? (await import('./release-artifact-verification.mjs')).verifyApprovedRelease
  const approved = await verify({ root })
  if (approved.provenance?.verdict !== 'APPROVE' || approved.provenance.publishable !== true) {
    throw new Error('Candidate publication is forbidden; independent installed acceptance is required.')
  }
  const git = dependencies.git ?? (args => gitCommand(root, args))
  const fetcher = dependencies.fetch ?? fetch
  const token = dependencies.token ?? credential(root)
  const remote = await git(['config', '--get', 'remote.origin.url'])
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(remote)
  if (!match) throw new Error('Publication requires a GitHub origin without URL credentials.')
  let repository = match[1]
  const api = async (route, { method = 'GET', body, contentLength, allow404 = false } = {}) => {
    const url = route.startsWith('https://uploads.github.com/')
      ? route : `https://api.github.com/repos/${repository}${route}`
    const stream = body && typeof body.pipe === 'function'
    if (stream && (!Number.isSafeInteger(contentLength) || contentLength <= 0)) {
      body.destroy()
      throw new Error('Installer upload requires an exact positive Content-Length.')
    }
    const response = await fetcher(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': stream ? 'application/octet-stream' : 'application/json' } : {}),
        ...(stream ? { 'Content-Length': String(contentLength) } : {}),
      },
      ...(body ? { body: stream ? body : JSON.stringify(body) } : {}),
      ...(stream ? { duplex: 'half' } : {}),
      signal: AbortSignal.timeout(stream ? 15 * 60_000 : 60_000),
    })
    if (allow404 && response.status === 404) return null
    if (!response.ok) throw new Error(`GitHub publication failed: HTTP ${response.status} (${method} ${route.split('?')[0]}).`)
    return response.status === 204 ? null : response.json()
  }
  const metadata = await api('')
  if (metadata.private || metadata.default_branch !== 'main' || !/^[\w.-]+\/[\w.-]+$/.test(metadata.full_name)) {
    throw new Error('Website publication requires the public origin repository on main.')
  }
  repository = metadata.full_name
  const pages = await api('/pages')
  const site = new URL(pages.html_url)
  if (pages.build_type !== 'workflow' || site.protocol !== 'https:' || site.username || site.password) {
    throw new Error('Atomic website publication requires Settings → Pages → GitHub Actions. Legacy docs-only deployments can erase installers.')
  }
  if (!site.pathname.endsWith('/')) site.pathname += '/'
  const head = await git(['rev-parse', 'HEAD'])
  const remoteHead = (await api('/git/ref/heads/main')).object.sha
  const registryBlob = await api(`/contents/${REGISTRY_PATH}?ref=${remoteHead}`)
  const catalog = validateDownloads(JSON.parse(Buffer.from(registryBlob.content, 'base64').toString('utf8')))
  const artifact = approved.artifacts.exe
  const name = `Karaoke.Studio-Setup-${approved.version}.exe`
  const entry = {
    version: approved.version,
    url: `https://github.com/${repository}/releases/download/v${approved.version}/${name}`,
    size: artifact.bytes,
    sha256: artifact.sha256,
  }
  // Retry existing pins unchanged; the catalog determines immutable Pages delivery.
  const existing = catalog.releases.find(item => item.version === entry.version)
  if (existing?.destination) entry.destination = existing.destination
  const updated = appendDownload(catalog, entry)
  const docsDirectory = path.join(root, 'docs')
  const files = downloadFiles(updated)
  let staticBytes = await siteSize(docsDirectory, path.join(docsDirectory, 'downloads', LATEST_INSTALLER))
  for (const [file, content] of Object.entries(files)) {
    staticBytes += Buffer.byteLength(content) - (await readFile(path.join(root, ...file.split('/')))).length
  }
  pagesBudget(updated, staticBytes)
  const deployed = await readDeployedDownloads(site.href, fetcher)
  if (!deployed) throw new Error('Deploy the initial downloads registry with pages.yml before publishing a newer release.')
  assertDownloadContinuity(deployed, updated)
  if (remoteHead !== head) {
    const commit = await api(`/commits/${remoteHead}`)
    if (updated !== catalog || commit.parents?.length !== 1 || commit.parents[0].sha !== head
      || !commit.files?.length || commit.files.some(file => !Object.hasOwn(files, file.filename))) {
      throw new Error('Push the reviewed source, approval and installed-acceptance commits to main before publishing. Remote main changed; no overwrite attempted.')
    }
  }
  const info = await lstat(artifact.path)
  if (!info.isFile() || info.nlink !== 1 || info.size !== entry.size) throw new Error('Accepted installer type/link/size changed.')
  let release = await api(`/releases/tags/v${approved.version}`, { allow404: true })
  if (!release) {
    release = await api('/releases', {
      method: 'POST',
      body: { tag_name: `v${approved.version}`, target_commitish: head, name: `Karaoke Studio ${approved.version}`, draft: true, prerelease: false },
    })
  }
  if (release.prerelease) throw new Error('A prerelease cannot replace the stable website download.')
  let asset = release.assets.find(item => item.name === name)
  if (!asset) {
    if (!release.draft) throw new Error('Refusing to alter an existing published release with missing installer.')
    asset = await api(`https://uploads.github.com/repos/${repository}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`, {
      method: 'POST', body: createReadStream(artifact.path), contentLength: info.size,
    })
  }
  if (asset.size !== entry.size) throw new Error('Existing immutable release asset has a different size.')
  await verifyHostedInstaller(`https://api.github.com/repos/${repository}/releases/assets/${asset.id}`, entry, fetcher, {
    redirect: 'follow',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/octet-stream' },
  })
  if (release.draft) await api(`/releases/${release.id}`, { method: 'PATCH', body: { draft: false, make_latest: 'false' } })
  if (updated !== catalog) {
    const parent = await api(`/git/commits/${remoteHead}`)
    const tree = await api('/git/trees', {
      method: 'POST',
      body: { base_tree: parent.tree.sha, tree: Object.entries(files).map(([file, content]) => ({
        path: file, mode: '100644', type: 'blob', content,
      })) },
    })
    const commit = await api('/git/commits', {
      method: 'POST',
      body: {
        message: `release: publish website downloads ${approved.version}\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>\nCopilot-Session: ${process.env.COPILOT_SESSION_ID ?? 'website-release'}`,
        tree: tree.sha, parents: [remoteHead],
      },
    })
    await api('/git/refs/heads/main', { method: 'PATCH', body: { sha: commit.sha, force: false } })
  }
  // Dispatch explicitly: pushes authenticated with GITHUB_TOKEN do not trigger workflows.
  await api('/actions/workflows/pages.yml/dispatches', { method: 'POST', body: { ref: 'main' } })
  const wait = dependencies.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const deadline = Date.now() + 30 * 60_000
  let failure
  do {
    try {
      const latestResponse = await fetcher(new URL(`downloads/latest.json?verify=${Date.now()}`, site), { signal: AbortSignal.timeout(30_000), cache: 'no-store', redirect: 'error' })
      if (!latestResponse.ok) throw new Error(`Latest metadata HTTP ${latestResponse.status}.`)
      const latest = await latestResponse.json()
      if (latest.version !== entry.version || latest.sha256 !== entry.sha256 || latest.size !== entry.size
        || latest.url !== publicInstallerPath(updated).slice('downloads/'.length)) throw new Error('Deployed latest metadata is not the accepted release.')
      const pageResponse = await fetcher(new URL(`downloads/?verify=${Date.now()}`, site), { signal: AbortSignal.timeout(30_000), cache: 'no-store', redirect: 'error' })
      if (!pageResponse.ok || await pageResponse.text() !== files['docs/downloads/index.html']) {
        throw new Error('Deployed downloads page does not match the accepted release.')
      }
      const installerUrl = new URL(publicInstallerPath(updated), site)
      await verifyHostedInstaller(installerUrl, entry, fetcher)
      return { version: entry.version, url: installerUrl.href, sha256: entry.sha256, bytes: entry.size, catalog: updated,
        acceptanceProfile: acceptanceProfile(approved.provenance, 'provenance'),
        scope: 'accepted-exe-website-bytes-only; independent Mouse verification still required; not Store readiness or certification' }
    } catch (error) {
      failure = error
      if (dependencies.wait) break
      await wait(15_000)
    }
  } while (Date.now() < deadline)
  throw new Error(`Website release not verified; no release success claimed. ${failure?.message} Inspect pages.yml and retry npm run release; immutable assets were not overwritten.`)
}
