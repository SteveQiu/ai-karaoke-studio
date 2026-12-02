# Mouse - Project context

## Role

Result Verifier, added 2026-12-02. Canonical verification instructions:
`.copilot\skills\publication-verification\SKILL.md`.

## Learnings

- `docs\` maps to `https://steveqiu.github.io/ai-karaoke-studio/`, not a public
  `/docs/` segment. Verify the actual static-server result after every publication.
- Store URLs must start with
  `https://steveqiu.github.io/ai-karaoke-studio/downloads/`. GitHub release download
  URLs redirect and are not acceptable submitted URLs for this project.
- Website layout commit `db81590a690423db61a88725ef839925fb6132a4` introduced
  `versionedFrom` delivery while retaining the local plain EXE. The public mutable
  alias was retired to avoid publishing a duplicate large installer.
- Historical reference only: Pages run `46858533550` deployed the versioned 0.4.3
  installer at `downloads/v0.4.3/Karaoke.Studio-Setup-0.4.3.exe`. Independent complete
  GET observed HTTP 200 without redirects, 467276707 bytes, SHA-256
  `3de73616b34830db72eb31bdb48ebe76631df3146ec2a4352ce5968ed0938af7`.
  The local receipt was `qa\live-pages-0.4.3.json`; local QA is not shipped and may
  be absent elsewhere. These observations are not fresh evidence for another run.
- The 0.4.3 installer was unsigned when last inspected. Website publication was
  not Microsoft Store approval. Reinspect actual signatures rather than treating
  the original portal's code-sign report as current.
- Retained installers already occupy most of the Pages budget. Recompute the
  actual budget before future releases; never silently remove immutable paths.
