---
name: "full-windows-store-release"
description: "CANONICAL MANDATORY DEFAULT process for complete branded Windows NSIS and Microsoft Store APPX releases"
domain: "release"
confidence: "high"
source: "proven by the official 0.3.1 Windows release on 2026-09-18"
canonical: true
default_for:
  - "any user-facing change intended for distribution"
  - "update, release, package, ship, publish, or Store-submit requests"
  - "Windows NSIS or APPX artifact production"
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

Do not package until Tank has issued a fresh schema-2 `karaoke-release-approval` in a
dedicated approval commit whose sole parent is the reviewed source target. The approval
commit may change only `.squad/approvals/`, `.squad/agents/tank/`, and
`.squad/decisions/inbox/`; packaged source must be content-identical to its parent.
Require the tracked, clean canonical `.squad/reviewers.json` registry. The approval
author must exactly match Tank's configured name/email. The committer must exactly match
either Tank or the configured project maintainer. Require structurally parsed, unique
exact `Reviewed-by` and `Reviewer-Role` trailers and reject lookalike, prefixed,
suffixed, case-varied, duplicate, or conflicting trailer keys/values.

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
   mutation. Full/APPX submission requires Partner Center identity; explicitly approved
   EXE-only packaging does not. Neither candidate is submission approval.
   Do not weaken a gate.

## 2. Versioning

Use semantic `MAJOR.MINOR.PATCH`. Completion does not select or write a version.
`approval.packageVersion` must already equal the committed `package.json` version and
both root `package-lock.json` version fields. APPX must emit that version as
`MAJOR.MINOR.PATCH.0` for the full target; EXE-only approval has `appxVersion: null`.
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
packaging directly. Explicit full candidate (NSIS then APPX):

```powershell
Set-Location C:\git\ai-karaoke-studio
npm run release -- --approval=.squad\approvals\<fresh-approval>.json --target=full
```

EXE-only candidate:

```powershell
npm run release -- --approval=.squad\approvals\<fresh-exe-approval>.json --target=exe
```

