---
name: "full-windows-store-release"
description: "CANONICAL MANDATORY DEFAULT process for complete branded Windows NSIS EXE and Microsoft Store MSIX releases"
domain: "release"
confidence: "high"
source: "proven by the official 0.3.1 Windows release on 2026-09-18"
canonical: true
default_for:
  - "any user-facing change intended for distribution"
  - "update, release, package, ship, publish, or Store-submit requests"
  - "Windows NSIS or MSIX artifact production"
---

# Full Windows Store Release

Run from the current Git repository root (`C:\git\ai-karaoke-studio` in this checkout).
This is mandatory whenever a user-facing change is
intended for distribution or anyone asks to update, release, package, ship, publish, or
prepare a Microsoft Store submission. Every package uses the approval-gated workflow;
plain `npm run release` discovers fresh committed approval and uses its bound target,
or publishes the independently accepted current final to the website downloads page.
An EXE-only approval produces an EXE-only candidate, not a publishable release.
`npm run build` or an unpacked app is not a setup.

For the command-level immutable source/dependency staging procedure, also read and apply
`.squad\skills\immutable-release-staging\SKILL.md`. Any pipeline, source-selection,
dependency-resolution, cache, packaging-input, or provenance change requires a fresh
independent Tank review before an implementation commit may be followed by approval.

## 1. Approval and Safety Gates

Do not package until Tank has issued a fresh `karaoke-release-approval` (strict-native schema 3
for full EXE + MSIX; schema 2 or 3 for explicit EXE-only; the explicitly approved
Store-functional route uses schema 4 as described below) in a
dedicated approval commit whose sole parent is the reviewed source target. The approval
commit may change only `.squad/approvals/`, `.squad/agents/tank/`, and
`.squad/decisions/inbox/`; packaged source must be content-identical to its parent.
Require the tracked, clean canonical `.squad/reviewers.json` registry. The approval
author must exactly match Tank's configured name/email. The committer must exactly match
either Tank or the configured project maintainer. Require structurally parsed, unique
exact `Reviewed-by` and `Reviewer-Role` trailers and reject lookalike, prefixed,
suffixed, case-varied, duplicate, or conflicting trailer keys/values.

Schema 3 replaces the schema-2 `appxVersion` field with `msixVersion`; do not
include both or otherwise change the exact approval-envelope fields. Full approval
binds `msixVersion: "MAJOR.MINOR.PATCH.0"`. EXE-only must explicitly bind
`target: "exe"` and a null `msixVersion` (schema 3) or `appxVersion` (schema 2).
Omitted `target` still means full, not EXE-only. Historical schema-2 full approvals,
APPX attestations, and unversioned APPX provenance remain historical evidence;
they cannot authorize a fresh full candidate or be relabeled as MSIX approval.
Existing final APPX evidence retains its legacy verification rules, without rewriting
accepted records or same-version artifacts.

Source approval and its process attestations must be exact regular-file blobs from
the approval commit, clean, tracked, nonignored, canonically cased and contained in
the repository. Reject ADS,
path escapes, symlink/junction/reparse chains, and detectable hardlinks. Tank evidence
reports must bind reviewer/role, APPROVE verdict, passed status, counts, timestamp, and
hash exactly to the envelope. Never accept working-tree, ignored, or fabricated source
approval attestations. Runtime QA remains ignored/untracked under root `qa`; final
installed acceptance uses the separate committed-attestation binding in section 4.
Parse and hash approval/evidence from the canonical committed Git blobs. Validate the
index and checkout separately with Git's attribute-aware comparison so legitimate LF
blob/CRLF checkout representation is accepted, while real edits, staging, deletion,
type/path changes, and unsafe clean/smudge/process/encoding/ident attributes fail closed.
Require explicit safe transform and text/EOL states from committed attributes, reject
local/inherited overrides and sentinel-named configured filters, and verify every
physical path component has the exact canonical Git spelling and normalization.

Before changing anything:

1. Read `.squad\agents\switch\history.md`, `.squad\decisions.md`,
   `.squad\identity\now.md`, `package.json`, `package-lock.json`,
   `scripts\release.mjs`, recent release logs, and relevant QA skills.
2. Confirm no `.release.lock` represents a live release.
3. Record SHA-256, byte length, and last-write time for imported fixtures used by the
   approval. Record SHA-256 for the approval report and screenshots.
4. Never use live `%APPDATA%\karaoke-studio`, mutate imported media, delete retained QA
   evidence, expose signing credentials, or publish during local packaging.
5. Stop on missing approval, failed checks,
   conflict markers in `scripts\release.mjs`, `README.md`, or this skill, or source
   mutation. Full MSIX packaging/submission requires Partner Center identity; explicitly approved
   EXE-only packaging does not. Neither candidate is submission approval.
   Do not weaken a gate.
6. This is a shared Windows workstation: never execute NSIS, installer/uninstaller
   binaries, custom compilers/stubs, or mutate the live installed application for QA.
   Read-only inspection is allowed. Actual packaging involving those tools requires
   fresh approval and an authorized disposable runner; installed acceptance is a
   separate independent disposable-Windows operation, never part of local packaging.

## 2. Versioning

Use semantic `MAJOR.MINOR.PATCH`. Completion does not select or write a version.
`approval.packageVersion` must already equal the committed `package.json` version and
both root `package-lock.json` version fields. MSIX must emit that version as
`MAJOR.MINOR.PATCH.0` for the full target, bound by schema-3 `msixVersion`;
EXE-only approval has the schema-appropriate null version field described above.
Store MSIX versions require a nonzero major, components in `0..65535`, and revision
zero. Historical `0.4.3` is not silently bumped or made Store-valid by changing format;
a suitable version requires separately reviewed source and fresh approval.
The optional approval `target` defaults to `full`; EXE-only requires explicit `exe`.
The approved version must be greater than every previously
approved Store package. Never overwrite an approved same-version artifact with different
bytes.

Version updates that should succeed are:

```powershell
npm run version:major
npm run version:minor
npm run version:patch
```

Those commands update `package.json` and both root `package-lock.json` version fields, refuse a dirty tree, do not package, do not commit, and exit 0. Version selection through `--bump` without `--version-update`, if retained on the same public entry, is a separate explicit prepare
mode and is not release completion:

```powershell
npm run release -- --bump=patch
```

`--bump=minor` and `--bump=major` are the only other kinds. This mode is mutually
exclusive with `--approval`, `--build`, `--zip`, `--install`, and `--dry-run`. It must
refuse a dirty tree, conflict markers, unsynchronized manifests, and a live lock. It
must not auto-commit, must not spawn packaging, and must not exit 0 after a successful
prepare. Exit 0 is reserved for a verified promoted package. If that prepare mode is
absent, synchronize the manifests with `npm version <kind> --no-git-tag-version`, commit
that already versioned source, and obtain a fresh approval before completion. Never bump
and then deploy in one process.

