# Karaoke Studio

Karaoke Studio is a Windows desktop app for importing MP3 and MP4 songs, creating local-AI audio versions, and generating synchronized lyrics. Audio stays on the user's PC.

Each processed song includes:

- Original audio
- Vocal-clarity enhanced full mix
- Isolated and clarity-processed vocal
- Instrumental karaoke mix
- Locally transcribed, word-timed lyrics
- Detected original-language metadata, displayed without translating Unicode lyrics

The desktop library includes a persistent FIFO Queue and named playlists. A song can
appear more than once because each queue entry has its own identity. Playlist order,
the selected playlist, and its current cursor survive restart; playback itself always
restores paused at 0:00.

Single-click a playlist entry to select it without playing. Double-click an entry
to select it and start playback. This also applies to Queue and History.

Runtime diagnostics are stored locally under the app data `logs` directory. The title bar's **Diagnostics** button opens that folder. No diagnostic server or browser interface is exposed.

For local development and support, the running app exposes a Windows named pipe—not a network port—at `\\.\pipe\karaoke-studio-control`. Use `npm run control -- status`, `screenshot`, `add <path>`, `process <song-id>`, `remove <song-id>`, or `control <play|pause|toggle|select|mode|seek> [value]`.

## Lyrics and language

For a processed song, **Edit** loads that song's current saved lyrics. Enter or paste
plain text or LRC, then choose **Update**. Multiline updates preserve your wording,
blank lines, CRLF line breaks, and LRC timestamp text. Reopening the editor restores
the exact saved text, even after a restart. Playback still uses only timed lyric lines;
updates use existing line timing as a reference. When a vocal stem is available,
the app automatically runs fresh recognition and rematches timing to your edited text;
this is not forced alignment. If vocals are unavailable or rematching fails, the saved
text and existing timing are retained. **Refresh lyrics & language** cannot overwrite
protected manual edits.

Choose English or French for the interface independently of automatic detection or a
manually selected recognition language. Both preferences persist across restarts;
changing the interface language does not select the language used for recognition.

## Development

```powershell
npm install
npm start
```

`npm start` rebuilds the current renderer and Electron sources, verifies the required
local runtime entries, and then launches Electron. Use `npm run dev` only for the
renderer and Electron compiler watch processes.

### Local AI providers

`electron/ai-providers.ts` defines the typed registry and default-provider boundary for
future local engine replacement. The defaults remain Demucs ONNX for separation and
Whisper small timestamped (`onnx-community/whisper-small_timestamped`) for recognition.
This boundary does not introduce cloud engines or additional user-selectable engines.

## Project website (GitHub Pages)

The static landing site lives in `docs/` and needs no build step or external assets.
It introduces the Windows desktop app; it is not a browser-based karaoke player.

Preview it locally with `npm run web` (or `npm run docs`), then open <http://127.0.0.1:4173/>.
The privacy policy is at <http://127.0.0.1:4173/privacy> (redirected to `/privacy/`).
This dependency-free server binds to localhost and serves `docs/`, returning
404 for missing pages. To materialize the currently published, hash-pinned installer
as a real ignored distribution file in `docs\downloads`, run:

```powershell
node scripts\prepare-pages.mjs --sync-local-installer
```

This verifies size, MZ header and SHA256 before atomically replacing
`docs\downloads\Karaoke.Studio-Setup.exe`; a failed download preserves the previous file.
Do not add this large binary to Git. The stable local download is
<http://127.0.0.1:4173/downloads/Karaoke.Studio-Setup.exe>: if no staged local
installer exists, the legacy fallback streams the registry's currently published immutable installer
from this project's trusted Pages origin, without buffering it in memory. It supports
HEAD, byte-range probes and cancellation, and sends the stable browser filename
`Karaoke.Studio-Setup.exe`. It never discovers or serves unaccepted local candidates.
Stop it with **Ctrl+C**. To use another local port, run
`npm run docs -- --port 4174`.

The recommended source in **Settings → Pages** is **GitHub Actions**. Run **Deploy
website and immutable downloads** from the Actions tab on `main`; every subsequent
push to `main` deploys automatically, including changes outside `docs/`. GitHub displays
the published URL after deployment. All site assets use relative paths so the
page also works under a repository project URL.

Changing an existing branch-based Pages source requires repository permission to
manage Pages. The standard `configure-pages` action reads the existing site; it
does not migrate its source, even with `enablement: true`. This workflow does not
change administrative settings.

If that permission is unavailable, the workflow also supports the existing
**legacy `main` / `/docs`** source. Its build runs normally in parallel, but custom
deployment waits for all built-in `dynamic/pages/pages-build-deployment` runs
for the **same commit SHA** to finish before publishing the complete artifact.
Workflow mode skips that wait. A separate custom concurrency group avoids blocking
the built-in run. The gate refuses other source configurations, skips revisions
no longer at `main`, and fails with retry instructions if a matching legacy run
does not appear or finish within 10 minutes. Manual dispatch reuses the same-SHA
legacy run; it does not require another push.

Legacy mode can briefly serve the docs-only site before the custom deployment
restores downloads. A failed custom build/deploy, or a later manual legacy rerun,
can leave downloads absent; resolve the failure and rerun the custom workflow.
Switching the source to GitHub Actions avoids that legacy replacement window.
Verify both workflows finish in the intended order and the direct URL remains
available before treating a legacy-mode rollout as complete.

The workflow stages `docs/` plus the retained legacy Pages installers pinned in
`docs/downloads/releases.json`, then uploads and atomically deploys a Pages artifact.
No installer is committed, built, signed, installed, or repackaged by Pages. Website
download buttons use the project-relative **`downloads/`** landing page. Its latest
version and `latest.json` are replaced together on each successful newer release;
already deployed versioned installer URLs are never overwritten or removed. After this change is deployed,
the landing page is <https://steveqiu.github.io/ai-karaoke-studio/downloads/>.
The human-facing download and `latest.json` use **`downloads/Karaoke.Studio-Setup.exe`**
(no version in the downloaded filename). Pages materializes one verified physical latest
installer; a newer release replaces this file and latest metadata without adding a redundant
new versioned Pages copy. Registry entries retain immutable upstream archive URLs, but only
entries with `destination` claim a versioned Pages URL. Keep existing versioned Store URLs;
never submit the moving alias. A future immutable Store URL needs separately supported
hosting; a new versioned Pages URL is not created by this publication flow.
The existing immutable installer remains at:

<https://steveqiu.github.io/ai-karaoke-studio/downloads/v0.4.0/Karaoke.Studio-Setup-0.4.0.exe>

