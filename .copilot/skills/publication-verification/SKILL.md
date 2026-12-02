---
name: "publication-verification"
description: "Mandatory independent verification of published releases, public static-server paths, and Microsoft Store EXE/MSI readiness."
domain: "release"
confidence: "high"
source: "user publication-verification directive and Microsoft Learn"
---

# Publication result verification

## Ownership and scope

Mouse independently verifies results after the publisher finishes. Do not repair
the product, change expected hashes, edit the index, publish, or approve your own
implementation. Return failures to the coordinator and the responsible engineer.
Mouse does not replace Tank's source approval or installed-acceptance authority.

Read root `AGENTS.md` and the test-artifact-hygiene skill before creating or running
QA. All verification scripts, downloaded files, fixtures, logs, and receipts belong
only in ignored, untracked root `qa\`, with exact-path preflight and handoff checks.
Ignored local helpers may be absent in another checkout; their absence is not a pass.
Use supported existing tools or create a compliant local verifier, never a shared
automation dependency on ignored QA.

Classify artifacts by purpose before reporting a placement violation. The production
Pages deployment payload in runner temporary storage is a release/site artifact, not
QA merely because its hashes are verified. Do not flag it as QA leakage or move it
without evidence that it is QA-only. Likewise, unfinished process-documentation
changes do not invalidate an already published, independently accepted binary;
report their persistence status separately and never claim they are deployed.
Shared instructions must be committed and pushed before a clean remote clone can
be expected to load them.

## Static-server contract

| Resource | Location |
|---|---|
| Local website source | `docs\` at the current repository root |
| Public website root | `https://steveqiu.github.io/ai-karaoke-studio/` |
| Public download page | `https://steveqiu.github.io/ai-karaoke-studio/downloads/` |
| Local download registry | `docs\downloads\releases.json` |
| Local latest metadata | `docs\downloads\latest.json` |
| Local physical latest EXE | `docs\downloads\Karaoke.Studio-Setup.exe` |
| Submitted Store URL prefix | `https://steveqiu.github.io/ai-karaoke-studio/downloads/` |
| Versioned public installer | `downloads/v<version>/Karaoke.Studio-Setup-<version>.exe` below the public root |

`docs` is not a public URL segment. Do not guess paths from a release-asset name.
Resolve the generated `latest.json` URL relative to the public `downloads/` URL
and compare it with the requested, independently accepted version.

The local plain EXE is not the public delivery contract. In the versioned layout
the public mutable `downloads/Karaoke.Studio-Setup.exe` alias is retired.
`versionedFrom` in the registry selects retained versioned delivery; preserve that
cutoff and every existing immutable pin. Stage each distinct binary once.
Respect `MAX_SITE_BYTES` and `pagesBudget` in `scripts\website-downloads.mjs`;
capacity exhaustion is a release failure, not permission to drop old URLs.

The production flow is `.github\workflows\pages.yml` ->
`scripts\prepare-pages.mjs` -> verified Pages artifact -> deployment.
`scripts\publish-website-release.mjs` verifies the accepted publication;
`scripts\local-website-downloads.mjs` preserves atomic local EXE/metadata consistency.
Local `scripts\serve-docs.mjs` preview is useful but never substitutes for the
public static server.

## Release and live-publication procedure

1. Establish scope and trusted expectations first: requested version, accepted EXE
   size/SHA-256, original app source/approval/installed-acceptance references, and
   website deployment commit/run. Inspect the actual records, not a prior summary.
   Never derive both the expected and observed hash solely from live metadata.
2. For a new app release, require the canonical source, artifact, provenance, and
   independent installed-acceptance gates; candidate/build completion is not release
   completion. For a website-only change, verify reuse of the exact previously
   accepted binary and identify its original build separately from the website
   commit. That does not authorize rebuilding, changing same-version bytes, or
   bypassing current release approval guards.
3. Confirm the deployment corresponds to the intended pushed website commit and
   completed successfully. A push or green workflow alone does not pass this gate.
4. Request the **exact submitted installer URL** with redirects disabled
   (`redirect: 'manual'` or `'error'`, never automatically follow). Require HTTPS,
   the required prefix, HTTP 200, no redirect, and a real EXE response. A 404, 3xx,
   HTML error page, expiring signed URL, or ignored version-query trick fails.
   GitHub release URLs may be fetch sources for the publisher, not Store URLs.
5. Perform a complete GET, not just HEAD, a range, an MZ prefix, or metadata checks.
   Stream all bytes, require the executable header, exact accepted byte count and
   SHA-256, and reject truncation or excess data. Request `Accept-Encoding: identity`
   when comparing Content-Length to executable size: compressed transfer length is
   not the decoded file length. Cancel safely on mismatch; never run the EXE.