Both commands require fresh schema-2
approval of an already versioned source commit. Unknown flags, and any
mix of version mutation with `--approval`, `--target`, `--build`, `--zip`, `--install`, or
`--dry-run` fail before any write. Target accepts only `full` or `exe`, once, with
explicit approval. Omitting target uses the committed approval's bound target;
legacy approvals without target remain full. EXE-only envelope binds `target: "exe"` and `appxVersion: null`;
legacy envelopes without `target` remain full-only. Packaging with `--zip` rejects.
`--install` always fails closed: no directory switch isolates the per-user registry.
Candidates stay at `qa\.release-staging-<token>\`; exit 9 is candidate completion,
not release APPROVE, final promotion, or publication.
After actual independent installed acceptance is committed in the required dedicated
attestation child commit, the public entry can finalize and publish those exact bytes:

```powershell
npm run release -- --finalize=qa\.release-staging-<token> --acceptance=.squad/agents/tank/<attestation>.json
```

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
MSIX/APPX submission stays blocked until Partner Center identity replaces
`KaraokeStudio` / `CN=ms` and a fresh signed package exists. Assess EXE/MSI submission
against its own signing, installer, delivery, and listing requirements rather than
treating APPX identity fields as an EXE registration check.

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
automation, builds NSIS (then APPX for full) from the same final build with
`--publish never`, checks staging Demucs, and writes candidate provenance and hashes.
All fresh builds, priming, extraction, fixtures, and evidence remain under root `qa`
with ignore/untracked preflight. It never runs an installer/uninstaller.

At every phase boundary—source materialization, dependency installation, cache priming,
compile, NSIS package, APPX package, verification, and promotion—verify the bytes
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
`installerAcceptance` recording `status: unexecuted` with false silentInstall,
renderedUi, arp, and uninstall checks. Static/staging runtime checks are not installed
acceptance. The following structural gates apply to the selected targets:

- The expected package version and source approval.
- The approval path/hash and all approval gates passed.
- One final build; full order `nsis`, then `appx`; EXE-only order `nsis`.
- Zero canonical-stage and live-source `missing`, `extra`, and `mismatched` entries.
- Canonical staging commit/hash/file count match the approved target source; the full
  staged Git-tree aggregate is recorded and cleanup is asserted.
- Dependency mode is `fresh-lockfile-npm-ci-isolated-read-only`; provenance records
  package/lock hashes, npm and Node versions/hashes, registry origin, complete dependency
  and cache counts/aggregates, staged tool paths/hashes, ACL/read-only protection, and a
  successful post-package inventory check.
- Main `dist-electron/main.js`, preload `dist-electron/preload.cjs`, automation
  `dist-electron/automation.js`, and every renderer output match in NSIS staging, APPX
  staging, and APPX payload ASARs when full; NSIS staging only when EXE-only.
- Automation is disabled by default and enabled only by
  `--enable-private-automation`.
- NSIS ASAR is readable and staged Demucs passes; full additionally requires APPX ZIP,
  ASAR and extracted/staged Demucs checks. Installed acceptance is independent.
- The fail-closed package secret scan reports `verdict: APPROVE`, zero findings, and
  covers the complete NSIS staging tree, APPX staging tree, extracted APPX payload,
  each packed ASAR listing/content, and every `app.asar.unpacked` directory.
- For full, APPX identity name, application ID, executable, x64 architecture, and
  `MAJOR.MINOR.PATCH.0` version match package metadata.
- For full, StoreLogo, Square150x150Logo, Square44x44Logo, and Wide310x150Logo exist.

Final verification/promotion requires `APPROVE`, `publishable: true`, and
`installerAcceptance: { status: "passed", path, sha256 }`. The referenced new
canonical committed Tank process attestation (never runtime QA) must be in a dedicated
attestation-only child commit of the source-approval commit, with independent Tank
author, allowed committer and unique
exact reviewer trailers. Schema version 1, kind
`karaoke-installer-acceptance-attestation`, binds reviewer/role, APPROVE/passed,
packageVersion, target, sourceCommit, sourceApprovalCommit, sourceApprovalSha256,
and fresh createdAt after packaging and not before the runtime report. Its `artifacts`
array contains every verified candidate's exact `{ name, sha256, bytes }`, sorted
by name (EXE plus APPX for full). Its `evidence: { path, sha256, bytes }` binds the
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
Packaging does not synthesize this report, finalize candidates, or provide an installer
runner. Without validated disposable Windows, stop at candidate; publication stays
blocked. A separately authorized GitHub-hosted Windows acceptance job is feasible
in principle (fresh hosted VM), but no current workflow implements it. Require
rendered guest UI proof, exact candidate hashes, all installed checks, and Tank's
independent attestation; a headless launch or successful job alone is insufficient.

Then independently recompute candidate hashes (APPX only for full):

```powershell
Get-FileHash "qa\.release-staging-<token>\Karaoke Studio-Setup-<version>.exe" -Algorithm SHA256
Get-FileHash "qa\.release-staging-<token>\Karaoke Studio-Setup-<version>.appx" -Algorithm SHA256
Get-AuthenticodeSignature "qa\.release-staging-<token>\Karaoke Studio-Setup-<version>.exe"
Get-AuthenticodeSignature "qa\.release-staging-<token>\Karaoke Studio-Setup-<version>.appx"
```

Both hashes must exactly match `release\SHA256SUMS.txt` and provenance. Unsigned local
artifacts are acceptable only as credentials-free candidates for Partner Center when
the Store will sign them; never claim they are signed. `Identity Publisher='CN=ms'` or
any identity not matching the app's reserved Partner Center identity is a submission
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

The official candidate workflow proves package structure and staged Demucs, not installed
feature. Hand the exact new EXE/APPX hashes to QA for any required installed/package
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
| APPX unreadable/missing assets | Repair electron-builder APPX configuration |
| Manifest version differs | Synchronize package versions and bump monotonically |
| Publisher is `CN=ms` | Obtain Partner Center reserved identity; configure and rebuild |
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
- Confirm APPX declares `microphone` and `runFullTrust`, with no unrelated added
  capability.

Record only technical measurements and aggregate results. Never record device names or
captured/private audio. API latency remains an output estimate, not a physical
microphone-to-output round-trip claim.

## 9. Cleanup and Completion

The workflow removes its lock and owned source stage in `finally`, and removes owned
APPX extraction. It never installs or uninstalls. If interrupted, remove only verified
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