The `v0.4.0` source is the public GitHub Release asset
`https://github.com/SteveQiu/ai-karaoke-studio/releases/download/v0.4.0/Karaoke.Studio-Setup-0.4.0.exe`,
pinned to **495,769,406 bytes** and SHA256
`cc3420d6a72bd9bcb655f364149d935fa31940054617143766d66f0f395d405c`.
Every deployment follows the source's HTTPS redirects and verifies size, MZ header,
and SHA256 before upload; missing or changed assets fail deployment instead of
substituting `latest`. Append future downloads without changing or removing this
pin or its destination: the distribution URL must remain immutable for Store
certification. In workflow mode, a failed build leaves the deployed site intact.
The source landing page remains honestly pinned to public **0.4.0** until a newer
installer has passed the acceptance and publication gates below.

GitHub Pages publishes a complete replacement site on each deployment, with a
1 GB site limit and a soft 100 GB/month bandwidth limit. The helper rejects links
and limits staged files to 999,000,000 bytes, including static assets, retained legacy
installers and the single latest file, leaving archive headroom. Never silently
drop an existing distribution URL to fit. Final public download bytes stay on Pages;
if retained legacy files plus a future latest cannot fit, publication fails closed
until a smaller accepted installer or additional hosting support is available.
This deployment is static hosting,
not Windows release/signing approval. The current 0.4.0 pin plus alias consumes
991,538,812 bytes before site assets. Retaining 0.4.0 plus the 467,271,254-byte
0.4.1 candidate as latest would use 963,040,660 bytes before site assets, with
no redundant 0.4.1 Pages copy. This is capacity planning only: that candidate is
not accepted or published, and source changes require fresh approval.

### Publishing the latest accepted installer

`npm run release` completes the website release when an independently accepted final
for the current source/version exists. Otherwise it discovers the fresh committed
source approval and builds only that approval's target (`exe` for the website-only
case; legacy approvals without `target` remain `full`). It never publishes a candidate
or fabricates installer acceptance. Explicit `--target=full` remains supported.

After disposable-Windows install, rendered UI, ARP and uninstall checks pass, Tank must
commit the existing exact-hash installed-acceptance attestation in the dedicated child
of the source-approval commit. Keep its bound runtime report ignored under root `qa`.
Push those reviewed source/approval/attestation commits to `main`, then finalize and
publish those exact candidate bytes without rebuilding:

```powershell
npm run release -- --finalize=qa\.release-staging-<token> --acceptance=.squad/agents/tank/<attestation>.json
```

Finalization verifies the unchanged candidate, source approval, committed Tank identity,
fresh exact-hash runtime report, and all existing artifact gates before promoting a
separate copy to `release\<version>`. It does not install into the live account.
Plain `npm run release` retries publication of that accepted final without rebuilding.

Publication requires **Pages → GitHub Actions**, a public GitHub origin on `main`,
and `GH_TOKEN`, `GITHUB_TOKEN`, or an already authenticated Git credential with contents
write, Actions workflow-dispatch write, and Pages read permissions. Credentials stay
in memory, never URLs/logs. The repository and site URL are resolved through GitHub
metadata, including owner redirects. No Pages settings are changed automatically.

The command uploads an absent installer to a draft GitHub Release, verifies its exact
remote size/header/SHA256, then uses a non-forced compare-and-swap `main` commit to
update the three small downloads files together. GitHub Releases is backing storage,
not the website destination. Existing versioned assets with different bytes, older
latest versions, concurrent main changes, missing acceptance, or Pages capacity overflow
fail closed. The existing pinned installer inventory is always retained.
The Pages workflow downloads and verifies every retained Pages pin and the latest
installer before its atomic site deployment. New historical releases remain upstream
archive records, not additional Pages payloads.
It also compares the deployed registry, rejecting source rollbacks that would downgrade
latest, remove old pins, or change immutable bytes. Deploy this implementation's initial
0.4.0 registry successfully before attempting the first newer publication.
Exit 0 requires the actual website landing page, latest metadata, and stable-alias installer
size/SHA256 to match the accepted release. Failures may leave a draft/immutable asset,
accepted local final, or pending registry commit; they do not claim website completion.
After remote verification, the same command copies the already accepted local EXE into
`docs\downloads\Karaoke.Studio-Setup.exe` and updates the local downloads page, registry
and latest metadata to the published version. It creates no new versioned local/Pages
installer copy. The canonical accepted build record and existing upstream Pages
transport remain separate from this one current website distribution file.
The replacement EXE is size/hash/header-verified before atomic rename; metadata failures
roll back local changes. If remote publication succeeded but local synchronization fails,
the command reports that distinction and does not exit successfully.
Local generated metadata becomes an intentional unstaged change. A release-only retry
permits just these three files when they are exact generated metadata for the verified
accepted installer; staged changes, edited landing content, or unrelated work still block.
Version preparation and candidate finalization retain their clean-worktree requirement.
Inspect the Pages workflow and retry `npm run release` from the same acceptance checkout.
After success, fetch/fast-forward your local branch to the generated website commit
before beginning another source change. No signing or Store submission is performed.

## Windows installer

### Microsoft Store EXE submission parameters

For an **MSI/EXE submission** of this standalone NSIS setup, supply
**`/S /currentuser`** as the installer arguments in Partner Center, separately
from the immutable HTTPS installer URL. `/S` is case-sensitive; `/s`, `/qn`
(an MSI option), or no arguments are not substitutes. Do not include the EXE
filename, a local `/D` path, or `--force-run` in that argument value.
The equivalent command in Command Prompt, using the exact downloaded candidate, is:

```text
"Karaoke Studio-Setup-<submitted-version>.exe" /S /currentuser
```

Current source supports plain `/S` too, defaulting to current-user installation.
The assisted installer remains interactive without `/S`. Silent setup does not
automatically launch the app unless `--force-run` is explicitly supplied.
The standard electron-builder registry writer uses these nonblank values:

| Programs and Features field | Current source value |
| --- | --- |
| Name (`DisplayName`) | `Karaoke Studio` |
| Publisher | `Karaoke Studio` |
| Version (`DisplayVersion`) | `1.0.0` (authorized source version; not yet built/accepted) |

Name comes from `build.nsis.uninstallDisplayName`; Publisher comes from the
existing `author.name` via `COMPANY_NAME`. This branding is not a certificate
subject or a verified legal publisher identity. A submitted older EXE must be
checked separately; these source values do **not** establish its installed metadata.

Microsoft's [manual MSI/EXE validation](https://go.microsoft.com/fwlink/?linkid=2234847)
first installs silently, then checks Name, Publisher, version, and a single
Programs and Features entry. An installer waiting for wizard interaction can
therefore prevent all three checks from identifying the app. The reported
“could not identify” messages alone do not prove blank metadata or bundleware,
nor prove that Partner Center omitted `/S`.

Before resubmitting, confirm the actual Partner Center arguments and downloaded
EXE version/hash, then validate that exact EXE in a disposable Windows account/VM:
no required interaction (UAC is allowed), successful complete installation, and
exactly one related entry with nonblank Name/Publisher/version. Follow the
manual verification and root QA-artifact policy below; `/D` alone does not
isolate the shared registry GUID. Do not replace an existing immutable download.
Current source policy and historical local evidence cannot establish acceptance
of the separately hosted 0.4.0 EXE. No installer change is warranted solely by
these messages. APPX identity/signing is a separate submission path and does not
configure EXE silent-install arguments.

