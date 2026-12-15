---
name: "immutable-release-staging"
description: "Command-oriented invariant for Git-object source and isolated lockfile dependency staging"
domain: "release-security"
confidence: "high"
canonical: true
triggers:
  - "release source staging or source identity changes"
  - "dependency installation, module resolution, build-tool, or cache changes"
  - "release provenance or package-input verification changes"
  - "TOCTOU, filter, CRLF, path-case, reparse, junction, or hardlink findings"
---

# Immutable Release Staging

Use with `.squad\skills\full-windows-store-release\SKILL.md`. This skill defines the
immutable build-input boundary; the full release skill remains authoritative for
approval, packaging, QA, artifact promotion, ZIP, installation, and Store blockers.

## Invariants

1. Build only from the approved target commit's Git object bytes. Never compile or
   package from the live checkout.
2. Install dependencies freshly in the owned source stage with the exact committed
   package and lockfiles. Never link, junction, hardlink, reflink, or resolve through
   live `node_modules`.
3. Scrub inherited Node/npm resolution, configuration, proxy, credential, workspace,
   prefix, and cache variables. Use owned empty home/config paths and owned isolated
   npm, Electron, and electron-builder caches.
4. Resolve build-tool entrypoints beneath staged `node_modules`; native builder tools,
   including MakeAppx, must come only from the owned isolated builder cache. Record
   and hash the resolved TypeScript, Vite, ASAR, electron-builder, npm, Node, and
   native producer identities; no live dependency or system/PATH SDK fallback.
5. Treat filters, EOL conversion, path spelling, file type, links, hardlinks, path
   escapes, cache mutation, and phase-boundary races as hostile.
6. Fail before promotion. Existing release artifacts, ZIPs, installation, and user data
   remain untouched on every rejection.
7. Never execute installers/uninstallers, custom NSIS compilers/stubs, or mutate the
   installed app on the shared workstation for QA. Actual packaging involving those
   tools requires fresh approval and an authorized disposable runner; independent
   installed acceptance is separate from packaging.

## Architecture and Commands

1. Validate the clean, tracked approval-only HEAD and derive its sole parent as the
   target implementation commit.
2. Enumerate the target with sorted `git ls-tree` output. Read blobs by object ID; do
   not use checkout filters to materialize canonical source.
3. Create one token-owned `qa\.release-source-*` immediate child of root `qa`.
   Preflight ignored/untracked candidate/source/evidence paths per root policy. Materialize exact
   canonical paths and modes, reject unsupported Git modes, verify exact physical case
   and containment, then make committed inputs read-only.
4. Copy only the committed package manifests into that stage and validate package
   version, lockfile version, package manager metadata, integrity fields, and one
   expected HTTPS registry origin.
5. Run staged `npm ci` with explicit staged home/config/cache paths and a minimal
   allowlisted environment. Reject any live worktree dependency reference.
6. Walk dependencies without following links. Reject reparse points, symlinks,
   junctions, non-regular files, path escapes, and detectable multi-link files. Record
   path, size, mode, and SHA-256 for every file plus a deterministic aggregate.
7. Resolve build tools from staged `node_modules` only and bind their paths and hashes.
8. Prime Electron/builder caches into the owned stage using discarded, non-promotable
   output. Inventory the caches, remove priming output, and ACL-lock dependency/cache
   trees read/execute-only on Windows.
   For full, pinned electron-builder 26.15.3 uses its `appx` target with the literal
   `build.appx.artifactName: "${productName}-Setup-${version}.msix"` and
   `--config.toolsets.winCodeSign 1.1.0` for both priming and final packaging.
   Microsoft MakeAppx from the checksum-pinned Windows SDK 10.0.26100.0 kit creates
   `.msix` directly with `pack /f <mapping> /p <output>.msix`; never rename APPX,
   disable semantic validation, or use an inherited/system SDK override.
   Bind the modern x64 MakeAppx file and SDK archive to the cache inventory and
   provenance producer record; the legacy NSIS SDK is not a substitute.
9. Run TypeScript, Vite, and electron-builder with the stage as working directory. Use
   Vite's runner config loader so it does not write into the locked dependency tree.
10. Reverify source, dependency, cache, config, tool, and package-input inventories
    immediately before and after each compile/package boundary and before promotion.
