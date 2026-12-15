import { createHash, verify, X509Certificate } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assertQaPath, STORE_ACCEPTANCE_PROFILE } from './release-target-policy.mjs'

export const FUNCTIONAL_CHECK_CASES = Object.freeze({
  exeOffline: ['silentOfflineInstall', 'offlinePlayback', 'offlineFailureRecovery'],
  exeRestartPersistence: ['restartPersistence'],
  exeProductFunctional: ['renderedImport', 'playback', 'export', 'separation', 'transcription', 'timedLyrics', 'failureRecovery', 'cancellation'],
  msixProductFunctional: ['renderedImport', 'playback', 'export', 'separation', 'transcription', 'timedLyrics', 'restartPersistence', 'failureRecovery', 'cancellation'],
  exeMicrophoneMonitor: ['microphoneMonitor', 'microphoneRecovery'],
  msixMicrophoneMonitor: ['microphoneMonitor', 'microphoneRecovery'],
})

const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const positive = value => Number.isSafeInteger(value) && value > 0
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const insist = (condition, reason) => { if (!condition) throw new Error(`Functional evidence: ${reason}`) }
const exact = (object, keys) => object && typeof object === 'object' && !Array.isArray(object)
  && Object.keys(object).sort().join(',') === [...keys].sort().join(',')

export function assertFunctionalEvidenceReferences(report) {
  insist(exact(report.checkEvidence, Object.keys(FUNCTIONAL_CHECK_CASES)), 'required package-specific checkEvidence set missing or ambiguous')
  insist(['runId', 'runAttempt'].every(key => typeof report[key] === 'string' && /^[1-9][0-9]*$/.test(report[key])), 'run identity missing')
  for (const check of Object.keys(FUNCTIONAL_CHECK_CASES)) {
    insist(report.checks?.[check] === 'passed', `required installed check unexecuted/failed: ${check}`)
    assertReference(report.checkEvidence[check])
  }
}

function assertReference(ref) {
  insist(exact(ref, ['path', 'bytes', 'sha256']) && typeof ref.path === 'string'
    && /^qa\/[A-Za-z0-9._/-]+$/.test(ref.path) && !ref.path.split('/').some(part => !part || part === '.' || part === '..')
    && positive(ref.bytes) && hash(ref.sha256), 'unsafe or incomplete raw evidence reference')
}

async function boundRead(ref, readEvidence) {
  assertReference(ref)
  const raw = await readEvidence(ref.path)
  insist(raw.bytes === ref.bytes && raw.sha256 === ref.sha256 && raw.content.length === ref.bytes
    && createHash('sha256').update(raw.content).digest('hex') === ref.sha256, 'complete raw bytes/hash differ')
  return raw.content
}

function assertBinding(value, report, provenance, artifact, check) {
  insist(value?.acceptanceProfile === STORE_ACCEPTANCE_PROFILE && value.check === check
    && value.execution === 'installed-real-package'
    && value.package === (check.startsWith('exe') ? 'exe' : 'msix') && value.target === 'full'
    && value.packageVersion === provenance.packageVersion && value.sourceCommit === provenance.source.head
    && value.sourceApprovalCommit === provenance.source.approvalCommit
    && value.sourceApprovalSha256 === provenance.approval.sha256
    && value.runId === report.runId && value.runAttempt === report.runAttempt
    && exact(value.artifact, ['name', 'bytes', 'sha256'])
    && ['name', 'bytes', 'sha256'].every(key => value.artifact[key] === artifact[key])
    && value.environment?.kind === 'disposable-windows' && value.environment.isolatedFromLiveAccount === true,
  'case package/source/run/environment identity differs')
}

function assertInterval(value, provenance, report) {
  insist(time(value.startedAt) && time(value.completedAt) && Date.parse(value.startedAt) >= Date.parse(provenance.completedAt)
    && Date.parse(value.completedAt) >= Date.parse(value.startedAt)
    && Date.parse(value.completedAt) <= Date.parse(report.createdAt), 'case interval differs')
}

export function assertInstalledImageContext(runtime, provenance, format) {
  const expected = provenance.verification?.installedImages?.[format]
  const installed = runtime?.observations?.installedImage
  insist(exact(expected, ['relativePath', 'bytes', 'sha256']) && expected.relativePath === 'Karaoke Studio.exe'
    && positive(expected.bytes) && hash(expected.sha256), 'independent packaged image identity missing')
  insist(installed && typeof installed.installRoot === 'string' && path.win32.isAbsolute(installed.installRoot)
    && installed.program === path.win32.join(installed.installRoot, expected.relativePath)
    && installed.bytes === expected.bytes && installed.programSha256 === expected.sha256
    && time(installed.verifiedAt) && time(runtime.createdAt) && time(runtime.completedAt)
    && Date.parse(installed.verifiedAt) >= Date.parse(runtime.createdAt)
    && Date.parse(installed.verifiedAt) <= Date.parse(runtime.completedAt) && Array.isArray(runtime.observations.payload)
    && runtime.observations.payload.filter(file => file.path === expected.relativePath
      && file.bytes === expected.bytes && file.sha256 === expected.sha256).length === 1,
  'native installed image/payload differs from independent package image')
  return { installed, lifetimes: runtime.observations.processLifetimes,
    startedAt: runtime.createdAt, completedAt: runtime.completedAt }
}

const sameLifetime = (left, right) => positive(left?.pid) && left.pid === right?.pid
  && typeof left.startTicks === 'string' && /^[1-9][0-9]{17}$/.test(left.startTicks) && left.startTicks === right?.startTicks
const processStartedMs = process => Number((BigInt(process.startTicks) - 621355968000000000n) / 10000n)

const microphoneCases = ['microphoneMonitor', 'microphoneRecovery']
const text = value => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const dword = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff
const filetimeEpoch = 116444736000000000n
const ticksAt = value => filetimeEpoch + BigInt(Date.parse(value)) * 10000n
function filetime(value) {
  insist(exact(value, ['lowDateTime', 'highDateTime']) && dword(value.lowDateTime) && dword(value.highDateTime),
    'driver policy FILETIME is missing or ill-typed')
  return (BigInt(value.highDateTime) << 32n) | BigInt(value.lowDateTime)
}
const duringTrust = (ticks, trust) => ticks >= ticksAt(trust.startedAt) && ticks <= ticksAt(trust.completedAt)