## 3. Canonical Command

The only package entry is approval-gated, including plain `npm run release`.
`npm run dist` and `npm run dist:store` use that same entry. Do not invoke low-level
packaging directly. Explicit full candidate (NSIS EXE then MSIX):

```powershell
Set-Location C:\git\ai-karaoke-studio
npm run release -- --approval=.squad\approvals\<fresh-approval>.json --target=full
```

EXE-only candidate:

```powershell
npm run release -- --approval=.squad\approvals\<fresh-exe-approval>.json --target=exe
```

Both commands require fresh approval of an already versioned source commit, using
the target-specific schema/version fields in section 1. Unknown flags, and any
mix of version mutation with `--approval`, `--target`, `--build`, `--zip`, `--install`, or
`--dry-run` fail before any write. Target accepts only `full` or `exe`, once, with
explicit approval. Omitting target uses the committed approval's bound target;
approvals without target remain full-only and must use schema 3 for fresh packaging.
An EXE-only envelope explicitly binds `target: "exe"` and its null version field.
Packaging with `--zip` rejects.
`--install` always fails closed: no directory switch isolates the per-user registry.
Candidates stay at `qa\.release-staging-<token>\`; exit 9 is candidate completion,
not release APPROVE, final promotion, or publication.

For actual packaging on disposable Windows, dispatch the tracked
`.github\workflows\windows-exe-candidate.yml` with `approval_commit`,
`approval_path`, and `target: full` (or explicit `exe`). Its executing workflow
blob must match the approved target's workflow blob. The hosted Windows runner
uses the canonical command and revalidates exact candidate bytes, ASAR and MSIX
structure before retaining the complete candidate and raw EXE observations for
seven days. No ignored local QA helper is required. Full runtime observation uses
the tracked production MSIX measurement utility; Tank's independent installed
acceptance remains a separate hard gate.

The full artifacts are `Karaoke Studio-Setup-<version>.exe` and
`Karaoke Studio-Setup-<version>.msix`. The pinned electron-builder 26.15.3 target
is still named `appx`: its literal `build.appx.artifactName` is
`${productName}-Setup-${version}.msix`, passed directly to Microsoft
MakeAppx `pack /f <mapping> /p <output>.msix`. This is actual packaging, not an
APPX rename or a nonexistent `--win msix` target. Only that target receives
`--config.toolsets.winCodeSign 1.1.0`, selecting the checksum-pinned Windows SDK
10.0.26100.0 kit in the owned isolated builder cache. Keep semantic validation
enabled, the standard manifest, and `build.appx.minVersion: "10.0.17763.0"`.
Do not substitute a system/PATH SDK or inherited tool override. NSIS packaging and
the website's EXE delivery path remain unchanged.

Configure existing `build.appx.identityName` and `build.appx.publisher` from the exact
reserved Partner Center values; keep the approved application/display metadata and
only `runFullTrust` and `microphone` capabilities. Historical `KaraokeStudio` and a
missing publisher (builder fallback `CN=ms`) block full packaging. Do not invent
identity values or treat branding as proof of Partner Center association.

The user has authorized version `1.0.0`, identity
`SteDeveloper.KaraokeStudiofrommp3`, publisher
`CN=41A33F4A-C0EF-4249-830F-F0F0A7EE9122`, and publisher display
`SteDeveloper`. Preserve product display `Karaoke Studio` and EXE ARP branding.
Configuration is not certification.

Reviewed opt-in `karaokeRelease.msixSigning:
"disposable-development-self-signed"` signs the actual MSIX **before** hashing/
provenance using the inventoried x64 SignTool from the same pinned SDK archive.
It requires the authorized disposable hosted runner, creates a matching
nonexportable short-lived certificate, and trusts only its public certificate on
that VM. Provenance binds signer identity, certificate/public hash, mode and the
final signed artifact hash/size. Original EXE signing is unchanged.
No private key export or upload is permitted. Runtime installs exactly these
candidate bytes, and cleanup removes the exact cert/trust/key. Final accepted
MSIX stays development-signed, not publicly trusted; Store publishing re-signing
and certification remain separate. Do not mutate a candidate after provenance or
accept different test-copy hashes under the exact-artifact contract.

After actual independent installed acceptance is committed in the required dedicated
attestation child commit, the public entry can finalize and publish those exact bytes:

```powershell
npm run release -- --finalize=qa\.release-staging-<token> --acceptance=.squad/agents/tank/<attestation>.json
```

For artifact delivery without website publication, append `--artifacts-only`
to that explicit finalization command. It requires the same committed Tank
installed acceptance and exact raw evidence, promotes to `release\<version>\`,
reverifies the final, and prints exact package sizes/hashes. It never publishes,
signs, installs, or submits to the Store. This flag is refused without explicit
`--finalize` plus `--acceptance`; it cannot turn candidates into final delivery.

Finalization reuses every existing source, artifact and attestation verifier, preserves
the candidate, and promotes a separate owned copy only after acceptance validates.
Missing disposable Windows/runtime evidence remains a hard block. Plain
`npm run release` can retry publication of that accepted final without rebuilding.
Website publication requires GitHub Actions Pages mode and reviewed source/approval/
acceptance commits pushed to main. It uploads exact verified immutable GitHub Release
asset bytes, atomically advances the small downloads registry/landing/latest files,
dispatches the existing Pages workflow, and requires deployed page/metadata and direct
installer SHA256/size verification before exit 0. Old URL pins are preserved; same-version
replacement, downgrade, concurrent main update and hosting-capacity overflow reject.
Completion also synchronizes the physical local `docs\downloads\Karaoke.Studio-Setup.exe`
from the accepted local artifact, with matching generated local landing/registry/latest
metadata. No extra versioned local distribution copy is created. Copy/hash failures
preserve old local bytes; metadata replacement failures roll back. A remote-published /
local-sync-failed result is a release failure, not exit 0. Exact accepted generated
metadata alone may remain unstaged for a release-only retry; staged or unrelated edits
still block, and all canonical source/acceptance verification remains mandatory.
`docs\` is the static root of `https://steveqiu.github.io/ai-karaoke-studio/`;
do not include `docs` in public URL paths. With the registry's immutable
`versionedFrom` cutoff, human links and `latest.json` resolve to
`downloads/v<version>/Karaoke.Studio-Setup-<version>.exe`. The public plain latest
alias is retired; the physical local plain EXE remains. The Pages build materializes
each distinct versioned installer once, preserving prior explicit destinations and
every version at or after the cutoff. Upstream GitHub release URLs are fetch sources,
not submitted Store URLs, because they redirect. Store URLs must start with
`https://steveqiu.github.io/ai-karaoke-studio/downloads/`.
Capacity checks count retained distinct files and actual static assets; overflow
must fail rather than removing old URLs or claiming successful publication.
Use `node scripts\prepare-pages.mjs --sync-local-installer` to atomically materialize the
verified published installer in ignored `docs\downloads\Karaoke.Studio-Setup.exe`.
Local `npm run web` streams
the current published pin from the project's trusted Pages origin when the alias is
absent locally; it must never substitute an unaccepted candidate.
No signing or Store submission is implied. See README for credentials and retry details.
Website delivery remains EXE-only; do not add an unsigned MSIX public-download or
sideload-installability claim. MSIX submission stays blocked until the reserved
Partner Center identity replaces placeholders, a fresh correctly identified package
has independent acceptance, and the applicable listing/certification checks pass.
Microsoft signs/re-signs MSIX during Store publishing after certification; purchasing
a CA certificate is not required for that route. Unsigned upload candidates are not
signed/sideload-ready distributions or Store certification. Distribution outside the
Store still requires appropriate package signing. Assess EXE/MSI submission
against its own signing, installer, delivery, and listing requirements rather than
treating MSIX identity fields as an EXE registration check: the Store does not re-sign
EXE/MSI installers, which retain their trusted-signature requirements.
See [Microsoft MakeAppx](https://learn.microsoft.com/en-us/windows/msix/package/create-app-package-with-makeappx-tool)
and [MSIX package/signing requirements](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements).

The public entry must delegate packaging to the canonical deploy workflow with the same
approval path. It must not reimplement a second packager and must not import a capability
issuer. Direct invocation of `scripts\release.mjs` is forbidden and is rejected before
work with `Low-level packaging is internal` unless that deploy entry has issued a
one-use 256-bit capability. Issuance exists only inside the canonical deploy entry point and verifies
the current OS process image, immutable command line, script realpath, and creation
identity; importing the module or mutating JavaScript argv/environment cannot mint.
The capability is bound to the active release lock and matching random one-use token,
deploy/child PID start identities, canonical command lines/images, actual OS parent
relation, approval HEAD, target source, version, selected target, `package-candidate` operation,
and a short expiry. The
consumer revalidates all bindings, atomically consumes the capability, and clears its
handoff environment. Missing, wrong, stale, replayed, or concurrently reused tokens fail.
The workflow exclusively locks release production, preserves existing `release`, and
materializes the exact approved target commit from Git object bytes into an owned
`qa\.release-source-*` directory without checkout filters. All committed inputs are made
read-only. Run a fresh lockfile-exact `npm ci` inside that directory with an empty staged
home, explicit empty npm config files, a staged npm/Electron/electron-builder cache, a
single validated HTTPS lockfile registry origin, and a minimal environment that does not
inherit `NODE_PATH`, npm prefix/config, workspace, proxy, or credential variables. Never
link, junction, copy-on-write reference, or otherwise resolve through live
`node_modules`.

Reject dependency reparse points, symlinks, hardlinks, non-regular files, path escapes,
or missing lockfile integrity/version metadata. Record the complete file/size/mode/hash
inventory. Resolve and hash TypeScript, Vite, ASAR, and electron-builder only beneath
the staged dependency root, then ACL-lock dependencies read/execute-only before any
build. Prime required Electron/builder caches only into the owned stage using
non-promotable output, verify and ACL-lock that cache read/execute-only on Windows
(read-only modes elsewhere), delete priming output, and perform the final build/package.
Use Vite's runner config loader so it never writes `.vite-temp` under the locked
dependency tree. Reverify both inventories before artifact promotion.

TypeScript, Vite, Electron compilation, and electron-builder run with the canonical
staging root as their working directory. The live worktree is never a compiler,
packager, module-resolution, package-binary, or cache input.
Canonical files, paths, types, hashes, and aggregate are verified before and after build
and packaging; any staging mutation rejects before promotion, and the owned source stage
is specifically cleaned in `finally`. The workflow verifies default-disabled
automation, builds NSIS (then MSIX through the `appx` target for full) from the same final build with
`--publish never`, checks staging Demucs, and writes candidate provenance and hashes.
All fresh builds, priming, extraction, fixtures, and evidence remain under root `qa`
with ignore/untracked preflight. It never runs an installer/uninstaller.

At every phase boundary—source materialization, dependency installation, cache priming,
compile, NSIS package, MSIX package, verification, and promotion—verify the bytes
actually consumed by the next command, not merely the live worktree or a before/after
proxy. Recheck canonical path, regular-file type, exact case, containment, reparse/
symlink status, detectable hardlink identity, file inventory, and aggregate hashes.
Any mismatch or unverifiable representation fails closed while leaving existing
`release`, ZIP, installation, and user data untouched.

This is a local workflow-integrity boundary, not protection from malicious code running
as the same OS user. Such code can rewrite repository configuration, implementation,
process state, or Git history. Protect the workstation/account and independently verify
the reviewed commit when that attacker model matters.

## 4. Required Package Checks

Candidate provenance is at `qa\.release-staging-<token>\provenance.json`.
Require `verdict: CANDIDATE`, `publishable: false`, selected `target`, and
strict-native provenance `schemaVersion: 2` (Store-functional uses 3) with `storePackageFormat: "msix"` for full or
`null` for EXE-only. Unversioned provenance means historical APPX/full or EXE-only,
never MSIX. Unknown schema/format combinations and approval/provenance/artifact-format
mismatches fail closed. Require
`installerAcceptance` recording `status: unexecuted` with false silentInstall,
renderedUi, arp, and uninstall checks. Static/staging runtime checks are not installed
acceptance. The following structural gates apply to the selected targets:

- The expected package version and source approval.
- The approval path/hash and all approval gates passed.
- One final build; builder-target order `nsis`, then `appx` producing MSIX for full;
  EXE-only order `nsis`. Provenance `targetsBuiltSequentially` records those builder
  target names, not an invented `msix` builder target.
- Zero canonical-stage and live-source `missing`, `extra`, and `mismatched` entries.
- Canonical staging commit/hash/file count match the approved target source; the full
  staged Git-tree aggregate is recorded and cleanup is asserted.
- Dependency mode is `fresh-lockfile-npm-ci-isolated-read-only`; provenance records
  package/lock hashes, npm and Node versions/hashes, registry origin, complete dependency
  and cache counts/aggregates, staged tool paths/hashes, ACL/read-only protection, and a
  successful post-package inventory check.
- Main `dist-electron/main.js`, preload `dist-electron/preload.cjs`, automation
  `dist-electron/automation.js`, and every renderer output match in NSIS staging, MSIX
  staging, and MSIX payload ASARs when full; NSIS staging only when EXE-only.
- Automation is disabled by default and enabled only by
  `--enable-private-automation`.
- NSIS ASAR is readable and staged Demucs passes; full additionally requires MSIX ZIP,
  ASAR and extracted/staged Demucs checks. Installed acceptance is independent.
- The fail-closed package secret scan reports `verdict: APPROVE`, zero findings, and
  covers the complete NSIS staging tree, MSIX staging tree, extracted MSIX payload,
  each packed ASAR listing/content, and every `app.asar.unpacked` directory.
- For full, actual MSIX identity name, publisher, application ID, executable, x64 architecture, and
  `MAJOR.MINOR.PATCH.0` version match package metadata.
- For full, StoreLogo, Square150x150Logo, Square44x44Logo, and Wide310x150Logo exist.
- Full verification also checks manifest namespace, display metadata, desktop target,
  minimum Windows version, exact required capabilities, content types, every mapped
  64-KiB SHA-256 payload block, and block-map coverage. Malformed/duplicate entries,
  tampering, or identity/version/architecture mismatches reject.
- New full provenance records `verification.msixManifest`, `msixProducer`,
  `archiveReadability.msixZip` / `msixAsar`, and MSIX staging/extracted runtime
  results. The producer binds MakeAppx, builder target `appx`, toolset `1.1.0`,
  the reviewed SDK archive checksum, and resolved isolated x64 tool path/size/hash.
  Both the pinned archive and producer must exist in the inventoried cache; a legacy
  NSIS SDK copy cannot substitute for the modern MSIX producer.

Final verification/promotion requires `APPROVE`, `publishable: true`, and
`installerAcceptance: { status: "passed", path, sha256 }`. The referenced new
canonical committed Tank process attestation (never runtime QA) must be in a dedicated
attestation-only child commit of the source-approval commit, with independent Tank
author, allowed committer and unique
exact reviewer trailers. Strict-native schema version 1 (Store-functional 2), kind
`karaoke-installer-acceptance-attestation`, binds reviewer/role, APPROVE/passed,
packageVersion, target, sourceCommit, sourceApprovalCommit, sourceApprovalSha256,
and fresh createdAt after packaging and not before the runtime report. Its `artifacts`
array contains every verified candidate's exact `{ name, sha256, bytes }`, sorted
by name (EXE plus MSIX for new full releases). Its `evidence: { path, sha256, bytes }` binds the
exact raw runtime report in ignored/untracked root `qa/`. Check canonical physical
case, regular file, containment, no reparse/symlink/hardlink, and committed safe
Git attributes with no local override; hash raw bytes without normalization.
Missing, mutated, stale, tracked, or unsafe runtime evidence rejects even with a
valid committed attestation. Do not commit runtime reports/screenshots/fixtures.
Runtime report kind `karaoke-installer-acceptance` still binds reviewer/role,
APPROVE/passed, packageVersion, target, sourceCommit, sourceApprovalSha256, exact
installerSha256/installerBytes, createdAt after packaging (fresh within seven days),
environment `{ kind: "disposable-windows", isolatedFromLiveAccount: true }`, and
passed checks `silentInstall`, `renderedUi`, `arp`, `uninstall`. Approval validation,
exact artifact hashes, stage ASAR, and target checks are still required.
For MSIX full releases, the raw report additionally binds exact `msixSha256` and
`msixBytes`, with passed `checks.msixInstall`, `checks.msixRenderedUi`,
`checks.msixOffline`, `checks.msixRestartPersistence`, `checks.msixUninstall`,
`checks.exeMsixCoexistence`, `checks.separateDataLocations`, and
`checks.msixIsolationCleanup`. The committed
strict-native attestation remains schema 1 with its exact artifact inventory; it is not the
schema-3 source-approval envelope. Historical APPX/EXE acceptance is not new MSIX
acceptance. EXE and MSIX are separate installations/data locations, not an automatic
upgrade or data migration; prove coexistence and separation on fresh disposable
Windows before distribution. Do not fabricate records or install an unsigned MSIX
on this shared workstation to fill missing acceptance.
Packaging does not synthesize this report or finalize candidates. The candidate
workflow provides raw disposable-Windows EXE and MSIX observations, not Tank
acceptance. MSIX measurements cover exact installed payload, real package-identity
activation, screenshots/DOM, firewall-measured offline installation, restart,
coexistence, separate isolated profiles and uninstall. Development-signed
acceptance additionally declares `msixSigningMode` and passed
`checks.developmentCertificateCleanup`; all original exact-artifact checks remain.
The scoped offline measurement must additionally pass `checks.msixIsolationCleanup`.
It blocks the exact native Appx host, deployment-service program/service pairs,
candidate and installed executable inventory, and derived package SID, never the
runner or a blanket outbound policy. Native-host and actual package network probes
require positive controls and explicit firewall-denial results, with effective-filter
readback and concurrent GitHub API/runner TLS transport observations. A separately
scheduled SYSTEM watchdog restores only owned rules and original profile enable
settings on stop, parent exit, failure or timeout. Its restoration receipt is mandatory.
Deployment services are verified by effective filters, not injected traffic;
GitHub API requests plus established runner TLS connections are transport evidence,
not captured heartbeat packets. The installed app's bounded online positive-control
window occurs only after the offline install and is not counted as offline runtime.
It uses a separate profile; the first offline activation must start with an empty
runtime profile, never caches/settings primed by the online control.
After the offline restart, before marking offline measured, repeat the actual
packaged-app CDP probe (`success: false`, `netError: -138`) and exact native
Windows PowerShell 5.1 installation-host TCP probe (`connected: false`,
`socketError: "AccessDenied"`, `nativeErrorCode: 10013`). Retain these final
observations in `observations.msix.observations.offline.finalDenial` of Tank's raw
acceptance report, including probe times, restarted process identity, exact artifact/
source binding and unchanged pre/post filters matching the first offline activation.
Filter readback alone cannot prove the restarted process is denied. Finalization
rejects missing, stale, successful, generic-failure or wrongly bound final results.
Missing probes, changed targets, watchdog errors/timeouts, stale control-plane
observations or absent restoration evidence fail closed. Tank must independently
review actual disposable-runner evidence; local mocks are not runtime acceptance.
Without validated disposable Windows acceptance,
stop at candidate; final promotion and publication stay blocked. Require
rendered guest UI proof, exact candidate hashes, all installed checks, and Tank's
independent attestation; a headless launch or successful job alone is insufficient.

Then independently recompute candidate hashes (MSIX only for full):

```powershell
Get-FileHash "qa\.release-staging-<token>\Karaoke Studio-Setup-<version>.exe" -Algorithm SHA256
Get-FileHash "qa\.release-staging-<token>\Karaoke Studio-Setup-<version>.msix" -Algorithm SHA256
Get-AuthenticodeSignature "qa\.release-staging-<token>\Karaoke Studio-Setup-<version>.exe"
Get-AuthenticodeSignature "qa\.release-staging-<token>\Karaoke Studio-Setup-<version>.msix"
```

Both hashes must exactly match that candidate's `SHA256SUMS.txt` and provenance
(after final promotion, `release\<version>\SHA256SUMS.txt`). Record actual signing
status separately. Unsigned MSIX may be a credentials-free Store upload candidate,
not a signed/sideload-ready distribution; unsigned EXE is not Store EXE/MSI-ready.
Never claim the Store signs the EXE. `Identity Publisher='CN=ms'`, missing publisher,
or any identity not matching the app's reserved Partner Center identity is a full-packaging/submission
blocker requiring association/configuration and a fresh full release.

Package ignore rules are not a security boundary: Git ignores do not control
electron-builder's production dependency traversal, and broad `asarUnpack` patterns can
copy every file in a dependency. Keep secret/development exclusions in `build.files`,
and never weaken or bypass `scripts\package-secret-scan.mjs`. The scan must reject
`.env`/`.env.*`, credential/token files, private keys, certificates, signing stores,
developer credential directories, and high-confidence credential material. Safe
environment examples may be admitted only through an explicit reviewed allowlist.
Findings and release output may contain only the package-relative path and SHA-256,
never matched values or surrounding content.

### Forward Store-functional acceptance (not a historical waiver)

Follow `.squad\decisions\store-functional-acceptance-contract-v1.json`, the user's
explicit forward authorization. The old
`.squad\agents\tank\owned-temp-baseline-contract-decision-20261209.json` still
controls unchanged `strict-native-v1`; historical UNKNOWNs and failed evidence
remain failures, not retroactively accepted. Preserve all author lockouts.
Only a new canonical registered Tank source approval can select
`store-functional-v1`. Schema 4 adds mandatory `acceptanceProfile` and explicit
`target:"full"` to schema-3 source-approval semantics; package 1.0.0,
MSIX 1.0.0.0, desktop productName and Store displayName `Karaoke Studio from mp3`
remain unchanged. This design authorization itself is not that source approval.

| Consumer | Strict historical interpretation | Explicit Store-functional |
|---|---|---|
| Source approval | 2/3, no profile | 4, profile, full |
| Provenance / capability | 2 (historical provenance absent) / 2 | 3 / 3, profile |
| Native DTO / outer and MSIX observations | Legacy / 1 | 2, profile, run ID/attempt |
| Independent report / committed attestation | Legacy/1 / 1 | 2 / 2, profile, run ID/attempt |

All records agree with canonical source approval. No CLI/environment override,
report-selected weaker reader, strict-failure retry or mixed-generation promotion.
Historical absence means strict only. Preserve every authority, canonical
commit/tree, source/run, exact artifact/byte/hash, freshness, one-use capability,
package/signature-integrity, cleanup and final verification gate.

The new collector separately measures `lifecycleStatus`, `lifecycleErrors` and
typed `failureReasons`. `complete` still means strict classification completion;
incomplete classification never becomes strict `result`. Only separately
validated new-profile `lifecycleResult` may proceed with truthful unresolved
UNKNOWN rows and **classification NOT VERIFIED**. Exact accounting requires
`unknownFileTypes = resolvedUnknownFileTypes + unresolvedUnknownFileTypes` and
unchanged resolved-subtype totals. Retain every raw query failure; DeviceApi
names, object equality, error codes, zeros and preexistence resolve nothing.
Both routes reject malformed rows, omitted UNKNOWNs, duplication/unreadable
known-disk failures, incomplete scans, unsafe/pending queries, transport errors
and failed rechecks. The Store route must agree between the independent typed
PowerShell reader in `scripts\store-lifecycle-validation.ps1` and the JavaScript
reader in `scripts\release-native-evidence.mjs`; invoking JavaScript twice is not
independence. The capture CLI is a separate entry, never a verifier dependency.
Preserve positive file census/full native identities and
metadata, held process/parent/TEMP/TMP, immutable baseline, fresh package-process
matching stream handle/content/EOF/hash/close/delta removal and teardown.
After actual exact-root/every witnessed-child exit require the bound real final
native `files=[]`, without baseline subtraction/deletion.
`wholeTreeExitVerified:false` stays false; no exhaustive compiler/tree proof.

Schema-2 acceptance preserves all old checks and requires passed `exeOffline`,
`exeRestartPersistence`, `exeProductFunctional`, `msixProductFunctional`,
`exeMicrophoneMonitor` and `msixMicrophoneMonitor`. The exact `checkEvidence`
map has those six keys, each a safe root-qa `{path,bytes,sha256}` reference.
`scripts\release-functional-evidence.mjs` is the production case validator/writer:

- Raw check receipts: schema 1, kind `karaoke-installed-functional-check`,
  measured status, exact check/package/target/version/source/source-approval/run/
  artifact/environment binding, `execution:"installed-real-package"`, interval
  and the exact required `{id,raw}` cases.
- Each referenced raw case: schema 1, kind
  `karaoke-installed-case-observation`, same binding, `caseId`, measured status,
  actual typed observations, empty errors, and complete raw resource references
  with distinct roles. Resources/models/media are fully read and hashed using
  the same safe ignored/untracked evidence boundary as the report.
- Automated cases bind the actual executable/hash/arguments/exit and original
  stdout/stderr transport receipts. Manual cases identify their observer and
  raw observation resource, and must not invent a command/exit.
- Product cases cover rendered import, playback, export, real model-bound
  separation/transcription/timed lyrics, failure recovery and cancellation;
  MSIX functional receipts additionally bind restart persistence.
  Restart requires distinct exact lifetimes, actual exit, rendered before/after,
  and `settingBefore` / `settingAfter` observations of nondefault French
  `uiLocale` (default English). Before restart, select French through the actual
  rendered View / Interface language menu. Observe the effective value through
  the existing preload `getSettings()` interface **and** renderer
  `document.documentElement.lang` before and after restart, without reapplying
  the setting after restart. Bind each observation's process PID/creation ticks,
  start/readback times, actual old-process exit time and new-process start time
  to the case interval. Settings hashes and sentinel retention are supplemental,
  never substitutes for application restoration.
  EXE offline requires actual
  pre-install denial, positive control, unchanged target filters, control-plane
  reachability and restoration; online install followed by MSIX isolation fails.
  Provenance `verification.installedImages.exe/msix` binds each packaged image's
  relative path, complete bytes and SHA-256 independently of functional receipts.
  The EXE runtime's `observations.installedImage` binds native installed-path/
  bytes/hash readback to that identity and its separately verified `payload`
  inventory. `observations.processLifetimes` records exact native PID/creation
  ticks, image path/hash and `observedFrom` / `observedThrough` coverage.
  Both positive and denied probes must bind that installed image and the same
  retained exact lifetime, wholly inside the actual case and native lifetime
  interval; preinstall probes instead bind the exact installer command/hash.
  `targetProgramSha256`, `filtersBeforeAt` and `filtersAfterAt` bind effective
  target-program filters around the denied probe. For `offlinePlayback` and
  `offlineFailureRecovery`, these filters must also enclose the **entire actual
  functional operation**, not merely an adjacent network test.
  Both cases require `actual.operation` with exactly `startedAt`, `completedAt`
  and `phases`, measured from the real operation rather than inferred from the
  case wrapper or probes. Playback has exactly one `playback` phase; failure
  recovery has ordered, nonoverlapping `failure` and `recovery` phases.
  Each phase has exactly `phase`, `startedAt`, `completedAt`, `process`,
  `denialProbe` and `outcome`. The process is exactly
  `{pid,startTicks,program,programSha256}`, matching the independently verified
  installed image and a native lifetime covering that phase and its denied probe.
  Each denied probe binds that same process/image, reports
  `connected:false`, `nativeErrorCode:10013`, `socketError:"AccessDenied"`,
  and completes after effective-filter readback but before its phase starts.
  The first phase uses the case's exact `isolation.negative` probe and the
  positive control's lifetime; the positive control precedes intervention.
  Subsequent phases may use a newly measured native process lifetime and fresh
  denied probe after restart; never fabricate one lifetime spanning the case.
  The operation boundaries equal the first/last phase boundaries. All phases
  and the whole operation lie within the actual case and after effective denial,
  ending before unchanged-filter readback and restoration. Playback `outcome`
  exactly binds `rendered`, `started`, `ended`, `elapsedMs`, `framesRendered`,
  `sampleRate` and `channels` to the corresponding actual measurements.
  Failure `outcome` binds `invalidInputRejected` and `failedJobReported`;
  recovery `outcome` binds `appResponsiveAfter`. Boolean/string operation
  substitutes, absent phases, detached outcomes and missing native coverage
  refuse in both the production reader and writer. No new Store receipt is
  issued or approved by documenting this requirement.
  Missing native image/lifetime observations refuse acceptance; a receipt
  cannot choose an unrelated target.
  Microphone cases accept physical endpoints, or preinstalled signed OS-backed
  virtual capture **and** render endpoints under the original Tank product plan.
  Virtual endpoints prove real graph/OS permission behavior, **not physical
  acoustic quality**. Mocked getUserMedia, Chromium fake devices, emulated or
  unknown kinds are not Windows endpoint proof. `deviceKind:"physical"` retains
  its existing behavior; `deviceKind:"virtual"` requires the following additional
  fully read/hash-bound raw evidence in both monitor and recovery receipts:
  - `device-observations`: schema 1, kind `karaoke-windows-audio-endpoints`,
    `api:"IMMDeviceEnumerator"`, numeric `hresult:0`,
    `acousticQuality:"not-assessed"`, measured start/end inside the actual case,
    and exactly one active (`state:1`, `hresult:0`) capture and render endpoint.
    Each endpoint has `flow`, opaque `id`, `deviceInstanceId`, `association` and
    `driver`; do not capture friendly names, private audio or device-owner data.
  - Every endpoint/trust observation carries an exact `binding` of the case's
    `acceptanceProfile`, `check`, `caseId`, `package`, `target`, `packageVersion`,
    `sourceCommit`, `sourceApprovalCommit`, `sourceApprovalSha256`, `runId`,
    `runAttempt`, `artifact`, `environment`, `startedAt` and `completedAt`.
    No case-, report- or device-selected weaker profile is introduced.
  - Association records actual `CM_Get_Parent`, numeric `configRet:0`, and a
    `deviceInstances` chain from the endpoint's PnP instance to the driver's.
    Driver fields are `instanceId`, `provider`, `version`, `service`,
    `installDateApi:"SetupDiGetDevicePropertyW(DEVPKEY_Device_FirstInstallDate)"`,
    `installedAt` no later than native runtime start, absolute `.sys` `binaryPath`,
    and `binaryRole` / `trustRole` of `capture-driver` / `capture-driver-trust`
    (or corresponding `render-` roles). Complete PE driver bytes are resources,
    not just inventory hashes or an unchecked `signed` flag.
  - Each driver-trust resource: schema 1,
    kind `karaoke-windows-driver-trust`, measured case-bound interval,
    `api:"WinVerifyTrust"`, `action:"WINTRUST_ACTION_GENERIC_VERIFY_V2"`,
    numeric `nativeStatus:0`, matching `endpointId` and driver `deviceInstanceId`,
    and exact `file:{path,bytes,sha256}` binding to those driver bytes.
    `signatureType:"embedded"` requires null `catalog` / `catalogMemberStatus`;
    `"catalog"` requires a complete `capture-driver-catalog` / `render-driver-catalog`
    resource, numeric `catalogMemberStatus:0`, and
    `catalog:{bytes,sha256,memberSha256}` binding that catalog to the driver.
  - Trust `chain` records
    `api:"CertGetCertificateChain+CertVerifyCertificateChainPolicy"`,
    `policy:"CERT_CHAIN_POLICY_AUTHENTICODE"`, numeric zero `errorStatus`,
    `policyError` and `revocationError`, `revocation:"checked"`,
    code-signing `usageOid:"1.3.6.1.5.5.7.3.3"`, and one-to-eight distinct
    `certificateRoles` in leaf-to-root order. Complete X.509 certificate resources
    must parse, be valid at their native effective verification times and verify
    through the self-signed root. `signerCertificateSha256` binds the leaf bytes;
    `trustedRoot:{location:"LocalMachine",store:"Root",certificateSha256}` binds
    the actual Windows trusted-root observation, not an arbitrary supplied CA.
  - Driver time-policy evidence is mandatory, including for currently valid
    signatures. `policy` records `returnType:"LONG"`, actual DWORD
    `dwProvFlags`, `fdwRevocationChecks:1`, `dwStateAction:1`,
    `dwUnionChoice:1` (embedded) or `2` (catalog),
    `signatureSettingsFlags:1` (actual `WINTRUST_SIGNATURE_SETTINGS.dwFlags`,
    `WSS_VERIFY_SPECIFIC`), and matching DWORD `dwIndex` /
    `dwVerifiedSigIndex`. Only actual `WinVerifyTrust` LONG zero is success.
    Provider flags must request chain or chain-excluding-root revocation;
    disabling usage/revocation, end-only, hash-only and legacy IE policy refuse.
    Do not substitute generic HRESULT success, a signed boolean or file mtime.
  - `provider` records
    `api:"WTHelperProvDataFromStateData+WTHelperGetProvSignerFromChain"`,
    `dwError:0`, `signerIndex:0`, `fCounterSigner:false`,
    `signatureIndex` matching the verified index,
    `subject:{bytes,sha256}` for the complete driver (embedded) or actual signed
    catalog, and native `sftVerifyAsOf`. Every new FILETIME field is the raw
    `{lowDateTime,highDateTime}` pair of unsigned DWORDs, not an asserted ISO
    signing date. `selectedSignature` records
    `api:"CryptMsgGetParam(CMSG_ENCODED_SIGNER)"`, `certificateTableIndex`
    (null for catalog), `nestedSignaturePath` (array of nested-signature
    attribute value indexes), `signerInfoIndex`, `contentInfoSha256`,
    `signerInfoSha256`, `signatureSha256` (encrypted digest bytes), and
    `signerCertificateSha256`. These must describe the exact provider-selected
    CMS signer, not a different signature in the same file. The reader extracts
    CMS from the PE security directory / selected WIN_CERTIFICATE or the complete
    signed catalog, follows the nested-signature path, recomputes these hashes,
    and matches SignerInfo issuer/serial to the supplied leaf certificate.
    Embedded entries permit at most seven zero alignment bytes within an
    eight-byte-aligned `dwLength`; nonalignment trailing content refuses.
    Provider `signatureSha256` is independently captured from the actual
    `psSigner.EncryptedHash`, and `signerCertificateSha256` from its actual
    provider certificate; both must match the selected CMS fields. SignerInfo
    hashes refer to encoded DER bytes, never pointer-bearing C structures.
    Certificate resources are complete raw DER, not transformed PEM copies.
    The catalog member hash/native membership gate still binds actual driver
    bytes; a timestamp for another catalog/member cannot be substituted.
  - Both driver and timestamp `chain` records additionally require actual
    `dwFlags`, `pTime`, `currentTime`, `revocationCheckedAt` and
    `trustStoreCheckedAt`. The last four are raw FILETIMEs. `pTime` equals the
    corresponding provider effective time; the other three fall inside the
    trust observation. Chain flags must enable chain or chain-excluding-root
    revocation and must not enable peer trust. Certificate dates are evaluated
    at `pTime`, except that `CERT_CHAIN_TIMESTAMP_TIME` (`0x200`) uses
    `currentTime` for CA/root certificates, per Windows semantics. Current root
    trust and current revocation checks remain mandatory, not historical
    snapshots. Timestamp chains use `CERT_CHAIN_POLICY_AUTHENTICODE_TS` and
    time-stamping `usageOid:"1.3.6.1.5.5.7.3.8"`; driver chains retain the
    Authenticode/code-signing policy above.
  - `timestamp:null` requires effective verification during the observation.
    Otherwise `timestamp` requires `kind:"authenticode-countersignature"` or
    `"rfc3161"`, DWORD `attributeValueIndex` / `counterSignerIndex`,
    `tokenSha256`, raw FILETIME `authenticatedAt`, `signerCertificateSha256`,
    and its complete native `chain`. The token is extracted from that selected
    signer's unsigned countersignature or Microsoft RFC3161 attribute, not
    supplied separately. Authenticated signingTime (legacy) or TSTInfo genTime
    (RFC3161) must equal both native effective times, precede measurement, and
    fall in the signer's effective certificate validity. The reader verifies
    the TSA authenticated-attribute signature and message digest using its
    bound certificate; legacy countersignatures digest the exact selected
    primary signature, while RFC3161 additionally checks its TSTInfo imprint
    against that signature. A naked timestamp, foreign token, altered signing
    time, invalid signature, untrusted TSA or unchecked revocation refuses.
    `timestamp.native` records `api:"WTHelperGetProvSignerFromChain"`,
    `fCounterSigner:true`, matching `signerIndex`, `counterSignerIndex`,
    `timestampKind`, `attributeValueIndex`, `tokenSha256`,
    `parentSignatureSha256`, `parentSignerInfoSha256`, `signerInfoSha256`,
    `signerCertificateSha256`, actual `signatureSha256` from
    `psSigner.EncryptedHash`, `dwError:0`, `dwSignerType:16`
    (`SGNR_TYPE_TIMESTAMP`), and
    `sftVerifyAsOf`. Native indexes and hashes bind that provider countersigner,
    not another token/countersignature.
    The bounded DER reader supports issuer/serial CMS signers and RSA PKCS#1
    or ECDSA timestamp signatures with SHA-1/256/384/512 as applicable; unknown,
    malformed, unsupported or ambiguous encodings fail closed, never become a
    weaker evidence profile. Native Windows policy must still accept the
    selected signature and algorithm.
  - Absent `WTD_LIFETIME_SIGNING_FLAG` (`0x800`), an authenticated timestamp may
    legitimately establish historical effective validity even when the driver
    signer has expired today. Do not claim that signer is unexpired today.
    When the flag is set, the driver leaf must additionally remain valid
    throughout measurement; a timestamp cannot rescue its expired lifetime.
    See Microsoft's [WINTRUST_DATA](https://learn.microsoft.com/en-us/windows/win32/api/wintrust/ns-wintrust-wintrust_data)
    and [CertGetCertificateChain](https://learn.microsoft.com/en-us/windows/win32/api/wincrypt/nf-wincrypt-certgetcertificatechain)
    rules. These raw native fields require authentic collector/provider results;
    cryptographic source controls alone do not prove a trusted Windows driver.
  - `graph` records real `api:"WASAPI/IAudioClient"`, numeric `hresult:0`,
    measured interval inside device observation, exact
    `captureEndpointId` / `renderEndpointId`, installed `process` image/hash and
    native PID/creation lifetime coverage. `frames:{captured,monitored}` matches
    actual monitor totals, or `frames:{recovered}` matches recovery frames.
    Independently packaged/installed image readback supplies the expected process,
    including for MSIX; the raw receipt cannot choose another application.
  These are mandatory raw measurement fields, not a new collector or an issued
  acceptance receipt. The independent acceptor must inspect authentic native
  collection/OS trust results and referenced bytes; synthetic DTOs, a declared
  API name or successful source controls are not real endpoint/signature proof.
  The shared writer reads/hashes these resources before writing virtual cases.
  Missing real device/driver/trust measurements remain unexecuted, not passed.
  Both kinds retain at least 25 measured on/off
  cycles with exact frame totals, real nonzero input/output levels, permission/
  denial/disconnect recovery, reload/close cleanup and stopped tracks/closed
  contexts/released devices.
  Use only explicitly authorized nonprivate test signals; never capture user audio
  or identify a user's device. Synthetic/virtual controls are not installed cases.

The workflow collects supported automated EXE restart evidence, not the absent
real model/audio/microphone or pre-install EXE offline cases. Those remain
unexecuted and acceptance blocked until separately authorized independent raw
receipts exist. Workflow `observations-complete` concerns its supported measured
scope only, never full functional acceptance. Independent schema-2 reports bind
the original EXE/MSIX runtime observations as `observations.exe` /
`observations.msix`, plus all six receipts; committed attestation binds the raw
report bytes/hash and same run. Missing evidence is not a passed string.

WACK, actual current Partner Center identity/package-group/market inventory and
validation, listing/privacy/policy, EXE and bundled-PE trusted signing, Mouse
publication verification and Microsoft's certification remain separate
unverified/blocked gates. No route auto-passes them or authorizes a build/run.

## 5. Provenance Completeness

The tracked source set is the exact set produced by `scripts\release.mjs`: `electron`,
`src`, production/shared `scripts`, `build`, and the listed root metadata.
The before/after aggregate and every per-file SHA-256 must agree. Success requires zero
missing, extra, or mismatched tracked files. Count the entries and record the aggregate
SHA-256 in the release result.

Verify the approval report, screenshots, imported fixtures, and unrelated retained QA
inventory still have their pre-release hashes, sizes, and timestamps. Release output and
`dist`/`dist-electron` are expected mutations; imported sources and QA evidence are not.

## 6. Packaged QA Handoff

The candidate packaging phase proves package structure and staged Demucs; raw
installed lifecycle/UI measurements do not establish complete installed feature
acceptance. Hand the exact new EXE/MSIX hashes to QA for any required installed/package
feature suite. QA must use an isolated install/profile, confirm zero renderer errors and
default-off automation, and bind its report to these hashes. Do not substitute
source-built QA for packaged QA where the release plan requires installed behavior.

For processing recovery changes, the packaged gate must also run the reusable runtime
failure/restart harness against the exact candidate executable. The harness is local-only,
not shipped by Git or npm scripts; if unavailable, report the gate as unexecuted.
Follow root `AGENTS.md` artifact preflight before running:

```powershell
node qa\scripts\qa-processing-failure-runtime.mjs `
  "<installed-app>\Karaoke Studio.exe" `
  "C:\git\karaoke-player" `
  "qa\fixtures\media\qa-tone.mp3" `
  "qa\runs\<candidate-run>\processing-failure-runtime"
```

Require `APPROVE`, exactly 5/5 cases, and 90 assertions. The harness must launch with
both `--enable-private-automation` and `--enable-private-qa-hooks`, prove failure state
survives restart, retain usable sibling outputs, release the global scheduler slot, and
recover through the targeted component without repeating valid prerequisites. Separately
launch the packaged app with automation alone and require `qa-configure` to reject with
`Private QA hooks are not enabled.`; normal packaged launch must still expose no pipe.

## 7. Failure Diagnosis

| Failure | First action |
|---|---|
| Lock exists | Verify its PID; never delete a live lock |
| Approval rejected | Use the exact fresh canonical report; do not edit evidence |
| Build fails | Fix source/build error, rerun approval if behavior changed |
| Source comparison differs | Inspect listed missing/extra/mismatched files; reject artifacts |
| Main/preload/renderer stale | Confirm clean build outputs and ASAR paths |
| Staged Demucs fails | Inspect unpack rules and the candidate's root-qa runtime-evidence |
| MSIX unreadable/missing assets or invalid blocks | Repair approved builder/manifest/tool configuration; never rename APPX or skip validation |
| Manifest version differs | Synchronize package versions and bump monotonically |
| Publisher is `CN=ms` | Obtain Partner Center reserved identity; configure and rebuild |
| Full approval is schema 2 or MSIX major is zero | Obtain separately reviewed schema-3/versioned source approval; never reinterpret old evidence or auto-bump |
| Hash mismatch | Delete the entire release directory only by rerunning the official workflow |
| Package secret finding | Reject and replace all candidate artifacts; exclude at packaging scope, rotate/revoke any potentially live credential externally, then rerun the full workflow |
| Signature absent | Record unsigned status; never improvise credentials |

## 8. Packaged Microphone Monitor Gate

When a release includes live microphone monitoring, validate the exact installed NSIS
candidate with an isolated profile and safe low player volume:

- Run the deterministic microphone controller and permission suite; require 51/51.
- Capture a rendered screenshot from the installed executable and require zero renderer
  errors.
- If a default microphone is available, complete 25 on/off cycles and require every off
  transition to release the capture track and audio context. Also verify cleanup on
  reload and close.
- Exercise permission-denied and device-ended recovery. Bind simulation evidence to the
  packaged renderer/main hashes recorded by provenance.
- Confirm the packaged renderer uses only
  `getUserMedia` → `MediaStreamAudioSourceNode` → `GainNode` → destination and contains
  no recording, sample persistence, sample IPC, or network-output path.
- Confirm the permission handlers remain fail-closed and allow only trusted top-level
  audio requests from `karaoke://app`.
- Confirm MSIX declares `microphone` and `runFullTrust`, with no unrelated added
  capability.

Record only technical measurements and aggregate results. Never record device names or
captured/private audio. API latency remains an output estimate, not a physical
microphone-to-output round-trip claim.

## 9. Cleanup and Completion

The workflow removes its lock and owned source stage in `finally`, and removes owned
MSIX extraction. It never installs or uninstalls. If interrupted, remove only verified
stale release scratch after confirming no release PID is active. Never remove QA evidence.

Final completion requires the selected versioned artifacts, independent exact-hash
installed acceptance in disposable Windows, matching independent SHA-256 values,
fresh `SHA256SUMS.txt`, provenance with zero tracked differences, package/manifest/assets
checks, zero package-secret findings across every recorded scan scope, imported-source
and QA-evidence immutability, signing status recorded, Switch history updated, and a
decision inbox entry. State remaining external steps explicitly.
Do not claim Store submission occurred unless Partner Center actually accepted it.

Publication additionally requires Mouse's independent live-result verification using
`.copilot\skills\publication-verification\SKILL.md`: exact public installer HTTP 200
without redirects, complete accepted byte count/SHA-256, and matching live page,
metadata, and local EXE. A 404 is failure even if the deployment workflow succeeded.
Keep website publication and Microsoft Store readiness as separate verdicts; missing
or invalid signing/runtime evidence prevents a Store-ready claim.