11. Bind `--target=full|exe` through committed source approval, one-use
    `package-candidate` capability, and provenance. Full is NSIS EXE then MSIX,
    with builder-target order `nsis`, `appx`; EXE-only is NSIS without MSIX identity
    prerequisites. Strict-native fresh full source approval requires schema 3 and
    `msixVersion: "MAJOR.MINOR.PATCH.0"` instead of `appxVersion`. Explicit EXE-only
    accepts schema 3 with `msixVersion: null` or schema 2 with `appxVersion: null`.
    Write strict-native schema-2 candidate provenance with `storePackageFormat: "msix"` for
    full or `null` for EXE-only, `CANDIDATE`, `publishable: false`, and unexecuted installer/UI/ARP/uninstall
    acceptance; do not install into the current account. Final verification requires
    fresh independent committed exact-hash process attestation of ignored/untracked
    root-qa runtime acceptance in disposable Windows (full release skill, section 4).
    Its strict-native committed process attestation stays schema 1 and binds every exact artifact,
    including `.msix` for full; the raw report additionally binds MSIX size/hash and
    separate install/UI/offline/restart/uninstall, coexistence, and data-location
    checks. EXE acceptance alone cannot approve MSIX or imply data migration.
    Provenance includes target commit/tree aggregate; package/lock hashes; npm,
    Node, registry, and tool identities; dependency/cache counts and aggregates;
    mutation protection; phase checks; package hashes; and stage cleanup result.
12. Remove only the verified token-owned stage in `finally`.

The tracked Windows candidate workflow can dispatch `target: full|exe` with an
explicit approval SHA/path. It requires its workflow blob to match approved
source, calls the canonical package entry, then re-reads candidate hashes/ASAR/
MSIX via the production verifier. Full raw runtime measurements cover EXE/MSIX,
but are not independent Tank acceptance. After independently committed exact-artifact acceptance, public
`--finalize=... --acceptance=... --artifacts-only` promotes and reverifies final
files without website side effects; no approval or installed gate is skipped.

Full packaging requires the exact reserved Partner Center `build.appx.identityName`
and `publisher`, approved application/display/capability metadata, and the standard
manifest with `minVersion: "10.0.17763.0"`. Placeholder `KaraokeStudio`, missing
publisher / `CN=ms`, or invalid Store version blocks full packaging. Store MSIX
requires a nonzero major, 16-bit components, and revision zero; historical `0.4.3` is
not silently bumped. Changes need fresh reviewed source/approval.

The user-approved metadata now selects `1.0.0`, reserved identity
`SteDeveloper.KaraokeStudiofrommp3`, publisher
`CN=41A33F4A-C0EF-4249-830F-F0F0A7EE9122`, and display publisher `SteDeveloper`.
Explicit source-bound development signing selects the inventoried x64 SignTool
from that same checksum-pinned SDK cache; no system/PATH signing fallback exists.
Create a nonexportable matching certificate only on the authorized disposable
hosted VM, sign before package inspection/hashing/provenance, and verify unchanged
source/dependency/cache inventories afterward. Final runtime installs those exact
signed candidate bytes, not a modified copy. Bind signing mode/producer/certificate
and final hash/size in provenance. Remove the exact temporary trust/certificate/
key after runtime and on failure. This is development trust, not trusted public
signing, sideload distribution approval or Store certification.

Historical schema-2 full approvals, APPX attestations, and unversioned provenance
remain historical, unchanged evidence. Unversioned full provenance means APPX,
not MSIX, and cannot authorize a new full candidate. Reject unknown schema/format
combinations and approval/provenance/artifact mismatches; do not rewrite accepted
same-version artifacts. Website delivery remains EXE-only. Store-managed MSIX
signing after certification does not require purchasing a CA certificate, but is
not sideload readiness or certification evidence; EXE/MSI retains its own trusted
signing requirements.

## Required Attack Tests

### Explicit forward Store-functional contract

The user-authorized forward decision is
`.squad\decisions\store-functional-acceptance-contract-v1.json`. It changes no
historical evidence, approvals, failures or author lockouts. Historical absent
profile means **strict-native-v1 only**; strict classification remains unchanged.
New `store-functional-v1` requires fresh canonical registered Tank source approval
schema **4**, mandatory `acceptanceProfile: "store-functional-v1"`,
`target: "full"` and the same schema-3 `msixVersion` semantics. No MSIX-only target,
environment/CLI profile selector, report-selected downgrade or strict-failure
fallback exists. Preserve 1.0.0 / 1.0.0.0, desktop productName and reserved Store
displayName `Karaoke Studio from mp3`.

The validated approval binds provenance **3** and OS-process/lock-bound one-use
capability **3**. Native DTO/outer observations/MSIX runtime, independent report
and committed attestation use **2**, all with that explicit profile. Runtime
observations/requests and report/attestation additionally bind `runId`/`runAttempt`.
Unknown, missing or mixed new generations/profiles reject before promotion.
Strict records retain approval 2/3, provenance 2 (or historical absent), capability
2 and attestation 1; they cannot authorize the new route.