// Parse only definite-length DER needed to bind native provider selections to raw CMS bytes.
function der(bytes, offset = 0, limit = bytes.length) {
  const start = offset, tag = bytes[offset++], first = bytes[offset++]
  insist(offset <= limit && (tag & 31) !== 31 && first !== undefined, 'driver signature DER header differs')
  let length = first
  if (first & 128) {
    const count = first & 127
    insist(count > 0 && count <= 4 && offset + count <= limit && bytes[offset] !== 0,
      'driver signature DER length differs')
    length = 0
    for (let i = 0; i < count; i++) length = length * 256 + bytes[offset++]
    insist(length >= 128, 'driver signature DER length is noncanonical')
  }
  insist(offset + length <= limit, 'driver signature DER is truncated')
  return { tag, bytes, start, body: offset, end: offset + length }
}
const encoded = node => node.bytes.subarray(node.start, node.end)
const content = node => node.bytes.subarray(node.body, node.end)
function children(node, tag) {
  insist(tag === undefined || node.tag === tag, 'driver signature DER type differs')
  const result = []
  for (let offset = node.body; offset < node.end;) {
    const child = der(node.bytes, offset, node.end)
    result.push(child); offset = child.end
  }
  return result
}
const oidIs = (node, hex) => node?.tag === 6 && content(node).toString('hex') === hex
function attribute(signer, tag, oid) {
  const sets = children(signer, 48).filter(node => node.tag === tag)
  insist(sets.length === 1, 'driver signature authenticated/unauthenticated attributes missing or ambiguous')
  const matches = children(sets[0]).map(node => children(node, 48)).filter(parts => oidIs(parts[0], oid))
  insist(matches.length === 1 && matches[0].length === 2, 'driver signature attribute missing or ambiguous')
  return children(matches[0][1], 49)
}
function signedData(node) {
  const outer = children(node, 48)
  insist(outer.length === 2 && oidIs(outer[0], '2a864886f70d010702'), 'driver signature is not CMS SignedData')
  const wrapped = children(outer[1], 160)
  insist(wrapped.length === 1, 'driver SignedData wrapper differs')
  const fields = children(wrapped[0], 48)
  insist(fields.length >= 4 && fields[0].tag === 2 && fields[1].tag === 49, 'driver SignedData fields differ')
  return { signers: children(fields.at(-1), 49), encapsulated: fields[2] }
}
function signerParts(node) {
  const fields = children(node, 48), hasAttributes = fields[3]?.tag === 160
  const signature = fields[hasAttributes ? 5 : 4]
  insist(fields[0]?.tag === 2 && fields[1]?.tag === 48 && fields[2]?.tag === 48
    && signature?.tag === 4 && content(signature).length > 0, 'driver SignerInfo fields differ')
  return { fields, signature, attributes: hasAttributes ? fields[3] : null,
    algorithm: fields[hasAttributes ? 4 : 3] }
}
function certificateSigner(node, certificate) {
  const sid = children(signerParts(node).fields[1], 48)
  const cert = children(der(certificate.raw), 48), tbs = children(cert[0], 48)
  const version = tbs[0].tag === 160 ? 1 : 0
  insist(sid.length === 2 && encoded(sid[0]).equals(encoded(tbs[version + 2]))
    && encoded(sid[1]).equals(encoded(tbs[version])), 'driver CMS signer certificate identity differs')
}
const digestNames = new Map([
  ['2b0e03021a', 'sha1'], ['608648016503040201', 'sha256'],
  ['608648016503040202', 'sha384'], ['608648016503040203', 'sha512'],
])
function digestAlgorithm(node) {
  const fields = children(node, 48)
  const name = fields[0]?.tag === 6 && digestNames.get(content(fields[0]).toString('hex'))
  insist(name, 'driver timestamp digest algorithm unsupported')
  return name
}
function authenticatedTimestampSigner(signer, certificate, message) {
  certificateSigner(signer, certificate)
  const parts = signerParts(signer), digest = digestAlgorithm(parts.fields[2])
  const messageDigests = attribute(signer, 160, '2a864886f70d010904')
  insist(messageDigests.length === 1 && messageDigests[0].tag === 4
    && content(messageDigests[0]).equals(createHash(digest).update(message).digest()),
  'driver timestamp authenticated digest differs from selected signature/content')
  const algorithms = children(parts.algorithm, 48)
  const algorithm = algorithms[0]?.tag === 6 && content(algorithms[0]).toString('hex')
  const expectedDigest = new Map([
    ['2a864886f70d010105', 'sha1'], ['2a864886f70d01010b', 'sha256'],
    ['2a864886f70d01010c', 'sha384'], ['2a864886f70d01010d', 'sha512'],
    ['2a8648ce3d040302', 'sha256'], ['2a8648ce3d040303', 'sha384'], ['2a8648ce3d040304', 'sha512'],
  ])
  insist(algorithm === '2a864886f70d010101' || expectedDigest.get(algorithm) === digest,
    'driver timestamp signature algorithm differs or is unsupported')
  insist(certificate.publicKey.asymmetricKeyType === (algorithm.startsWith('2a8648ce') ? 'ec' : 'rsa'),
    'driver timestamp signature key algorithm differs')
  const signedAttributes = Buffer.from(encoded(parts.attributes))
  signedAttributes[0] = 49
  insist(verify(digest, signedAttributes, certificate.publicKey, content(parts.signature)),
    'driver timestamp authenticated signature failed')
  return sha256(content(parts.signature))
}
function timestampTicks(node) {
  insist(node.tag === 23 || node.tag === 24, 'driver authenticated timestamp time type differs')
  const value = content(node).toString('ascii')
  const match = (node.tag === 23 ? /^(\d{2})(\d{10})Z$/ : /^(\d{4})(\d{10})(?:\.(\d{1,7}))?Z$/).exec(value)
  insist(match, 'driver authenticated timestamp time malformed')
  const year = node.tag === 23 ? `${Number(match[1]) >= 50 ? '19' : '20'}${match[1]}` : match[1]
  const digits = year + match[2], iso = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}T${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)}.000Z`
  insist(time(iso) && new Date(iso).toISOString() === iso, 'driver authenticated timestamp calendar time malformed')
  return ticksAt(iso) + BigInt((match[3] ?? '').padEnd(7, '0'))
}
function assertDriverChain(chain, payload, trust, usageOid, effectiveTime) {
  insist(chain?.api === 'CertGetCertificateChain+CertVerifyCertificateChainPolicy'
    && chain.policy === (usageOid.endsWith('.8') ? 'CERT_CHAIN_POLICY_AUTHENTICODE_TS' : 'CERT_CHAIN_POLICY_AUTHENTICODE')
    && chain.errorStatus === 0 && chain.policyError === 0
    && chain.usageOid === usageOid && chain.revocationError === 0 && chain.revocation === 'checked'
    && dword(chain.dwFlags) && [0x20000000, 0x40000000].includes(chain.dwFlags & 0x70000000)
    && !(chain.dwFlags & 0x400) && filetime(chain.pTime) === effectiveTime
    && duringTrust(filetime(chain.currentTime), trust)
    && duringTrust(filetime(chain.revocationCheckedAt), trust) && duringTrust(filetime(chain.trustStoreCheckedAt), trust)
    && Array.isArray(chain.certificateRoles) && chain.certificateRoles.length > 0 && chain.certificateRoles.length <= 8
    && new Set(chain.certificateRoles).size === chain.certificateRoles.length, 'driver chain effective time/current trust or revocation differs')
  const certificates = chain.certificateRoles.map((role, index) => {
    const { ref, bytes } = payload(role), certificate = new X509Certificate(bytes)
    const at = index > 0 && (chain.dwFlags & 0x200) ? filetime(chain.currentTime) : effectiveTime
    insist(certificate.raw.equals(bytes) && ticksAt(certificate.validFrom) <= at && ticksAt(certificate.validTo) >= at,
      'virtual driver certificate validity differs at native effective verification time')
    return { ref, certificate }
  })
  for (let index = 0; index < certificates.length; index++) {
    const current = certificates[index].certificate, issuer = certificates[Math.min(index + 1, certificates.length - 1)].certificate
    insist(current.checkIssued(issuer) && current.verify(issuer.publicKey), 'virtual driver certificate chain signatures differ')
  }
  insist(isDeepStrictEqual(chain.trustedRoot, { location: 'LocalMachine', store: 'Root',
    certificateSha256: certificates.at(-1).ref.sha256 }), 'virtual driver trusted-root identity differs')
  return certificates[0]
}
function assertDriverSignaturePolicy(trust, binary, catalog, payload) {
  const policy = trust.policy, provider = trust.provider, selected = provider?.selectedSignature
  insist(policy?.returnType === 'LONG' && dword(policy.dwProvFlags)
    && !(policy.dwProvFlags & (0x1 | 0x2 | 0x4 | 0x10 | 0x20 | 0x200))
    && [0x40, 0x80].includes(policy.dwProvFlags & 0xf0)
    && policy.fdwRevocationChecks === 1 && policy.dwStateAction === 1
    && policy.dwUnionChoice === (catalog ? 2 : 1)
    && policy.signatureSettingsFlags === 1
    && dword(policy.dwVerifiedSigIndex) && policy.dwVerifiedSigIndex === policy.dwIndex
    && provider?.api === 'WTHelperProvDataFromStateData+WTHelperGetProvSignerFromChain'
    && provider.dwError === 0 && provider.signerIndex === 0 && provider.fCounterSigner === false
    && provider.signatureIndex === policy.dwVerifiedSigIndex
    && isDeepStrictEqual(provider.subject, { bytes: (catalog ?? binary).ref.bytes, sha256: (catalog ?? binary).ref.sha256 })
    && selected?.api === 'CryptMsgGetParam(CMSG_ENCODED_SIGNER)' && dword(selected.signerInfoIndex)
    && Array.isArray(selected.nestedSignaturePath) && selected.nestedSignaturePath.length <= 8
    && selected.nestedSignaturePath.every(dword), 'driver native provider flags/selected signature are missing or unsafe')
  let cms
  if (catalog) {
    insist(selected.certificateTableIndex === null, 'catalog signature cannot select an embedded certificate')
    cms = der(catalog.bytes)
    insist(cms.end === catalog.bytes.length, 'catalog signed bytes have trailing data')
  } else {
    const bytes = binary.bytes, pe = bytes.readUInt32LE(60), optional = pe + 24
    insist(optional + 2 <= bytes.length && dword(selected.certificateTableIndex), 'embedded signature selection differs')
    const magic = bytes.readUInt16LE(optional), directory = optional + (magic === 0x10b ? 96 : 112)
    insist((magic === 0x10b || magic === 0x20b) && directory + 40 <= bytes.length
      && bytes.readUInt16LE(pe + 20) >= directory + 40 - optional && bytes.readUInt32LE(directory - 4) >= 5,
    'driver PE security directory is missing')
    const start = bytes.readUInt32LE(directory + 32), size = bytes.readUInt32LE(directory + 36)
    insist(start > 0 && start % 8 === 0 && size >= 8 && start + size <= bytes.length, 'driver PE certificate table differs')
    let offset = start, index = 0
    while (offset < start + size) {
      insist(offset + 8 <= start + size, 'driver WIN_CERTIFICATE header differs')
      const length = bytes.readUInt32LE(offset)
      insist(length >= 8 && offset + length <= start + size, 'driver WIN_CERTIFICATE length differs')
      if (index++ === selected.certificateTableIndex) {
        insist(bytes.readUInt16LE(offset + 4) === 0x200 && bytes.readUInt16LE(offset + 6) === 2,
          'driver WIN_CERTIFICATE is not PKCS signed data')
        cms = der(bytes, offset + 8, offset + length)
        const padding = bytes.subarray(cms.end, offset + length)
        insist(padding.length <= 7 && padding.every(byte => byte === 0)
          && (padding.length === 0 || length % 8 === 0), 'driver embedded CMS has nonalignment trailing data')
      }
      offset += Math.ceil(length / 8) * 8
    }
    insist(cms && offset === start + size, 'selected embedded signature absent')
  }
  for (const index of selected.nestedSignaturePath) {
    const signers = signedData(cms).signers
    insist(signers.length === 1, 'nested signature parent signer ambiguous')
    const nested = attribute(signers[0], 161, '2b060104018237020401')
    insist(index < nested.length, 'selected nested signature absent')
    cms = nested[index]
  }
  const signers = signedData(cms).signers
  insist(selected.signerInfoIndex < signers.length, 'selected CMS signer absent')
  const signer = signers[selected.signerInfoIndex], parts = signerParts(signer)
  insist(selected.contentInfoSha256 === sha256(encoded(cms)) && selected.signerInfoSha256 === sha256(encoded(signer))
    && selected.signatureSha256 === sha256(content(parts.signature))
    && provider.signatureSha256 === selected.signatureSha256
    && provider.signerCertificateSha256 === selected.signerCertificateSha256
    && selected.signerCertificateSha256 === trust.signerCertificateSha256, 'native selected CMS/signature byte identity differs')
  const effective = filetime(provider.sftVerifyAsOf)
  const leaf = assertDriverChain(trust.chain, payload, trust, '1.3.6.1.5.5.7.3.3', effective)
  insist(trust.signerCertificateSha256 === leaf.ref.sha256, 'virtual driver signer certificate differs')
  certificateSigner(signer, leaf.certificate)
  if (trust.timestamp === null) {
    insist(duringTrust(effective, trust), 'historical driver verification time requires an authenticated timestamp')
  } else {
    const stamp = trust.timestamp, native = stamp?.native
    insist(stamp && ['authenticode-countersignature', 'rfc3161'].includes(stamp.kind) && dword(stamp.attributeValueIndex),
      'driver timestamp proof missing or malformed')
    const tokens = attribute(signer, 161, stamp.kind === 'rfc3161' ? '2b060104018237030301' : '2a864886f70d010906')
    insist(stamp.attributeValueIndex < tokens.length, 'selected driver timestamp absent')
    const token = tokens[stamp.attributeValueIndex]
    let timestampSigner = token, authenticatedAt, message = content(parts.signature)
    if (stamp.kind === 'rfc3161') {
      const data = signedData(token), encapsulated = children(data.encapsulated, 48)
      insist(data.signers.length === 1 && encapsulated.length === 2
        && oidIs(encapsulated[0], '2a864886f70d0109100104'), 'driver timestamp is not RFC3161 TSTInfo')
      const wrapped = children(encapsulated[1], 160)
      insist(wrapped.length === 1 && wrapped[0].tag === 4, 'driver TSTInfo content differs')
      const rawInfo = content(wrapped[0]), info = der(rawInfo), fields = children(info, 48)
      insist(info.end === rawInfo.length && fields.length >= 5 && fields[0].tag === 2 && fields[3].tag === 2,
        'driver TSTInfo fields differ')
      const imprint = children(fields[2], 48)
      insist(imprint.length === 2 && imprint[1].tag === 4
        && content(imprint[1]).equals(createHash(digestAlgorithm(imprint[0])).update(message).digest()),
      'driver timestamp imprint belongs to another selected signature')
      authenticatedAt = timestampTicks(fields[4]); message = rawInfo; timestampSigner = data.signers[0]
    } else {
      const signingTimes = attribute(timestampSigner, 160, '2a864886f70d010905')
      insist(signingTimes.length === 1, 'driver countersigner signing time ambiguous')
      authenticatedAt = timestampTicks(signingTimes[0])
    }
    insist(authenticatedAt <= ticksAt(trust.startedAt) && filetime(stamp.authenticatedAt) === authenticatedAt
      && effective === authenticatedAt && stamp.tokenSha256 === sha256(encoded(token))
      && native?.api === 'WTHelperGetProvSignerFromChain' && native.fCounterSigner === true
      && native.signerIndex === provider.signerIndex && dword(stamp.counterSignerIndex)
      && native.counterSignerIndex === stamp.counterSignerIndex && native.dwError === 0 && native.dwSignerType === 0x10
      && native.timestampKind === stamp.kind && native.attributeValueIndex === stamp.attributeValueIndex
      && native.tokenSha256 === stamp.tokenSha256 && native.parentSignatureSha256 === selected.signatureSha256
      && filetime(native.sftVerifyAsOf) === authenticatedAt
      && native.parentSignerInfoSha256 === selected.signerInfoSha256
      && native.signerInfoSha256 === sha256(encoded(timestampSigner)), 'driver native timestamp identity/time validation differs')
    const tsa = assertDriverChain(stamp.chain, payload, trust, '1.3.6.1.5.5.7.3.8', authenticatedAt)
    insist(stamp.signerCertificateSha256 === tsa.ref.sha256
      && native.signerCertificateSha256 === tsa.ref.sha256
      && native.signatureSha256 === authenticatedTimestampSigner(timestampSigner, tsa.certificate, message),
    'driver authenticated timestamp/countersigner proof differs')
  }
  if (policy.dwProvFlags & 0x800) {
    insist(ticksAt(leaf.certificate.validFrom) <= ticksAt(trust.startedAt)
      && ticksAt(leaf.certificate.validTo) >= ticksAt(trust.completedAt), 'driver lifetime signing policy requires a currently valid signer')
  }
}

function assertMicrophoneEndpointEvidence(row, resources, context, rawResources) {
  if (row.actual.deviceKind === 'physical') return
  insist(row.actual.deviceKind === 'virtual' && rawResources instanceof Map,
    'microphone endpoint kind or bound native device evidence missing')
  const binding = Object.fromEntries(['acceptanceProfile', 'check', 'caseId', 'package', 'target', 'packageVersion',
    'sourceCommit', 'sourceApprovalCommit', 'sourceApprovalSha256', 'runId', 'runAttempt', 'artifact', 'environment',
    'startedAt', 'completedAt'].map(key => [key, row[key]]))
  const payload = role => {
    const refs = resources.filter(resource => resource.role === role)
    const bytes = rawResources.get(role)
    insist(refs.length === 1 && Buffer.isBuffer(bytes) && bytes.length === refs[0].bytes
      && createHash('sha256').update(bytes).digest('hex') === refs[0].sha256,
    'virtual endpoint raw device/driver/trust bytes differ or are missing')
    return { ref: refs[0], bytes }
  }
  const measured = role => {
    const value = JSON.parse(payload(role).bytes.toString('utf8'))
    insist(value.schemaVersion === 1 && isDeepStrictEqual(value.binding, binding)
      && time(value.startedAt) && time(value.completedAt)
      && Date.parse(value.startedAt) >= Date.parse(row.startedAt)
      && Date.parse(value.completedAt) >= Date.parse(value.startedAt)
      && Date.parse(value.completedAt) <= Date.parse(row.completedAt),
    'virtual endpoint native observation is foreign, stale or unbound')
    return value
  }
  const device = measured('device-observations'), graph = device.graph
  insist(device.kind === 'karaoke-windows-audio-endpoints' && device.api === 'IMMDeviceEnumerator'
    && device.hresult === 0 && device.acousticQuality === 'not-assessed'
    && Array.isArray(device.endpoints) && device.endpoints.length === 2
    && context?.installed && Array.isArray(context.lifetimes)
    && Date.parse(context.installed.verifiedAt) <= Date.parse(row.startedAt)
    && Date.parse(row.startedAt) >= Date.parse(context.startedAt)
    && Date.parse(row.completedAt) <= Date.parse(context.completedAt)
    && graph?.api === 'WASAPI/IAudioClient' && graph.hresult === 0
    && graph.process?.program === context.installed.program
    && graph.process.programSha256 === context.installed.programSha256
    && time(graph.startedAt) && time(graph.completedAt)
    && Date.parse(graph.startedAt) >= Date.parse(device.startedAt)
    && Date.parse(graph.completedAt) > Date.parse(graph.startedAt)
    && Date.parse(graph.completedAt) <= Date.parse(device.completedAt)
    && context.lifetimes.some(lifetime => sameLifetime(graph.process, lifetime)
      && lifetime.program === graph.process.program && lifetime.programSha256 === graph.process.programSha256
      && time(lifetime.observedFrom) && time(lifetime.observedThrough)
      && Date.parse(lifetime.observedFrom) >= processStartedMs(graph.process)
      && Date.parse(lifetime.observedFrom) >= Date.parse(context.startedAt)
      && Date.parse(lifetime.observedThrough) <= Date.parse(context.completedAt)
      && Date.parse(lifetime.observedFrom) <= Date.parse(graph.startedAt)
      && Date.parse(lifetime.observedThrough) >= Date.parse(graph.completedAt))
    && isDeepStrictEqual(graph.frames, row.caseId === 'microphoneMonitor'
      ? { captured: row.actual.capturedFrames, monitored: row.actual.monitoredFrames }
      : { recovered: row.actual.recoveredFrames }),
  'virtual endpoints lack real installed-process/Windows graph and frame binding')
  const endpointIds = []
  for (const flow of ['capture', 'render']) {
    const endpoints = device.endpoints.filter(endpoint => endpoint.flow === flow)
    insist(endpoints.length === 1, 'virtual capture/render endpoint set differs')
    const endpoint = endpoints[0], driver = endpoint.driver, association = endpoint.association
    insist(text(endpoint.id) && graph[`${flow}EndpointId`] === endpoint.id
      && endpoint.state === 1 && endpoint.hresult === 0 && text(endpoint.deviceInstanceId)
      && association?.api === 'CM_Get_Parent' && association.configRet === 0
      && Array.isArray(association.deviceInstances) && association.deviceInstances.length >= 2
      && association.deviceInstances.every(text) && association.deviceInstances[0] === endpoint.deviceInstanceId
      && association.deviceInstances.at(-1) === driver?.instanceId
      && text(driver.instanceId) && text(driver.provider) && text(driver.version) && text(driver.service)
      && driver.installDateApi === 'SetupDiGetDevicePropertyW(DEVPKEY_Device_FirstInstallDate)'
      && time(driver.installedAt) && Date.parse(driver.installedAt) <= Date.parse(context.startedAt)
      && path.win32.isAbsolute(driver.binaryPath) && path.win32.extname(driver.binaryPath).toLowerCase() === '.sys'
      && driver.binaryRole === `${flow}-driver` && driver.trustRole === `${flow}-driver-trust`,
    'virtual endpoint/installed PnP driver association is incomplete')
    endpointIds.push(endpoint.id)
    const binary = payload(driver.binaryRole), trust = measured(driver.trustRole)
    const peOffset = binary.bytes.length >= 64 ? binary.bytes.readUInt32LE(60) : -1
    insist(binary.bytes.subarray(0, 2).toString() === 'MZ' && peOffset >= 64
      && peOffset <= binary.bytes.length - 24 && binary.bytes.subarray(peOffset, peOffset + 4).equals(Buffer.from('PE\0\0'))
      && trust.kind === 'karaoke-windows-driver-trust' && trust.api === 'WinVerifyTrust'
      && trust.action === 'WINTRUST_ACTION_GENERIC_VERIFY_V2' && trust.nativeStatus === 0
      && trust.endpointId === endpoint.id && trust.deviceInstanceId === driver.instanceId
      && isDeepStrictEqual(trust.file, { path: driver.binaryPath, bytes: binary.ref.bytes, sha256: binary.ref.sha256 })
      && trust.chain?.api === 'CertGetCertificateChain+CertVerifyCertificateChainPolicy'
      && trust.chain.policy === 'CERT_CHAIN_POLICY_AUTHENTICODE' && trust.chain.errorStatus === 0 && trust.chain.policyError === 0
      && trust.chain.usageOid === '1.3.6.1.5.5.7.3.3'
      && trust.chain.revocationError === 0 && trust.chain.revocation === 'checked'
      && Array.isArray(trust.chain.certificateRoles) && trust.chain.certificateRoles.length > 0
      && trust.chain.certificateRoles.length <= 8 && new Set(trust.chain.certificateRoles).size === trust.chain.certificateRoles.length,
    'virtual driver binary/native signature/chain verification failed or is unbound')
    let catalog
    if (trust.signatureType === 'catalog') {
      catalog = payload(`${flow}-driver-catalog`)
      insist(isDeepStrictEqual(trust.catalog, { bytes: catalog.ref.bytes, sha256: catalog.ref.sha256,
        memberSha256: binary.ref.sha256 }) && trust.catalogMemberStatus === 0,
      'virtual driver catalog membership differs')
    } else insist(trust.signatureType === 'embedded' && trust.catalog === null && trust.catalogMemberStatus === null,
      'virtual driver signature type is unsupported')
    assertDriverSignaturePolicy(trust, binary, catalog, payload)
  }
  insist(new Set(endpointIds).size === 2, 'virtual capture/render endpoints are ambiguous')
}

export function assertFunctionalCaseObservation(row, id, resources, artifact, context, rawResources) {
  const a = row.actual
  const roles = role => resources.filter(resource => resource.role === role)
  const requireRoles = (...required) => insist(required.every(role => roles(role).length > 0), `${id}: missing actual raw media/model/UI/resource receipts`)
  insist(row.status === 'measured' && row.caseId === id && a && typeof a === 'object'
    && Array.isArray(row.errors) && row.errors.length === 0, `${id}: absent/failed actual observation`)
  if (row.method === 'automated') {
    insist(exact(row.command, ['executable', 'executableSha256', 'arguments', 'exitCode', 'stdout', 'stderr'])
      && typeof row.command.executable === 'string' && path.win32.isAbsolute(row.command.executable)
      && hash(row.command.executableSha256) && Array.isArray(row.command.arguments)
      && row.command.arguments.every(arg => typeof arg === 'string') && Number.isInteger(row.command.exitCode),
    `${id}: actual command identity/exit missing`)
    insist(id === 'restartPersistence' || row.command.exitCode === 0, `${id}: failed automation cannot prove a successful case`)
  } else {
    insist(row.method === 'manual' && ['command', 'exitCode', 'commandExitCode', 'commandLine'].every(key => !Object.hasOwn(row, key))
      && typeof row.observer === 'string' && row.observer.trim().length > 0, `${id}: manual observation cannot invent command exits`)
    requireRoles('manual-observation')
  }
  switch (id) {
    case 'renderedImport':
      insist(a.rendered === true && a.imported === true && positive(a.mediaDurationMs) && positive(a.trackCount), 'rendered import did not succeed')
      requireRoles('input-media', 'screenshot'); break
    case 'playback': case 'offlinePlayback':
      insist(a.rendered === true && a.started === true && a.ended === true && positive(a.elapsedMs)
        && positive(a.framesRendered) && positive(a.sampleRate) && positive(a.channels), 'rendered/audio playback incomplete')
      requireRoles('input-media', 'playback-audio', 'screenshot'); break
    case 'export':
      insist(a.completed === true && positive(a.durationMs) && positive(a.sampleRate) && positive(a.channels)
        && roles('exported-media').some(ref => ref.bytes === a.bytes && ref.sha256 === a.sha256), 'export content/readback missing')
      requireRoles('input-media', 'exported-media'); break
    case 'separation':
      insist(a.completed === true && positive(a.sampleFrames) && a.stems >= 2 && Number.isSafeInteger(a.stems), 'real separation incomplete')
      requireRoles('input-media', 'separation-model', 'vocals', 'accompaniment'); break
    case 'transcription': case 'timedLyrics':
      insist(a.completed === true && Array.isArray(a.segments) && a.segments.length > 0
        && a.segments.every((segment, i) => typeof segment.text === 'string' && segment.text.trim()
          && Number.isFinite(segment.startMs) && segment.startMs >= 0 && Number.isFinite(segment.endMs)
          && segment.endMs > segment.startMs && (!i || segment.startMs >= a.segments[i - 1].endMs))
        && (id !== 'timedLyrics' || (a.rendered === true && positive(a.highlightTransitions))), 'transcription/timed lyrics missing real aligned output')
      requireRoles('input-media', 'transcription-model', 'transcript')
      if (id === 'timedLyrics') requireRoles('screenshot')
      break
    case 'failureRecovery': case 'offlineFailureRecovery':
      insist(a.invalidInputRejected === true && a.failedJobReported === true && a.appResponsiveAfter === true, 'failure/recovery unobserved')
      requireRoles('failure-diagnostics', 'screenshot'); break
    case 'cancellation':
      insist(a.jobStarted === true && a.jobCanceled === true && a.childProcessesExited === true
        && a.outputRemoved === true && a.appResponsiveAfter === true, 'cancellation/resource teardown unobserved')
      requireRoles('input-media', 'cancellation-diagnostics'); break
    case 'restartPersistence': {
      const p = value => positive(value?.pid) && typeof value.startTicks === 'string' && /^[1-9][0-9]{17}$/.test(value.startTicks)
      insist(p(a.beforeProcess) && p(a.afterProcess) && a.beforeExited === true
        && BigInt(a.afterProcess.startTicks) > BigInt(a.beforeProcess.startTicks)
        && a.renderedBefore === true && a.renderedAfter === true && a.sentinelBefore === a.sentinelAfter
        && typeof a.sentinelBefore === 'string' && a.sentinelBefore.length > 0
        && exact(a.beforeSettings, ['sha256', 'bytes']) && hash(a.beforeSettings.sha256) && positive(a.beforeSettings.bytes)
        && isDeepStrictEqual(a.beforeSettings, a.afterSettings)
        && typeof a.profile === 'string' && path.win32.isAbsolute(a.profile), 'restart process/persistent settings/sentinel readback incomplete')
      requireRoles('settings-before', 'settings-after', 'screenshot-before', 'screenshot-after')
      for (const phase of ['before', 'after']) {
        insist(roles(`settings-${phase}`).length === 1 && roles(`settings-${phase}`)[0].sha256 === a[`${phase}Settings`].sha256
          && roles(`settings-${phase}`)[0].bytes === a[`${phase}Settings`].bytes, 'restart settings bytes differ')
      }
      const before = a.settingBefore, after = a.settingAfter
      insist(time(a.restartedAt) && time(a.beforeExitedAt)
        && Date.parse(a.beforeExitedAt) <= processStartedMs(a.afterProcess)
        && processStartedMs(a.afterProcess) <= Date.parse(a.restartedAt)
        && [before, after].every((setting, index) => setting?.key === 'uiLocale'
          && setting.defaultValue === 'en' && setting.expectedValue === 'fr'
          && setting.effectiveValue === 'fr' && setting.renderedValue === 'fr'
          && setting.method === 'rendered-menu+preload' && setting.changedThroughApplication === (index === 0)
          && sameLifetime(setting.process, index === 0 ? a.beforeProcess : a.afterProcess)
          && time(setting.startedAt) && time(setting.observedAt)
          && Date.parse(setting.startedAt) >= Date.parse(row.startedAt)
          && Date.parse(setting.startedAt) >= processStartedMs(setting.process)
          && Date.parse(setting.observedAt) >= Date.parse(setting.startedAt)
          && Date.parse(setting.observedAt) <= Date.parse(row.completedAt))
        && Date.parse(before.observedAt) <= Date.parse(a.beforeExitedAt)
        && Date.parse(after.startedAt) >= Date.parse(a.restartedAt),
      'restart nondefault app-effective/rendered setting or exact process/time binding missing')
      break
    }
    case 'microphoneMonitor':
      assertMicrophoneEndpointEvidence(row, resources, context, rawResources)
      insist(a.permissionGranted === true && a.rendered === true && a.deviceOpened === true && positive(a.capturedFrames)
        && positive(a.monitoredFrames) && Number.isFinite(a.inputRms) && a.inputRms > 0
        && Number.isFinite(a.outputRms) && a.outputRms > 0 && positive(a.sampleRate)
        && a.tracksStopped === true && a.audioContextClosed === true && a.deviceReleased === true
        && a.reloadCleanup === true && a.closeCleanup === true
        && Array.isArray(a.cycles) && a.cycles.length >= 25 && a.cycles.length <= 100
        && a.cycles.every(cycle => positive(cycle.capturedFrames) && positive(cycle.monitoredFrames)
          && cycle.tracksStopped === true && cycle.audioContextClosed === true && cycle.deviceReleased === true)
        && a.capturedFrames === a.cycles.reduce((sum, cycle) => sum + cycle.capturedFrames, 0)
        && a.monitoredFrames === a.cycles.reduce((sum, cycle) => sum + cycle.monitoredFrames, 0),
      'real microphone/monitor/cycles/reload/close cleanup incomplete')
      requireRoles('microphone-input', 'monitor-output', 'device-observations', 'screenshot'); break
    case 'microphoneRecovery':
      assertMicrophoneEndpointEvidence(row, resources, context, rawResources)
      insist(a.denialObserved === true && a.disconnectObserved === true && a.errorRendered === true
        && a.recovered === true && positive(a.recoveredFrames) && a.tracksStopped === true
        && a.audioContextClosed === true && a.deviceReleased === true, 'microphone denial/disconnect/recovery/cleanup incomplete')
      requireRoles('device-observations', 'recovered-audio', 'screenshot'); break
    case 'silentOfflineInstall':
      insist(row.method === 'automated' && row.command.executableSha256 === artifact.sha256 && row.command.exitCode === 0
        && row.command.arguments.includes('/S') && row.command.arguments.includes('/currentuser')
        && a.installedPayloadVerified === true && a.registrationVerified === true && a.ownedUiAbsent === true,
      'actual silent offline EXE install missing'); requireRoles('installed-payload', 'registration', 'window-observations'); break
    default: throw new Error('Unsupported functional case.')
  }
  if (['separation', 'transcription', 'timedLyrics'].includes(id)) {
    insist(Array.isArray(row.models) && row.models.length > 0 && row.models.every(model =>
      typeof model.name === 'string' && model.name && hash(model.sha256) && positive(model.bytes)
      && resources.some(resource => resource.role === model.role && resource.sha256 === model.sha256 && resource.bytes === model.bytes)),
    'actual model identity/raw complete bytes missing')
  }
  if (['silentOfflineInstall', 'offlinePlayback', 'offlineFailureRecovery'].includes(id)) {
    const isolation = a.isolation
    const target = id === 'silentOfflineInstall'
      ? { program: row.command?.executable, programSha256: artifact.sha256 }
      : context?.installed
    insist(target && hash(target.programSha256)
      && isolation?.targetProgram === target.program && isolation.targetProgramSha256 === target.programSha256
      && Array.isArray(context?.lifetimes)
      && Date.parse(row.startedAt) >= Date.parse(context.startedAt)
      && Date.parse(row.completedAt) <= Date.parse(context.completedAt)
      && (id === 'silentOfflineInstall' || Date.parse(context.installed.verifiedAt) <= Date.parse(row.startedAt)),
    'offline target lacks independently verified installed/installer image context')
    const nativeCovers = (process, startedAt, completedAt) => context.lifetimes.some(lifetime =>
      sameLifetime(process, lifetime)
      && lifetime.program === target.program && lifetime.programSha256 === target.programSha256
      && time(lifetime.observedFrom) && time(lifetime.observedThrough)
      && Date.parse(lifetime.observedFrom) >= processStartedMs(process)
      && Date.parse(lifetime.observedFrom) >= Date.parse(context.startedAt)
      && Date.parse(lifetime.observedThrough) <= Date.parse(context.completedAt)
      && Date.parse(lifetime.observedFrom) <= Date.parse(startedAt)
      && Date.parse(lifetime.observedThrough) >= Date.parse(completedAt))
    const probes = [isolation.positive, isolation.negative]
    insist(probes.every(probe => probe?.program === target.program && probe.programSha256 === target.programSha256
      && time(probe.startedAt) && time(probe.completedAt)
      && Date.parse(probe.startedAt) >= Date.parse(row.startedAt)
      && Date.parse(probe.completedAt) >= Date.parse(probe.startedAt)
      && Date.parse(probe.completedAt) <= Date.parse(row.completedAt)
      && nativeCovers(probe, id === 'silentOfflineInstall' ? row.startedAt : probe.startedAt,
        id === 'silentOfflineInstall' ? row.completedAt : probe.completedAt))
      && sameLifetime(probes[0], probes[1])
      && Date.parse(probes[0].completedAt) <= Date.parse(isolation.denialStartedAt)
      && Date.parse(probes[1].startedAt) >= Date.parse(isolation.denialStartedAt)
      && time(isolation.filtersBeforeAt) && time(isolation.filtersAfterAt)
      && Date.parse(isolation.filtersBeforeAt) >= Date.parse(isolation.denialStartedAt)
      && Date.parse(isolation.filtersBeforeAt) <= Date.parse(probes[1].startedAt)
      && Date.parse(isolation.filtersAfterAt) >= Date.parse(probes[1].completedAt)
      && Date.parse(isolation.filtersAfterAt) <= Date.parse(row.completedAt),
    'offline probes/filters differ from exact installed lifetime or actual case interval')
    insist(isolation?.positive?.connected === true && isolation.negative?.connected === false
      && isolation.negative.nativeErrorCode === 10013 && isolation.negative.socketError === 'AccessDenied'
      && isolation.controlPlaneReachable === true && time(isolation.denialStartedAt)
      && Date.parse(isolation.denialStartedAt) >= Date.parse(row.startedAt)
      && time(isolation.restoredAt) && Date.parse(isolation.restoredAt) >= Date.parse(row.completedAt)
      && typeof isolation.targetProgram === 'string' && path.win32.isAbsolute(isolation.targetProgram)
      && Array.isArray(isolation.beforeFilters) && isolation.beforeFilters.length > 0
      && isolation.beforeFilters.every(rule => rule.program === isolation.targetProgram && rule.enabled === 'True'
        && rule.action === 'Block' && rule.direction === 'Outbound')
      && isDeepStrictEqual(isolation.beforeFilters, isolation.afterFilters) && isolation.restored === true
      && Array.isArray(isolation.errors) && isolation.errors.length === 0
      && (id !== 'silentOfflineInstall' || isolation.targetProgram === row.command.executable),
    'EXE actual pre-install/offline denial, positive control, unchanged target filters/control plane or restoration missing')
    if (id !== 'silentOfflineInstall') {
      const operation = a.operation
      const phases = id === 'offlinePlayback' ? ['playback'] : ['failure', 'recovery']
      insist(exact(operation, ['startedAt', 'completedAt', 'phases'])
        && time(operation.startedAt) && time(operation.completedAt)
        && Date.parse(operation.completedAt) > Date.parse(operation.startedAt)
        && Date.parse(operation.startedAt) >= Date.parse(row.startedAt)
        && Date.parse(operation.completedAt) <= Date.parse(row.completedAt)
        && Date.parse(operation.startedAt) >= Date.parse(isolation.filtersBeforeAt)
        && Date.parse(operation.startedAt) >= Date.parse(isolation.negative.completedAt)
        && Date.parse(operation.completedAt) <= Date.parse(isolation.filtersAfterAt)
        && Date.parse(operation.completedAt) <= Date.parse(isolation.restoredAt)
        && Array.isArray(operation.phases) && operation.phases.length === phases.length,
      `${id}: measured actual operation interval is not wholly under effective denial`)
      const outcomes = id === 'offlinePlayback'
        ? [{ rendered: a.rendered, started: a.started, ended: a.ended, elapsedMs: a.elapsedMs,
            framesRendered: a.framesRendered, sampleRate: a.sampleRate, channels: a.channels }]
        : [{ invalidInputRejected: a.invalidInputRejected, failedJobReported: a.failedJobReported },
            { appResponsiveAfter: a.appResponsiveAfter }]
      for (const [index, phase] of operation.phases.entries()) {
        const probe = phase?.denialProbe
        insist(exact(phase, ['phase', 'startedAt', 'completedAt', 'process', 'denialProbe', 'outcome'])
          && phase.phase === phases[index] && time(phase.startedAt) && time(phase.completedAt)
          && Date.parse(phase.completedAt) > Date.parse(phase.startedAt)
          && Date.parse(phase.startedAt) >= Date.parse(operation.startedAt)
          && Date.parse(phase.completedAt) <= Date.parse(operation.completedAt)
          && (!index || Date.parse(phase.startedAt) >= Date.parse(operation.phases[index - 1].completedAt))
          && exact(phase.process, ['pid', 'startTicks', 'program', 'programSha256'])
          && phase.process.program === target.program && phase.process.programSha256 === target.programSha256
          && sameLifetime(phase.process, probe) && probe.program === target.program && probe.programSha256 === target.programSha256
          && time(probe.startedAt) && time(probe.completedAt)
          && Date.parse(probe.startedAt) >= Date.parse(isolation.filtersBeforeAt)
          && Date.parse(probe.completedAt) >= Date.parse(probe.startedAt)
          && Date.parse(probe.completedAt) <= Date.parse(phase.startedAt)
          && probe.connected === false && probe.nativeErrorCode === 10013 && probe.socketError === 'AccessDenied'
          && nativeCovers(phase.process, probe.startedAt, phase.completedAt)
          && isDeepStrictEqual(phase.outcome, outcomes[index]),
        `${id}: actual ${phases[index]} outcome lacks its denied exact native process/phase binding`)
      }
      insist(operation.startedAt === operation.phases[0].startedAt
        && operation.completedAt === operation.phases.at(-1).completedAt
        && sameLifetime(operation.phases[0].process, isolation.positive)
        && isDeepStrictEqual(operation.phases[0].denialProbe, isolation.negative),
      `${id}: actual operation boundaries or initial positive/denied process differ`)
    }
    requireRoles('native-isolation', 'control-plane', 'isolation-cleanup')
  }
}

export async function verifyFunctionalEvidence(report, { provenance, artifacts, readEvidence }) {
  assertFunctionalEvidenceReferences(report)
  const used = new Set()
  for (const [check, ids] of Object.entries(FUNCTIONAL_CHECK_CASES)) {
    const artifact = check.startsWith('exe') ? artifacts.exe : artifacts.msix
    insist(artifact && positive(artifact.bytes) && hash(artifact.sha256), 'missing exact package')
    const receipt = JSON.parse((await boundRead(report.checkEvidence[check], readEvidence)).toString('utf8'))
    insist(receipt.schemaVersion === 1 && receipt.kind === 'karaoke-installed-functional-check'
      && receipt.status === 'measured' && Array.isArray(receipt.cases) && receipt.cases.length === ids.length
      && new Set(receipt.cases.map(row => row.id)).size === ids.length, 'raw functional check missing/ambiguous')
    assertBinding(receipt, report, provenance, artifact, check)
    assertInterval(receipt, provenance, report)
    for (const id of ids) {
      const entry = receipt.cases.find(row => row.id === id)
      insist(exact(entry, ['id', 'raw']) && !used.has(entry.raw.path), 'missing/duplicated raw case')
      used.add(entry.raw.path)
      const row = JSON.parse((await boundRead(entry.raw, readEvidence)).toString('utf8'))
      insist(row.schemaVersion === 1 && row.kind === 'karaoke-installed-case-observation', 'raw case kind/generation differs')
      assertBinding(row, report, provenance, artifact, check)
      assertInterval(row, provenance, report)
      insist(Date.parse(row.startedAt) >= Date.parse(receipt.startedAt)
        && Date.parse(row.completedAt) <= Date.parse(receipt.completedAt), 'raw case escapes check interval')
      insist(Array.isArray(row.resources) && row.resources.length > 0 && row.resources.length <= 64
        && new Set(row.resources.map(resource => resource.role)).size === row.resources.length, 'raw resource inventory missing/ambiguous')
      const rawResources = new Map()
      for (const resource of row.resources) {
        insist(exact(resource, ['role', 'path', 'bytes', 'sha256']) && typeof resource.role === 'string' && resource.role, 'resource role invalid')
        const { role, ...ref } = resource
        rawResources.set(role, await boundRead(ref, readEvidence))
      }
      if (row.method === 'automated') {
        for (const channel of ['stdout', 'stderr']) {
          // Empty output is represented by a nonempty raw transport receipt, not
          // a fabricated command exit or a missing log.
          const bytes = await boundRead(row.command?.[channel], readEvidence)
          const transport = JSON.parse(bytes.toString('utf8'))
          insist(transport.channel === channel && typeof transport.text === 'string' && transport.eof === true
            && transport.truncated === false && transport.error === null, 'command transport incomplete')
        }
      }
      const format = check.startsWith('exe') ? 'exe' : 'msix'
      const context = ['silentOfflineInstall', 'offlinePlayback', 'offlineFailureRecovery'].includes(id)
        || (microphoneCases.includes(id) && row.actual?.deviceKind === 'virtual')
        ? assertInstalledImageContext(report.observations?.[format], provenance, format) : undefined
      assertFunctionalCaseObservation(row, id, row.resources, artifact, context, rawResources)
    }
  }
}

// Shared production measurement writer. It records observations only and cannot
// issue reviewer acceptance, fill unavailable cases, or turn a workflow green.
export async function writeFunctionalMeasurement(root, directory, binding, check, rows, context) {
  insist(Object.hasOwn(FUNCTIONAL_CHECK_CASES, check), 'unknown measured check')
  const references = []
  async function write(name, value) {
    const absolute = await assertQaPath(root, path.join(directory, name))
    const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`)
    await writeFile(absolute, bytes, { flag: 'wx' })
    return { path: path.relative(root, absolute).replaceAll('\\', '/'), bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  for (const row of rows) {
    const rawResources = new Map()
    if (microphoneCases.includes(row.caseId) && row.actual?.deviceKind === 'virtual') {
      for (const resource of row.resources) {
        const { role, ...ref } = resource
        rawResources.set(role, await boundRead(ref, async name => {
          const absolute = await assertQaPath(root, path.resolve(root, name))
          const content = await readFile(absolute)
          return { content, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') }
        }))
      }
    }
    const observation = microphoneCases.includes(row.caseId) && row.actual?.deviceKind === 'virtual'
      ? { ...binding, ...row, check } : row
    assertFunctionalCaseObservation(observation, row.caseId, row.resources, binding.artifact, context, rawResources)
    references.push({ id: row.caseId, raw: await write(`${check}-${row.caseId}.json`,
      { ...binding, ...row, schemaVersion: 1, kind: 'karaoke-installed-case-observation', check }) })
  }
  insist(isDeepStrictEqual(references.map(row => row.id).sort(), [...FUNCTIONAL_CHECK_CASES[check]].sort()), 'partial measured case set')
  const ref = await write(`${check}.json`, { ...binding, schemaVersion: 1, kind: 'karaoke-installed-functional-check',
    check, status: 'measured', startedAt: rows[0].startedAt, completedAt: rows.at(-1).completedAt, cases: references })
  // Re-read the actual persisted bytes before handing their identity to a caller.
  insist(createHash('sha256').update(await readFile(path.resolve(root, ref.path))).digest('hex') === ref.sha256, 'measurement readback differs')
  return ref
}