6. Fetch the live download page, `latest.json`, and `releases.json`. Check requested
   version, accepted size/hash, canonical resolved link, and generated page content.
   Cache-busting is allowed for page/metadata probes, not as fake installer versioning.
   Verify previously retained versioned download paths still exist. The local plain
   EXE must also match the accepted version's size/hash and generated local metadata.
7. Record fresh observations and failures under `qa\`. A propagation delay is
   pending/failed verification until an actual later request passes; do not report
   success while the required public URL is still 404.

## Microsoft Store EXE/MSI readiness

Consult the current official requirements on each Store-readiness assessment:

- https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/app-package-requirements
- https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/package-validation-pre-check
- https://learn.microsoft.com/en-us/windows/apps/publish/store-policies

Treat EXE/MSI and MSIX/APPX submission rules separately. For this site's EXE:

- **Delivery:** a standalone `.exe` or `.msi` at a direct, versioned HTTPS URL.
  Submitted bytes must never change; updated bytes require a new versioned URL.
  Apply this repository's stricter zero-redirect URL contract.
- **Signing:** inspect Authenticode on the actual accepted installer and **every**
  bundled PE file. Require valid signatures chaining to a CA in Microsoft's Trusted
  Root Program, not just a certificate's presence, an unrelated signed build,
  a historical portal check, or a self-signed certificate. `NotSigned` is a blocker.
- **Silent installation:** verify the actual submitted, case-sensitive arguments
  against the same SHA-256 binary. The accepted NSIS command uses `/S /currentuser`;
  confirm the current accepted evidence before recommending it. Observe owned UI
  from startup, including CRC progress; only the UAC prompt is permitted by the
  cited silent-install requirement. Check completion/exit status and real install
  effects. Merely seeing `/S` in configuration is not runtime proof.
- **Registration and bundleware:** check Add/Remove Programs name, publisher, and
  version against approved product metadata, plus uninstall/quiet-uninstall entries
  where required by the packaging contract. Compare before/after product inventory
  and payload: no unrelated products, bundled offers, or unexpected system changes.
- **Offline setup and safety:** verify setup is not a downloader stub and does not
  fetch installation bits. Check the real payload and available malware evidence;
  do not call historical malware results fresh scans.
- **Normal installer behavior:** preserve the ordinary wizard, real Next-to-directory
  navigation and Cancel behavior; silently suppressing the entire normal wizard is
  not an acceptable fix. Verify uninstall behavior through bound runtime evidence.
- **Submission scope:** when asked to assess a submission, also verify its declared
  architecture, supported OS/languages, product/listing/privacy information, and
  actual Partner Center validation state. Report inaccessible portal or policy
  checks as unverified. MSIX/APPX package-identity rules are not EXE/MSI publisher
  registration rules, and a package precheck is not a full Store policy review.

This is a shared Windows workstation: never execute NSIS, installer/uninstaller
binaries, custom compiler/stubs, or mutate the live installed application for QA.
Read-only signature/file inspection is allowed. Use exact-hash, independently
accepted disposable-Windows evidence for runtime checks; when fresh execution is
needed, route it to Switch/Tank on an authorized disposable runner. Missing or
unbound evidence stays NOT VERIFIED/BLOCKED, never PASS.

Partner Center's unchanged-package warning requires a genuinely updated binary or
appropriate changed silent-install parameters before rerunning validation. Do not
invent meaningless flags, mutate a submitted same-version binary, or claim changing
a page or its query string changes the package. Separate Manage Packages validation
results from actual Microsoft certification/submission status.

## Verdict and evidence

Report separately: **release integrity**, **live website publication**, and
**Microsoft Store readiness**. Use PASS, FAIL, BLOCKED, or NOT VERIFIED with an
explicit scope. Passing website delivery cannot turn unsigned or untested software
into a Store-ready package. Claim Store submission/certification only from actual
Partner Center evidence; never infer it from your precheck.

Include: verification time; requested version; original app build and website
commit/run references; exact requested and observed URLs; HTTP status and redirect
behavior; actual full byte count/SHA-256 versus accepted expectations; live page and
metadata findings; local EXE consistency; retained-path/capacity observations;
installer and bundled-PE signing results; each runtime check's evidence reference
and freshness; unperformed checks; blockers; and the ignored local receipt path.
Record paths and technical results, never credentials, signed asset tokens,
personal machine information, or captured private media.