The only new-profile relaxation is exhaustive positive FILE_OBJECT classification.
Separately validated `lifecycleResult` must retain actual UNKNOWN rows/raw query
failures, exact resolved/unresolved/subtype accounting and classification
**NOT VERIFIED**. `result`, `complete` and strict classification helpers retain
strict meaning. Positive file identity/census/metadata, held lifetime/TEMP/TMP,
scan/rechecks, stream association/content/EOF/close/delta removal, exact-owner
retention, known-child/root exit and actual final `files=[]` remain mandatory.
Names, object equality and preexistence are not classification. Unsafe queries,
duplication/unreadable disk failures, transport errors or failed rechecks refuse.
`wholeTreeExitVerified:false` is never exhaustive closure.

Schema-2 acceptance additionally requires all six functional `checkEvidence`
receipts defined by `scripts\release-functional-evidence.mjs` and documented in
the full release skill. Safe raw reads verify complete bytes/hashes, exact
source/run/package identities and typed actual outcomes, not passed strings.
The workflow records supported automated EXE restart measurements; real
product/model/audio/microphone and EXE pre-install offline evidence must be
separately collected when unavailable, and remain unexecuted/blocked until then.
No packaging, installation, acceptance, publication, WACK, Partner Center,
signing-readiness or certification permission/pass follows from this decision.

Store provenance additionally records `verification.installedImages`: the NSIS
staging image and the image from the extracted exact MSIX, each with fixed
`relativePath: "Karaoke Studio.exe"`, complete bytes and SHA-256. These package-side
identities are independent expectations for the runtime's installed-payload
readback and exact held process lifetimes, not receipt-supplied offline targets.
The restart gate observes a nondefault setting through the actual application
and rendered state, not just unchanged settings-file bytes. Pure-data controls
do not establish either installed behavior.

- Modify and restore a live source file during the real staged renderer build; the
  sentinel must not enter output.
- Modify and restore live `node_modules\vite\bin\vite.js`; staged output and inventories
  must remain independent.
- Attempt direct mutation of staged source, Vite, dependency, and cache files after
  protection; writes must be denied or detected before promotion.
- Inject clean/smudge/process filters, sentinel-named attribute values, `ident`,
  `working-tree-encoding`, CRLF/LF variants, attribute macros, and repository attribute
  overrides; unsafe or ambiguous states must reject.
- Exercise path-case aliases, Unicode normalization/lookalikes, trailing dot/space,
  ADS, path escapes, reparse points, junctions, symlinks, hardlinks, non-regular files,
  untracked shadows, Git symlink/gitlink modes, and dependency resolution outside the
  stage.
- Change dependency/cache bytes between every meaningful phase boundary and prove the
  next gate rejects without replacing production artifacts.
- Run default and stale-artifact dry-runs and prove byte, timestamp, type, and membership
  nonmutation for release, ZIP, lock/capability state, installation, and user data.
- Verify full MSIX and EXE-only target/schema binding, modern isolated producer and
  archive pinning, actual manifest identity/publisher/version/architecture, assets,
  content types and SHA-256 block-map coverage. Reject malformed/tampered MSIX and
  historical APPX-to-MSIX approval relabeling; require separate exact-hash installed
  acceptance before finalization.

## Cleanup and Evidence

- Never remove a stage, cache, lock, backup, or capability by broad path or process
  name. Verify token ownership, immediate-parent containment, PID creation identity, and
  exact path first.
- Never log credentials, proxy values, secret matches, user-data contents, or absolute
  private paths. Evidence may include relative paths, counts, modes, hashes, versions,
  timestamps, and redacted commands.
- Preserve rejected approval/evidence history and delete obsolete files only in a
  forward revision. Never reset, amend, or rewrite the chain.
- Any staging/pipeline change requires Tank's independent review. If rejected, the
  author is locked out and a different owner must revise.

## Anti-Patterns

- Live `node_modules` junctions, symlinks, directory links, or fallback resolution.
- Building from the worktree and comparing it only before/after.
- Trusting `git diff` alone when filters or checkout normalization may conceal bytes.
- Hashing manifests while leaving executable tools, transitive dependencies, configs,
  or caches unbound.
- Priming shared user caches or allowing inherited npm/Node configuration.
- Packaging before post-build inventories pass.
- Reusing a historical approval for a changed implementation or staging protocol.
