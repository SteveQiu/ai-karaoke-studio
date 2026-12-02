export const MAX_SITE_BYTES = 999_000_000
export const REGISTRY_PATH = 'docs/downloads/releases.json'
// Local plain EXE filename; only legacy catalogs also expose this alias publicly.
export const LATEST_INSTALLER = 'Karaoke.Studio-Setup.exe'

function versionParts(version) {
  if (typeof version !== 'string' || version.trim() !== version
    || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error('Download version must be MAJOR.MINOR.PATCH.')
  }
  return version.split('.').map(BigInt)
}

export function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1
  }
  return 0
}

function installerPath(catalog, entry) {
  return catalog.versionedFrom !== undefined
    && compareVersions(entry.version, catalog.versionedFrom) >= 0
    ? `downloads/v${entry.version}/Karaoke.Studio-Setup-${entry.version}.exe`
    : `downloads/${LATEST_INSTALLER}`
}

function materializedDownloads(catalog) {
  // Versioned delivery deduplicates explicit pins without adding a public latest alias.
  const files = new Map()
  for (const entry of catalog.releases) {
    if (entry.destination) files.set(entry.destination, entry)
    if (catalog.versionedFrom !== undefined
      && compareVersions(entry.version, catalog.versionedFrom) >= 0) {
      files.set(installerPath(catalog, entry), entry)
    }
  }
  const latest = catalog.releases.at(-1)
  files.set(installerPath(catalog, latest), latest)
  return [...files].map(([destination, entry]) => ({ destination, entry }))
}

export function publicInstallerPath(catalog) {
  validateDownloads(catalog)
  return installerPath(catalog, catalog.releases.at(-1))
}

export function pagesDownloads(catalog) {
  validateDownloads(catalog)
  return materializedDownloads(catalog)
}

export function validateDownloads(catalog) {
  if (catalog?.schemaVersion !== 1 || !Array.isArray(catalog.releases) || !catalog.releases.length) {
    throw new Error('Downloads registry is missing or invalid.')
  }
  const versions = new Set()
  if (catalog.versionedFrom !== undefined) versionParts(catalog.versionedFrom)
  let previous
  for (const entry of catalog.releases) {
    versionParts(entry.version)
    const name = `Karaoke.Studio-Setup-${entry.version}.exe`
    const url = new URL(entry.url)
    if (versions.has(entry.version) || (previous && compareVersions(entry.version, previous) <= 0)
      || (entry.destination !== undefined && entry.destination !== `downloads/v${entry.version}/${name}`)
      || url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password
      || !/^\/[^/]+\/[^/]+\/releases\/download\//.test(url.pathname)
      || !url.pathname.endsWith(`/releases/download/v${entry.version}/${name}`)
      || url.search || url.hash
      || !Number.isSafeInteger(entry.size) || entry.size <= 0
      || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw new Error('Download version, destination, URL, size or SHA256 is invalid.')
    }
    versions.add(entry.version)
    previous = entry.version
  }
  if (catalog.latest !== previous) throw new Error('Latest download must be the highest pinned version; downgrade refused.')
  if (catalog.versionedFrom !== undefined && !versions.has(catalog.versionedFrom)) {
    throw new Error('Versioned delivery cutoff must name a pinned release.')
  }
  const total = materializedDownloads(catalog).reduce((sum, file) => sum + file.entry.size, 0)
  if (!Number.isSafeInteger(total) || total > MAX_SITE_BYTES) {
    throw new Error('Retained Pages downloads plus latest exceed Pages capacity. Preserve deployed URLs; a smaller accepted installer or additional hosting support is required. Latest was not changed.')
  }
  return catalog
}

export function pagesBudget(catalog, staticBytes) {
  validateDownloads(catalog)
  const bytes = staticBytes + materializedDownloads(catalog).reduce((sum, file) => sum + file.entry.size, 0)
  if (!Number.isSafeInteger(staticBytes) || staticBytes < 0 || bytes > MAX_SITE_BYTES) {
    throw new Error(`Pages capacity exceeded: ${bytes} bytes including static assets; limit ${MAX_SITE_BYTES}. Preserve deployed URLs and use a smaller accepted installer or additional hosting support.`)
  }
  return bytes
}