### Rebased source and historical artifacts

The current source and lockfile are **0.4.1**, with the local installer fixes
integrated onto the rebased 0.4.0 source from `origin/main`. This patch update did
not build, install, sign, or publish a new 0.4.1 installer. The retained local
0.3.7 download and measurements below describe that historical artifact only;
its filename, version, and hashes
are unchanged. They do not verify the updated 0.4.1 source or the separately pinned
upstream 0.4.0 website download. Any future build needs fresh source review and
exact-artifact verification; historical 0.3.7 approval does not transfer.

### Local downloads and 0.3.7 verification status

- Built and locally verified repair setup:
  [Karaoke Studio-Setup-0.3.7.exe](release/Karaoke%20Studio-Setup-0.3.7.exe).
  The versioned file is `release\0.3.7\Karaoke Studio-Setup-0.3.7.exe`; the top-level
  alias has the same SHA-256 recorded below.
- Retained older setup: [Karaoke Studio-Setup-0.3.5.exe](release/Karaoke%20Studio-Setup-0.3.5.exe).
- Retained, **rejected for incomplete installed payload**:
  [Karaoke Studio-Setup-0.3.6.exe](release/Karaoke%20Studio-Setup-0.3.6.exe).
  Its versioned file is `release\0.3.6\Karaoke Studio-Setup-0.3.6.exe`; the top-level
  hardlink has the same SHA-256. These are existing local files, not hosted HTTPS downloads.

Tank approved the exact 0.3.7 source before this build. The local build and authorized
normal silent upgrade checks below passed; **final Tank exact-artifact/installed review
is still pending**. No 0.3.7 signing, publication, APPX build, or Store submission occurred.

The 0.3.7 revision retains every dependency asset and switches the standard NSIS
application archive to ZIP (`nsis.useZip: true`, `nsis.differentialPackage: false`).
Both options are necessary: the installed electron-builder otherwise continues
creating a 7z archive when differential packaging is enabled, even with `useZip`.
ZIP uses Deflate and the builder's standard `nsisunz` extraction path, avoiding the
ARM64 BCJ codec used by exactly the eleven missing 0.3.6 assets. No custom extractor,
dependency-file exclusion, parity-check waiver, or third-party installer is added.
Differential update archives are disabled; the full local setup remains supported.
Silent scope selection, branding, app GUID, and data-preservation settings are unchanged.
`npm run verify:installer` now also requires this exact archive-option pair and rejects
either option being removed or changed before a build begins.

### Measured 0.3.7 build and normal silent upgrade

Plain `npm run release` exited **0**, building only the local **x64 NSIS** setup with
publishing disabled and leaving the 0.3.5/0.3.6 artifacts intact:

```text
File: C:\git\ai-karaoke-studio\release\0.3.7\Karaoke Studio-Setup-0.3.7.exe
Bytes: 467232632
SHA256: bdebb532c6f8f469450eacdde69e9e2043f3e303d7313327c218cc10152d0906
Authenticode: NotSigned
```

- Exact EXE extraction yielded one application **ZIP**, the standard NSIS resources/
  plugins, and the generated Karaoke Studio uninstaller. All **555/555** application
  files matched `release\0.3.7\win-unpacked` by path, size, and SHA-256.
  Packaged ASAR metadata reports **0.3.7**; all **33** compiled renderer/Electron
  outputs matched it. The embedded `nsisunz.dll` matched Tank's reviewed tool hash.
- The package secret scanner found **zero findings** across the exact extracted
  application tree (**555 files**) and ASAR view (**6,615 file entries**).
  Payload executables were only Karaoke Studio, functional Windows FFmpeg, and
  electron-builder's elevation helper; no unrelated installer/product was observed.
  This is not antivirus/SmartScreen certification or warning-clearance proof.
- Within the user's explicit permission, that exact EXE ran with **`/S` only** against
  the normal existing per-user **0.3.6** installation, not a test `/D` directory.
  It exited **0**. No installer dialogs or automatically launched app were observed
  in native process/window snapshots sampled every **20ms**, including three seconds
  after exit. Shorter-lived events can evade sampling.
- The same existing HKCU ARP entry now reports **DisplayName: Karaoke Studio**,
  **Publisher: Karaoke Studio**, **DisplayVersion: 0.3.7** and the unchanged normal
  install location. `UninstallString` targets `Uninstall Karaoke Studio.exe` with
  `/currentuser`; `QuietUninstallString` adds `/S`. HKCU/HKLM comparison found exactly
  that expected entry changed, **zero added or removed products**, and **zero matching
  HKLM product registrations**. The quiet command was inspected, not executed.
- Installed application parity is now **555/555**, with **zero missing or changed
  files**, including **all eleven formerly omitted ARM64 ONNX assets**. The only
  additional installed file is the generated uninstaller, byte-identical to the
  exact setup's uninstaller. Installed ASAR is byte-identical to the candidate:
  `82316d400130f9421564ce13df70a8a90deeb38850f333a4ef6715290dcd06cf`.
  ASAR app version is **0.3.7**; the installed executable's Windows product version
  is **0.3.7.0**.
- Both installed **x64 ONNX native bindings** (1.23.0 and nested 1.21.0) initialized
  successfully and constructed tensors under installed Electron **38.8.6**, using
  Electron-as-Node and an isolated QA profile. This is not a rendered normal-app,
  playback, processing, or model-inference acceptance test.
- All **82 user-data files (943,444,456 bytes)** retained identical paths, sizes,
  and SHA-256 values across the stopped-state upgrade, before any relaunch.
  No private file contents were printed. The app was not previously running, so
  no user process was closed or relaunched; it remains stopped as before.
- All **32** Tank-bound source/dependency/tool checks matched immediately before
  build, after build, and after upgrade/native verification. README was intentionally
  updated only afterward, separately from the unchanged approved packaging inputs.
  Preexisting lockfile removals, installer policy, and release scripts were preserved.

