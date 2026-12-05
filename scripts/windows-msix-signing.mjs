import { spawn } from 'node:child_process'
import path from 'node:path'
import { mkdir } from 'node:fs/promises'
import { assertQaPath } from './release-target-policy.mjs'
import { MSIX_KITS_SHA256 } from './windows-store-package.mjs'

export const DEVELOPMENT_MSIX_SIGNING = 'disposable-development-self-signed'
export const MSIX_SIGNTOOL_PATH = /^electron-builder\/win-codesign@1\.1\.0\/windows-kits-bundle-10_0_26100_0-[a-z0-9]+\/x64\/signtool\.exe$/

export function developmentSigningProducer(snapshot) {
  const tools = snapshot.files.filter(file => MSIX_SIGNTOOL_PATH.test(file.path))
  if (tools.length !== 1) throw new Error('Development MSIX signing requires the isolated pinned x64 SDK SignTool.')
  return { ...tools[0], kitsArchiveSha256: MSIX_KITS_SHA256 }
}

export function assertDisposableSigningRunner(env = process.env) {
  if (process.platform !== 'win32' || env.GITHUB_ACTIONS !== 'true'
    || env.RUNNER_ENVIRONMENT !== 'github-hosted' || env.RUNNER_OS !== 'Windows'
    || env.ImageOS !== 'win22' || !env.ImageVersion
    || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? '')
    || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ATTEMPT ?? '')) {
    throw new Error('Development MSIX signing is allowed only on the authorized disposable GitHub-hosted Windows runner.')
  }
}

export async function signDevelopmentMsix({ root, sourceDir, file, publisher, producer, env }) {
  assertDisposableSigningRunner()
  const receipt = path.join(root, 'qa', 'msix-development-certificate.json')
  await assertQaPath(root, receipt)
  const home = path.join(sourceDir, '.release-runtime', 'msix-signing-home')
  const roaming = path.join(home, 'AppData', 'Roaming')
  const local = path.join(home, 'AppData', 'Local')
  for (const directory of [home, path.join(home, 'AppData'), roaming, local]) {
    await assertQaPath(root, directory)
    await mkdir(directory, { recursive: true })
  }
  const literal = value => value.replaceAll("'", "''")
  const script = `
$ErrorActionPreference='Stop'
$receipt='${literal(receipt)}';$file='${literal(file)}';$signer='${literal(path.join(sourceDir, '.release-dependency-cache', producer.path))}'
if(Test-Path -LiteralPath $receipt){throw 'Development signing ownership receipt already exists'}
$certificate=$null;$trusted=$null
try {
  $unsignedHash=(Get-FileHash $file).Hash.ToLowerInvariant();$unsignedBytes=(Get-Item $file).Length
  $certificate=New-SelfSignedCertificate -Type Custom -KeyUsage DigitalSignature -KeyExportPolicy NonExportable -CertStoreLocation 'Cert:\\CurrentUser\\My' -Subject '${literal(publisher)}' -FriendlyName 'Karaoke disposable development MSIX' -NotAfter ([DateTime]::UtcNow.AddDays(2)) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={text}')
  if($certificate.Subject -cne '${literal(publisher)}'){throw 'Generated certificate subject differs from reserved publisher'}
  $trusted=[Security.Cryptography.X509Certificates.X509Store]::new('TrustedPeople','LocalMachine')
  $trusted.Open('ReadWrite');$trusted.Add([Security.Cryptography.X509Certificates.X509Certificate2]::new($certificate.RawData))
  @{kind='karaoke-disposable-msix-certificate';thumbprint=$certificate.Thumbprint;subject=$certificate.Subject;runId='${literal(process.env.GITHUB_RUN_ID ?? '')}';runAttempt='${literal(process.env.GITHUB_RUN_ATTEMPT ?? '')}'} | ConvertTo-Json | Set-Content -LiteralPath $receipt
  & $signer sign /fd SHA256 /sha1 $certificate.Thumbprint /s My $file | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Development MSIX signing failed'}
  & $signer verify /pa $file | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Development MSIX signature verification failed'}
  $sha=[Security.Cryptography.SHA256]::Create()
  try {$publicHash=([BitConverter]::ToString($sha.ComputeHash($certificate.RawData))).Replace('-','').ToLowerInvariant()} finally {$sha.Dispose()}
  @{
    mode='${DEVELOPMENT_MSIX_SIGNING}';certificateSubject=$certificate.Subject
    certificateThumbprint=$certificate.Thumbprint.ToLowerInvariant();certificateSha256=$publicHash
    privateKeyExported=$false;signatureVerified=$true;trustedForDisposableRunnerOnly=$true
    unsignedSha256=$unsignedHash;unsignedBytes=$unsignedBytes
    signedSha256=(Get-FileHash $file).Hash.ToLowerInvariant();signedBytes=(Get-Item $file).Length
  } | ConvertTo-Json -Compress
} catch {
  if($certificate) {
    if($trusted){$trusted.Remove($certificate)}
    Remove-Item -LiteralPath "Cert:\\CurrentUser\\My\\$($certificate.Thumbprint)" -DeleteKey -ErrorAction SilentlyContinue
  }
  if(Test-Path -LiteralPath $receipt){Remove-Item -LiteralPath $receipt}
  throw
} finally {if($trusted){$trusted.Dispose()}}
`
  const output = await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      cwd: sourceDir, env: { ...env, HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''; let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(`Development MSIX signing failed: ${stderr.trim()}`)))
  })
  return {
    ...JSON.parse(output.trim()), producer,
    command: 'signtool sign /fd SHA256 /sha1 <ephemeral-certificate-thumbprint> /s My <candidate.msix>',
  }
}

export function assertDevelopmentMsixSigning(record, pkg, artifact) {
  if (pkg.karaokeRelease?.msixSigning !== DEVELOPMENT_MSIX_SIGNING) {
    if (record !== undefined) throw new Error('Unexpected MSIX signing evidence.')
    return
  }
  if (record?.mode !== DEVELOPMENT_MSIX_SIGNING
    || record.certificateSubject !== pkg.build.appx.publisher
    || !/^[0-9a-f]{40}$/.test(record.certificateThumbprint ?? '')
    || !/^[0-9a-f]{64}$/.test(record.certificateSha256 ?? '')
    || record.privateKeyExported !== false || record.signatureVerified !== true
    || record.trustedForDisposableRunnerOnly !== true
    || record.signedSha256 !== artifact.sha256 || record.signedBytes !== artifact.bytes
    || !/^[0-9a-f]{64}$/.test(record.unsignedSha256 ?? '')
    || record.unsignedSha256 === record.signedSha256
    || !Number.isSafeInteger(record.unsignedBytes) || record.unsignedBytes <= 0
    || !MSIX_SIGNTOOL_PATH.test(record.producer?.path ?? '')
    || record.producer.kitsArchiveSha256 !== MSIX_KITS_SHA256
    || !/^[0-9a-f]{64}$/.test(record.producer.sha256 ?? '')
    || !Number.isSafeInteger(record.producer.bytes) || record.producer.bytes <= 0) {
    throw new Error('MSIX development signing evidence must bind the final exact candidate, approved publisher and pinned isolated SDK signer.')
  }
}