export function appendDownload(catalog, entry) {
  validateDownloads(catalog)
  const existing = catalog.releases.find(item => item.version === entry.version)
  if (existing) {
    if (['destination', 'url', 'size', 'sha256'].some(key => existing[key] !== entry[key])) {
      throw new Error('An immutable version already exists with different bytes or location.')
    }
    if (catalog.latest !== entry.version) throw new Error('Refusing to downgrade latest to an older version.')
    return catalog
  }
  if (compareVersions(entry.version, catalog.latest) <= 0) throw new Error('Refusing to downgrade latest.')
  return validateDownloads({ ...catalog, latest: entry.version, releases: [...catalog.releases, entry] })
}

export function assertDownloadContinuity(previous, current) {
  validateDownloads(previous)
  validateDownloads(current)
  if (compareVersions(current.latest, previous.latest) < 0) throw new Error('Refusing to downgrade the deployed latest download.')
  if (previous.versionedFrom !== undefined && current.versionedFrom !== previous.versionedFrom) {
    throw new Error('The immutable versioned delivery cutoff cannot be removed or changed.')
  }
  for (const entry of previous.releases) {
    const retained = current.releases.find(item => item.version === entry.version)
    if (!retained || ['url', 'destination', 'size', 'sha256'].some(key => retained[key] !== entry[key])) {
      throw new Error(`Deployed immutable download ${entry.version} cannot be removed or replaced.`)
    }
  }
}

export async function readDeployedDownloads(baseUrl, fetcher = fetch) {
  const site = new URL(baseUrl)
  if (site.protocol !== 'https:' || site.username || site.password) throw new Error('Pages base URL must be credential-free HTTPS.')
  if (!site.pathname.endsWith('/')) site.pathname += '/'
  const response = await fetcher(new URL(`downloads/releases.json?verify=${Date.now()}`, site), {
    signal: AbortSignal.timeout(30_000), cache: 'no-store', redirect: 'error',
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Cannot verify deployed downloads registry: HTTP ${response.status}.`)
  return validateDownloads(await response.json())
}

export function downloadFiles(catalog) {
  validateDownloads(catalog)
  const latest = catalog.releases.at(-1)
  const href = publicInstallerPath(catalog).slice('downloads/'.length)
  return {
    [REGISTRY_PATH]: `${JSON.stringify(catalog, null, 2)}\n`,
    'docs/downloads/latest.json': `${JSON.stringify({
      version: latest.version, url: href, size: latest.size, sha256: latest.sha256,
    }, null, 2)}\n`,
    'docs/downloads/index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Download the latest Karaoke Studio Windows installer.">
  <title>Download Karaoke Studio ${latest.version}</title>
  <link rel="stylesheet" href="../styles.css">
  <link rel="icon" href="../assets/icon.svg" type="image/svg+xml">
</head>
<body>
  <main class="section" style="max-width:60rem;margin:auto;padding:4rem 1.5rem">
    <a class="text-link" href="../">← Karaoke Studio</a>
    <h1>Karaoke Studio ${latest.version}</h1>
    <p>Windows 10/11 · x64 · Desktop app, not a web player.</p>
    <p><a class="button button-primary" href="${href}" download="${LATEST_INSTALLER}">Download Windows installer</a></p>
    <p>Run the downloaded .exe and follow the setup instructions. Windows may show a security warning; only install software you trust.</p>
    <p>Installer size: ${latest.size.toLocaleString('en-US')} bytes</p>
    <p>SHA256: <code style="overflow-wrap:anywhere">${latest.sha256}</code></p>
    <p><a class="text-link" href="latest.json">Latest version metadata</a> · <a class="text-link" href="../privacy/">Privacy policy</a></p>
  </main>
</body>
</html>
`,
  }
}