Reproducible scripts, exact hashes, scans, installed inventories, private hash-only data
inventories, ARP snapshots, and monitoring evidence are under ignored
`qa\installer-0.3.7\`, principally `artifact-verification.json`,
`authorized-upgrade.json`, `installed-verification.json`, and `bindings-*.json`.
Clean install, standalone quiet uninstall, retained-data uninstall/reinstall,
interactive/all-users/HKLM-only scope, offline/network-disabled setup, services/tasks/
browser changes, shortcuts, and rendered app acceptance remain untested and require a
disposable account/VM. Never uninstall the normal user's app for those tests.
The unsigned local download is not an immutable hosted HTTPS Store URL; signing,
hosting, Partner Center identity, and final independent review remain separate gates.

### Bounded archive compatibility check (not an installation)

Using the exact retained 0.3.6 archive, a hash-identical copy of its embedded
`nsis7z.dll`, and the installed builder's unchanged
`decompress` macro/plugins, a QA-only extractor reproduced **544/555** files and
exactly the same eleven missing ARM64-BCJ entries. A ZIP generated by the builder's
archive helper from the same existing stage extracted **555/555**, with zero missing,
extra, or changed-content files by path and SHA-256. The ZIP integrity test and
**30/30** focused source/configuration tests passed, including actual builder format
selection, synchronized manifests, preserved lockfile edits, silent-launch handling,
and fail-closed rejection of either archive option reverting.

This demonstrates the legacy 7z extraction-path incompatibility and the supported ZIP
alternative. That earlier test alone was not a completed 0.3.7 installer test; the
subsequent production build and normal-upgrade measurements are recorded above.
The earlier test compiled only QA extraction
harnesses with external archives under ignored `qa\installer-0.3.7\`; it did not build a
production setup, register a product, run the normal installer/app, or access user data.
The 0.3.6 setup and stage stayed unchanged. Reproducible scripts, tool/template hashes,
archive logs, and path/hash comparison results are in
`qa\installer-0.3.7\archive-compatibility.json` and `source-policy.log`.
The retained extraction-only evidence does not replace final independent review of
the subsequently built and installed 0.3.7 artifact.

### Retained 0.3.6 measurements

The following historical measurements describe the retained, **rejected 0.3.6**.
They are not current installation status; 0.3.7 repaired its eleven-file omission.

Version 0.3.6 configures explicit Add/Remove Programs **DisplayName: Karaoke Studio**,
**Publisher: Karaoke Studio**, and **DisplayVersion: 0.3.6**. Publisher comes from
the explicit `author.name` through electron-builder's standard `COMPANY_NAME` and
registry writer; `nsis.uninstallDisplayName` supplies DisplayName. This is existing
product branding, not an assertion of a legal certificate identity.

The installed electron-builder templates were inspected: `/S` is supported, assisted
setup does not launch the app silently unless explicitly given `--force-run`, and
the standard uninstaller records `QuietUninstallString`. Previously, automatic scope
selection could choose an existing all-users install. The new small NSIS include makes
plain `/S` current-user even in that case, while retaining explicit `/allusers` and
interactive scope/upgrade handling. `/currentuser` is recommended for Store EXE install
parameters. Existing per-user install locations, `/D` overrides, shortcut handling,
the app GUID, and default user-data preservation remain under electron-builder.
No post-install launch override or replacement installer/uninstaller is added.

`npm run verify:installer` checks synchronized versions, branded registration inputs,
the reviewed scope-only include, and the standalone app-only installer configuration.
Both the normal local setup build and approval-gated packaging run this production
check before packaging. It rejects downloader targets, root and Windows-specific
`extraFiles`/`extraResources`, Windows `files` overrides, inherited/automatic builder
presets, extra packaging hooks, and unreviewed NSIS customization. The release commands
use package.json's `build` configuration with only an output-directory CLI override;
that configuration takes precedence over auto-discovered electron-builder config files.
This is **source/configuration verification**, not proof of installer runtime or Store
compliance. Static checks and the explicitly authorized normal per-user silent
upgrade checks below passed. Full installed-payload equivalence failed Tank's review;
clean-install, standalone uninstall, and other scope/runtime tests remain pending.
No 0.3.6 signing, publication, or submission has occurred; the existing 0.3.5 download
is unchanged.

### Historical 0.3.6 artifact checks

After Tank's independent 34/34 source approval, plain `npm run release` exited **0**
and built only the local x64 NSIS setup with publishing disabled:

```text
File: C:\git\ai-karaoke-studio\release\0.3.6\Karaoke Studio-Setup-0.3.6.exe
Bytes: 340827760
SHA256: d7e18ddebc80f4ebe526d33b51fab6c72a1cd06d3db6e03872b393103d071331
Authenticode: NotSigned
```

- Extracting this exact EXE without executing it yielded one application archive,
  standard NSIS plugins/wizard resources, and Karaoke Studio's uninstaller.
  All **555** extracted application files matched the generated `win-unpacked` tree
  by path and SHA-256. Packaged ASAR metadata is `karaoke-studio` **0.3.6**;
  all **33** current compiled renderer/Electron outputs matched the ASAR.
- Application payload executables were only `Karaoke Studio.exe`, the functional
  Windows FFmpeg dependency, and electron-builder's elevation helper. No unrelated
  installer or extra application payload was observed. Existing ONNX dependencies
  still contain Linux/macOS/ARM64 native runtime assets; these are not extra installers.
- The existing package secret scanner found **zero findings** across the extracted
  payload (**555 files**) and ASAR view (**6,615 file entries**).
  This is not antivirus/SmartScreen certification or proof that scanner warnings cleared.
- Reviewed package/lock, installer include, policy, and release scripts stayed
  byte-identical through build and artifact verification. README was then updated
  with these results. The original lockfile removals and 0.3.5 artifact were preserved.

### Historical 0.3.6 silent upgrade measurements

The initial shared-GUID safety blocker was resolved by the user's explicit
authorization to upgrade their normal installed app silently while preserving data.
The exact hashed EXE above ran with **`/S` only**, using the existing per-user install
location, not an isolated `/D`. The installer exited **0**.

- No visible installer windows or application starts were observed during sampled
  monitoring, including three seconds after installer exit. Native process/window
  snapshots used a 20ms sampling interval; WMI process-start tracing was unavailable.
  Processes/windows shorter than the sampling interval could evade observation.
- After that historical upgrade, the HKCU uninstall entry reported **DisplayName: Karaoke Studio**,
  **Publisher: Karaoke Studio**, and **DisplayVersion: 0.3.6**. Its unchanged normal
  install location is recorded in the companion `HKCU\Software\<app GUID>` key
  (the uninstall entry itself does not expose an `InstallLocation` value).
  `UninstallString` targets `Uninstall Karaoke Studio.exe` with `/currentuser`;
  `QuietUninstallString` is that same command plus `/S`. Both commands target the
  existing normal application directory; the uninstaller executable exists.
- Full HKCU/HKLM ARP comparison found exactly the expected existing Karaoke Studio
  entry changed, **zero additional products**, zero removed entries, and no matching
  HKLM product registration.
- All **82** user-data files (**943,444,456 bytes**) retained identical file paths,
  sizes, and SHA-256 values across the upgrade, measured before any possible relaunch.
  Only private local hash inventories were recorded, not file contents. The app was
  not running before upgrade, so no process was closed or relaunched. Renderer
  readiness and launched application behavior were therefore not exercised.
- Installed ASAR is byte-identical to the exact candidate's ASAR and reports
  **0.3.6**; SHA-256:
  `96e3cd1480974be47d1d79579a73fd4b42e58cd543eff2339f4033de8be818f5`.
  **544/555** candidate application files matched installed paths/hashes, with zero
  changed-content files. **11 ARM64 ONNX native dependency files were absent** across
  Windows, Linux, and macOS dependency directories. The missing files are not x64
  assets, but this is still a real full-payload equivalence gap: Tank rejected the
  release. Installer exit 0 must not be treated as proof of complete extraction.
  The sole additional installed file is Karaoke Studio's generated uninstaller.

No standalone uninstall was authorized or executed: the quiet-uninstall command was
**inspected only**. Fresh `/S /D` installation, offline/network-disabled setup,
interactive/upgrade/all-users behavior, retained-data uninstall/reinstall, shortcuts,
services, tasks, browser-change checks, and launched installed runtime remain
manual/pending in a disposable account/VM. An isolated `/D` alone still does not
isolate the shared application registry GUID. Tank's exact installed-artifact review
rejected 0.3.6; a fresh reviewed candidate must address the installed-payload gap.

Evidence is retained under ignored `qa\installer-0.3.6\switch-authorized-upgrade.json`
and `switch-installed-verification.json`, alongside the historical static evidence,
extraction logs, registry snapshots, and private data hash inventories. No APPX was
produced; Store identity, signing, hosted download, and submission remain unresolved.

### Manual installer verification after review/build

The following 0.3.7 examples apply to the retained historical candidate. For a
future reviewed build, use its actual versioned path, version, and new hash;
do not relabel the retained installer or reuse its acceptance evidence.

Use a disposable Windows account/VM with no real Karaoke Studio installation or data.
An isolated `/D` alone is **not sufficient isolation**: the same application GUID can
still upgrade a registered per-user install. Keep all test scripts, profiles, screenshots,
registry snapshots, and reports under ignored root `qa\`; never use the normal user's
profile or stop their app.

1. Only after review and separately authorized packaging, record the exact 0.3.7
   candidate SHA-256 and Authenticode status. With networking disabled,
   run this silent install from PowerShell in the disposable account:

   ```powershell
   $setup = (Resolve-Path 'release\Karaoke Studio-Setup-0.3.7.exe').Path
   Get-FileHash $setup -Algorithm SHA256
   Get-AuthenticodeSignature $setup
   $install = 'C:\git\ai-karaoke-studio\qa\installer-0.3.7\installed'
   $process = Start-Process -FilePath $setup -ArgumentList "/S /currentuser /D=$install" -PassThru
   if (-not $process.WaitForExit(120000)) { throw 'Installer timed out' }
   if ($process.ExitCode -ne 0) { throw "Installer exit: $($process.ExitCode)" }
   ```

   `/S` is case-sensitive; `/D` must be last and its value must not be quoted.
   Verify no installer dialogs, no automatically launched app, and no setup downloads.
   In additional disposable snapshots, test plain `/S` fresh install and with an existing
   HKLM-only install: it must install current-user, not upgrade the HKLM installation.
   Explicit `/allusers` remains opt-in and may request UAC.
2. In **Settings → Apps → Installed apps** or **Add/Remove Programs**, confirm the exact
   name **Karaoke Studio**, publisher **Karaoke Studio**, and version **0.3.7**.
   Inspect the matching entry under
   `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall` (electron-builder uses its
   generated GUID, not the appId as the key). Verify InstallLocation, DisplayIcon,
   UninstallString, and QuietUninstallString target this test install. Confirm silent
   per-user setup did not add/change an HKLM entry.
3. Snapshot installed applications, shortcuts, services, scheduled tasks, and browser
   settings before/after. Require only Karaoke Studio and its functional runtime assets;
   no offers, unrelated programs, secondary installers, browser changes, or bundled ads.
   The configuration check does not replace this package-backed comparison.
4. In the VM, install the retained 0.3.5 setup first, create a disposable library/playlist
   and processed output, close only that test app, then upgrade silently to 0.3.7.
   Verify the same per-user location, one registration entry, retained data/shortcuts,
   and no auto-launch. Also test the interactive upgrade and deliberate `/allusers`
   upgrade separately. Never exercise this against the real user's installation.
5. Invoke the recorded QuietUninstallString (or the test uninstaller with
   `/currentuser /S`); require exit 0, no UI, removed application files/registration/
   shortcuts, and retained disposable user data. Do not pass `--delete-app-data`.
   Reinstall and confirm that retained data can be opened. Bind the results to the
   candidate hash before claiming any prepublication check passed.

### Build entry

All installer packaging now requires fresh committed source approval. The default
target remains full (NSIS EXE + genuine MSIX); EXE-only is an explicit approval-bound candidate:

```powershell
npm run release -- --approval=.squad\approvals\<fresh-approval>.json --target=exe
```

That uses the existing immutable staging/capability/secret-scan workflow, without
MSIX identity requirements. It writes a candidate to an owned
`qa\.release-staging-<token>\` directory, not `release\`. **Exit 9** means the
candidate was built and verified but is **not publishable**. No installation,
uninstallation, final promotion, signing, or submission occurs. Plain `npm run release`
discovers a fresh canonical committed approval and uses its bound target, or completes
website publication of an already accepted final; it no longer
packages live source/dependencies without approval. `npm run dist` and
`npm run dist:store` use this same entry.

### Disposable Windows paired artifact production

`.github\workflows\windows-exe-candidate.yml` supports dispatch inputs
`approval_commit` (full SHA), `approval_path` (Windows repository-relative path),
and `target: full|exe` (default `full`). Dispatch a pushed ref whose workflow bytes
match the independently approved source commit. The hosted `windows-2022` runner
uses the canonical entry, not a second packager: full produces a real EXE followed
by MakeAppx's actual `.msix` output. It requires candidate exit 9, re-reads every
artifact hash/size and ASAR, and revalidates the actual MSIX manifest/block map.
Both packages, provenance, SHA256SUMS, and staging evidence are retained together
as `windows-full-CANDIDATE-<approval_commit>-<run_id>` for seven days. Download the
complete archive into ignored root `qa\`, preserving the original
`.release-staging-<token>` directory name; do not rebuild accepted bytes.

The user-authorized source version is **1.0.0**, with reserved identity
`SteDeveloper.KaraokeStudiofrommp3`, publisher
`CN=41A33F4A-C0EF-4249-830F-F0F0A7EE9122`, publisher display `SteDeveloper`,
and product display `Karaoke Studio`. Fresh schema-3 Tank source approval is
still required. MSIX publisher display metadata is independent of the EXE's
unchanged `author.name`/ARP publisher. These supplied values are not certification.

The reviewed source opts into `karaokeRelease.msixSigning:
"disposable-development-self-signed"`. Only the authorized hosted Windows runner
creates a short-lived, nonexportable development certificate matching that exact
publisher, temporarily trusts its public certificate on the disposable VM, and
uses the isolated checksum-pinned SDK SignTool. Signing happens **before**
candidate hashes, verification and provenance. Installed measurements therefore
use and deliver the **same signed MSIX bytes**, not a differently signed test copy.
The private key is never exported, bundled or uploaded; cleanup removes its exact
certificate, trust entry and key. The EXE remains unsigned. This is a development/
Store-upload artifact, not a publicly trusted or generally sideload-ready package.

Full runtime measurements cover MSIX installation and installed payload parity,
real Windows package identity via supported activation, rendered screenshots/DOM,
restart persistence, simultaneous EXE/MSIX operation with separate isolated data,
uninstall and certificate cleanup. Offline measurements require exact
program/service/package-SID firewall scopes, successful target-bound online probes,
initial and final denial probes, and runner control-plane checks. An independently
armed watchdog restores owned rule/profile state on timeout; normal cleanup is
mandatory before upload. Failures remain incomplete.
Effective rule checks and watchdog cleanup checks flush separate typed
`isolation-diagnostics.jsonl` and `isolation-watchdog-diagnostics.jsonl` journals
under the runtime `qa\` directory before asserting/refusing removal. These retain
raw CLR/CIM field types, values, filter cardinalities, read errors and exact
differing fields; native values are not guessed or silently normalized.
Before enabling isolation, the disposable runtime now creates two disabled,
watchdog-owned rules using the existing exact native PowerShell path and the
manifest-derived package SID. It journals omitted `-Package` and explicit SID
creation/readback in both PersistentStore and ActiveStore before asserting either
result. Missing rows/properties, non-String CIM Package types, arrays and SID
mismatches fail closed. Cleanup still ignores only the enabled state, not scope.

Microsoft documents [Package as a scalar CIM string/SID](https://learn.microsoft.com/en-us/windows/win32/fwp/wmi/wfascimprov/msft-netapplicationfilter),
[`-Package` as an optional SID parameter with default None](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule?view=windowsserver2025-ps#-package),
and [WFP ALE_PACKAGE_ID as FWP_SID](https://learn.microsoft.com/en-us/windows/win32/fwp/filtering-condition-identifiers-).
These sources do **not** establish null-to-`Any` equivalence. Actual disposable
run 47544996190 measured both requests in both stores: omitted `-Package` returned
a PRESENT CIM String with null CLR type/value; the explicit manifest-derived SID
returned that exact scalar System.String. Tank accepted the instrumentation, not
installed efficacy or cleanup (the old `Any` marker still refused omitted cleanup).
The runtime now records separate explicit `packageIntent: omitted|sid` requests:
omitted requires a present typed-null Package and an exact executable scope;
SID intent requires a present CIM String with the exact scalar SID. Unknown/missing
intent, missing fields, wildcard/array/empty/wrong SID values and read failures
never imply omission. Raw values are unchanged, not normalized.

Both disabled roundtrips remain mandatory before isolation. Parent removals and
SYSTEM rollback revalidate scope in both stores before removing the exact owned
persistent row, then prove absence through successful reads of **both** stores.
Read errors, asymmetric/duplicate rows or remaining rules fail restoration.
The release verifier requires this explicit intent/readback contract, both-store
removal receipts and the unchanged actual initial/final package `-138` and native
host WSA10013 denial gates. The next reviewed canonical `windows-2022` full run
must still prove native efficacy, verified rollback and independent EXE/MSIX
installed acceptance; source changes and local mocks do not prove these outcomes.
These raw observations still require independent Tank acceptance: a green
workflow is not paired installed acceptance or final delivery.

The packaged network probe uses a separately owned Electron `WebContentsView`,
not the production UI frame (whose `connect-src 'self'` remains unchanged).
It requires private automation, the explicit owned-probe flag and a fresh
process-bound capability. Its in-memory session permits only the nonce-bound
diagnostic renderer request; a hashed script performs credentialless, uncached
fetch to the approved GitHub API endpoint. Recorded target/frame/renderer and
caller provenance bind that actual request. A raw CDP numeric result only
corroborates it: online HTTP200 and initial/restarted `-138` require matching
renderer outcomes, never CSP/timeout normalization. Owned context/session cleanup
is mandatory. Local mock/synthetic-context checks are not installed WFP acceptance;
the repaired protected source still requires Tank review and a fresh full VM run.

Once Tank commits the dedicated exact-hash installed-acceptance attestation
and the bound raw report is restored at its exact ignored `qa\` path, deliver
accepted final files without requiring website publication:

```powershell
npm run release -- --finalize=qa\.release-staging-<token> --acceptance=.squad\agents\tank\<attestation>.json --target=full --artifacts-only
```

This verifies the same acceptance gates and promotes only to `release\<version>\`,
retaining the candidate and previous releases. It reports both final hashes/sizes;
missing acceptance still fails. Omitting `--artifacts-only` preserves the existing
finalize-and-publish behavior. Neither mode upgrades development trust or implies
Store submission.

Update only the version number with:

```powershell
npm run version:major
npm run version:minor
npm run version:patch
```

Each command updates `package.json` and both root `package-lock.json` version fields, then exits 0. It does not build a setup and does not commit. The worktree must be clean.

The full candidate workflow requires a fresh Tank schema-3 approval
of an already versioned source commit, then delegates packaging to the canonical deploy
workflow with the same approval. It does not bump during that packaging. Unknown flags,
and any mix of `--bump` with `--approval`, `--target`, `--build`, `--zip`, `--install`, or
`--dry-run`, fail before any write. Direct `node scripts\deploy-release.mjs` is not a
second public completion path.

```powershell
npm run release -- --approval=.squad\approvals\<fresh-approval>.json
```

Version selection, if retained on this same entry, is a separate mode and is not release
completion:

```powershell
npm run release -- --bump=patch
```

`--bump=minor` and `--bump=major` are the other kinds. That mode must not be combined
with approval or packaging flags, must not auto-commit, must not spawn packaging, and
must not exit 0. Packaging with `--zip` is rejected until independent installed
acceptance; `--install` is disabled and fails before writes. `/D` only changes a
directory, not the per-user registry GUID, and is not isolation. Actual installer
acceptance must be performed independently in disposable Windows, never this account.

Direct `node scripts\release.mjs` is internal. It rejects bypass before work unless it
receives the deploy-owned release-lock token and consumes a matching one-use capability. Capability issuance is private to a
process whose immutable OS command line identifies the canonical realpath
`scripts\deploy-release.mjs`; importing the module, changing `process.argv`/environment,
or running a wrapper/renamed copy cannot mint one. The consumer verifies both canonical
process images/entry scripts, PID creation identities, actual parentage, the active lock,
and its random 256-bit token before packaging. It materializes every file in the
approved target commit from Git object bytes into an owned, read-only canonical source
staging directory under root `qa`. It performs a fresh `npm ci` there from the committed
`package-lock.json` under an empty staged home/config, staged npm/Electron/builder
caches, a single lockfile registry origin, and a scrubbed environment with no inherited
`NODE_PATH`, npm prefix/config, workspace, credential, or proxy variables. No live
`node_modules` link or path is used. TypeScript, Vite, ASAR, and electron-builder are
resolved and hashed only below staged `node_modules`.

The complete dependency/cache file, size, mode, and content inventory is recorded.
Windows ACLs make dependencies read/execute-only before any build. After non-promotable
cache priming, its verified cache is also made read/execute-only;
Vite's runner config loader avoids its normal `node_modules/.vite-temp` write. The
locked inventories are reverified after packaging, so direct writes, replacement,
hardlinks, reparse points, path swaps, and package-binary substitution either fail or
reject promotion. Live worktree changes therefore cannot enter build output. The staged
source tree is independently hash/type/path checked before and after build and packaging,
then specifically removed. The isolated workflow performs one final build
followed by NSIS packaging (and sequential MSIX packaging for `--target=full`).
It verifies packaged preload and automation files, extracts MSIX only for the full
target, and launches staged Demucs with `ELECTRON_RUN_AS_NODE`. All fresh builds,
cache priming, fixtures, extraction, and runtime evidence stay under root `qa`.
Neither target runs the installer or uninstaller. Candidate provenance says
`verdict: CANDIDATE`, `publishable: false`, and records silent install, rendered UI,
ARP, and uninstall acceptance as `unexecuted`, separately from build/runtime checks.

Release approval uses two commits. Commit the product/release implementation first
(the **target commit**). Tank then reviews that exact commit and creates a second
**approval commit** containing only `.squad/approvals/`,
`.squad/agents/tank/`, and `.squad/decisions/inbox/` records. The canonical reviewer and
committer policy is source-controlled at `.squad/reviewers.json`; local Git configuration
is not authorization. The approval commit author must exactly be the configured Tank
identity. Its committer must exactly be either Tank or the configured project maintainer,
allowing the maintainer to commit a reviewer-produced record. Its terminal trailer block
must contain exactly one `Reviewed-by: Tank <tank@squad.local>` and exactly one
`Reviewer-Role: independent-release-reviewer`. Prefixed, suffixed, case-varied,
Unicode-confusable, duplicate, conflicting, or substring matches are rejected.
Approval JSON is
fail-closed and has exact fields: `schemaVersion: 3` for new full releases,
`kind: "karaoke-release-approval"`, reviewer `{ identity: "Tank", role:
"independent-release-reviewer" }`, `verdict: "APPROVE"`, exact `packageVersion`,
four-part `msixVersion` for full packaging, current branch and full 40-character `targetCommit`, protected-source
`sha256` and `fileCount`, `createdAt`, `expiresAt`, and one or more evidence entries.
Each evidence entry has exactly `name`, a Tank-owned repository-relative committed `path`,
SHA-256, `status: "passed"`, equal positive `passed`/`total`, and `createdAt`. The
reviewer creates this envelope from their committed reports; release/deploy commands
only validate it and never fabricate approval. Evidence reports repeat and bind the
reviewer, role, APPROVE verdict, status, counts, and timestamp. Unknown fields, wrong
parent, product changes in the approval commit, path escapes/case tricks/ADS, dirty,
ignored, untracked, symlink/reparse, or detectably hardlinked records, stale timestamps,
unsafe or ambiguous Git clean/smudge/process/encoding/ident transforms, non-explicit
text/EOL policy, physical path case/normalization aliases, and any identity/hash/source
mismatch are rejected. Approval/evidence JSON is parsed and hashed from its canonical
committed Git blob; Git's attribute-aware index/worktree comparison permits only
explicitly declared legitimate checkout EOL representation differences. Protected packaged source at the
approval commit must be content-identical to the target parent.

The optional approval field `target` is exactly `"full"` or `"exe"`; omission
retains legacy full behavior. EXE-only approval must explicitly say `target: "exe"`
and `msixVersion: null` (schema 3), or the existing schema-2 `appxVersion: null`.
Schema-2 full approvals and historical APPX attestations remain historical evidence,
not authority to build or promote new MSIX candidates. A full approval cannot authorize an EXE-only candidate, or
vice versa. Target binds the public/deploy/child arguments, one-use capability,
approval, artifact inventory, and provenance. Empty, duplicate, unknown targets,
target without explicit approval, or target combined with version mutation reject.

The deploy-to-packager handoff is bound to the active deploy-owned release lock and its
separate one-use random token as well as deploy/child process identities/start times,
OS command lines/images and parent relation, approval HEAD, source, version, target, operation,
and expiry. The capability is atomically consumed before packaging; replay, missing or
wrong tokens, stale PID identities, and forged parent command lines fail closed. Handoff
environment values are deleted from the low-level process immediately after consumption.

Protected-source identity hashes file paths and contents across application source,
all production/shared scripts, package metadata/lockfile,
build/configuration, and canonical skills. In-operation stability additionally records
byte lengths and modification times. Artifact provenance is bound to the approved
canonical staging aggregate; live-worktree stability remains a separate defense and is
not the source consumed by compilers or packagers. Provenance additionally binds
`package.json` and `package-lock.json` hashes, npm/Node executable hashes and versions,
the dependency/cache aggregates and counts, registry origin, resolved tool paths/hashes,
mutation protection, and post-package verification.

The internal deploy orchestrator never installs and never promotes a packaging
candidate as final. Reusing a final installer requires current
version, source, approval, provenance, hashes, Store package identity, ASAR contents, and
secret-scan results and independent installed acceptance to match exactly. Internal
friend archives, if a separately accepted final exists, remain under root `qa`.
Candidate failures leave existing `release`, ZIP, installation, and user data untouched.
The packaging workflow never publishes. The public release entry publishes only after
the independent installed-acceptance gate, as described above; it never signs, changes
the version during completion, enables private automation, or submits to the Store.

Staging verification extracts MSIX only for the full target and launches Demucs
with `ELECTRON_RUN_AS_NODE` against a generated short WAV. This does not prove
installed behavior. This runtime gate verifies that Demucs, Mediabunny, its
MP3 encoder, ONNX Runtime, and generated stems work from the ASAR-unpacked layout. The
first transcription downloads the selected Whisper model into the app's private data
directory; future processing works offline.

Final verification/promotion requires `verdict: APPROVE`, `publishable: true`, and
`installerAcceptance: { status: "passed", path, sha256 }` referencing a new,
clean, canonical committed Tank process attestation (not runtime QA). Its dedicated
commit must be the sole child of the candidate's source-approval commit, change
only Tank evidence paths, and
carry the same independent reviewer identity/trailers. Attestation schema version 1,
kind `karaoke-installer-acceptance-attestation`, records `verdict: "APPROVE"`,
`status: "passed"`, reviewer identity/role, packageVersion, target, sourceCommit,
sourceApprovalCommit, sourceApprovalSha256, and fresh createdAt after packaging and
not before the runtime report. Its `artifacts` array binds every verified candidate's
exact `{ name, sha256, bytes }`, sorted by name (EXE, plus MSIX for new full releases).
Its `evidence: { path, sha256, bytes }` binds the exact raw runtime report under
ignored, untracked root `qa/`. Missing, changed, tracked, noncanonical, linked,
reparse, escaped, or unsafe Git-attribute evidence fails closed; path alone is
never acceptance. Keep runtime reports, screenshots, and other QA out of Git.
Runtime report kind remains
`karaoke-installer-acceptance`; it binds reviewer/role, APPROVE/passed, package
version, target, `sourceCommit`, `sourceApprovalSha256`, exact `installerSha256` and
`installerBytes`, fresh `createdAt` after packaging, disposable-Windows environment
(`kind: "disposable-windows"`, `isolatedFromLiveAccount: true`), and passed
`checks.silentInstall`, `checks.renderedUi`, `checks.arp`, `checks.uninstall`.
For new full releases it must also bind `msixSha256` and `msixBytes`, with passed
`checks.msixInstall`, `checks.msixRenderedUi`, `checks.msixOffline`,
`checks.msixRestartPersistence`, `checks.msixUninstall`, `checks.exeMsixCoexistence`,
and `checks.separateDataLocations`. EXE acceptance alone cannot approve MSIX.
The packaging commands do not create this evidence or finalize candidates.
No disposable environment has been validated for this candidate; installer acceptance
and publication remain blocked. A separately authorized GitHub-hosted Windows job
could provide a disposable guest, but must first prove rendered guest UI as well as
silent install, ARP, and uninstall against the exact candidate hashes. No current
workflow independently approves that acceptance. Development signing is explicitly
recorded; trusted public signing and Store acceptance remain separate external gates.

## Microsoft Store package

The full flow produces `Karaoke Studio-Setup-<version>.exe` and
`Karaoke Studio-Setup-<version>.msix` from the same isolated build. The website
continues to deliver only the unchanged EXE URL layout; no unsigned MSIX public
download or sideload-installability is claimed.

The pinned electron-builder 26.15.3 `appx` **build target** supports a literal
`build.appx.artifactName: "${productName}-Setup-${version}.msix"`. It invokes
Microsoft **MakeAppx `pack /f <mapping> /p <output>.msix`**, not a file rename.
Only that target uses `--config.toolsets.winCodeSign 1.1.0`, selecting the
checksum-pinned Windows SDK 10.0.26100.0 kit from the isolated builder cache.
The NSIS command/configuration and website EXE path remain unchanged.
No globally installed SDK, external PATH tool, or live dependency fallback is used.
The cache is inventoried and ACL-locked before the final build; provenance records
the resolved x64 MakeAppx path/hash and kit archive checksum. Package inspection
checks the actual manifest, publisher/name/version/architecture/application entry,
assets, content types, every mapped 64-KiB SHA-256 block, and payload coverage.
See [Microsoft MakeAppx documentation](https://learn.microsoft.com/en-us/windows/msix/package/create-app-package-with-makeappx-tool).

New provenance has `schemaVersion: 2`, with `storePackageFormat: "msix"` for full
or `null` for EXE-only. Unversioned provenance still means historical APPX/full or
EXE-only, never MSIX; unknown schema/format combinations and approval/format mismatches
fail closed. Historical records and accepted 0.4.3 installer bytes are not rewritten.

Before full packaging, configure **existing** `build.appx.identityName` and
`build.appx.publisher` from the reserved Partner Center identity, together with the
approved application/display metadata. The supplied reserved values and authorized
1.0.0 version above replace the historical `KaraokeStudio`/`CN=ms` placeholders;
fresh source and exact installed-artifact acceptance are still required. The Store's four-part version
uses revision zero, 16-bit components and nonzero major; historical `0.4.3` is not
silently bumped. Version/identity changes require reviewed source and fresh approval.
Then run the same isolated release:

```powershell
npm run release -- --approval=.squad\approvals\<fresh-approval>.json
```

Before publishing, add production icons, privacy/support URLs, Store screenshots, age ratings, and license notices for the bundled AI models and media components.

For a **Store EXE/MSI listing**, submit `/S /currentuser` as the silent installation
parameters. Microsoft requires a standalone offline installer, silent installation
(UAC is allowed), no unrelated bundled software, an immutable versioned direct HTTPS
download URL, and trusted-CA code signatures on the installer **and every PE file**.
The retained local download links above are not Store submission URLs; no hosted
copy of those local 0.3.5–0.3.7 candidates is claimed. The separately pinned upstream
0.4.0 website download is described in the website section, not verified by these
historical local checks. Unsigned EXE candidates cannot be submitted through this route.
See [Microsoft's EXE/MSI package requirements](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/app-package-requirements)
and [electron-builder's NSIS customization guidance](https://www.electron.build/docs/nsis).

The **MSIX Store route is separate**: Microsoft signs/re-signs MSIX packages during
Store publishing after certification; purchasing a CA certificate is not required
for this route. Unsigned upload packaging is not a sideload-ready package or Store
certification. See [Microsoft's MSIX requirements and Store signing](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements).
EXE/MSI Store submissions still require their own trusted signatures.
EXE and MSIX are separate installations with separate packaged identity/data locations;
there is no automatic migration or shared-data promise. Fresh independent acceptance
on authorized disposable Windows must prove both formats, offline installation,
restart/persistence, coexistence, isolated data and uninstall behavior before distribution.
Do not install/register packages, run custom NSIS tools, or alter the live installation
on this shared workstation. No packaging, signing or submission is authorized by
implementing this support. Whisper's first-use model
download is app runtime behavior, not an installer download; setup itself must remain
offline. Partner Center identity, listing/capability/certification checks and fresh
package-backed acceptance remain unresolved release/submission gates.

## Packaged QA

QA tests, fixture generators, and newly generated evidence are local-only under
ignored root `qa\`; runners are not distributed through Git or npm scripts. Existing local suites were migrated
from `scripts\` to `qa\scripts\`, with generated evidence archived in `qa\artifacts\`.
Migrated runners default to fresh `qa\runs\` output and `qa\fixtures\` inputs
instead of reusing archived profiles whose embedded source paths may be stale.
A fresh checkout must obtain or create its local QA separately; package/release
automation does not depend on these ignored files. Follow
[artifact hygiene](.copilot/skills/test-artifact-hygiene/SKILL.md) before running tests.

Packaged private automation is disabled by default and is enabled only by the explicit `--enable-private-automation` process flag. When the local suite is available, the harness drives the rendered Add Songs button and native Windows file dialog, runs local AI processing, and exercises all four playback modes:

```powershell
node qa\scripts\create-qa-fixtures.mjs
node qa\scripts\qa-harness.mjs --app "release\win-unpacked\Karaoke Studio.exe" --process
```

Preflight the selected runner's individual inputs and outputs first. Historical
evidence retains its original embedded paths and is not fresh release approval.
Historical canonical release-approval evidence remains tracked unchanged, and
absolute-path-bound legacy release fixtures remain ignored in place where moving
them would invalidate references; these are outstanding migration exceptions, not
proof that all historical QA artifacts have been relocated.
