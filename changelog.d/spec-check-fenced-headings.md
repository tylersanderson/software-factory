---
section: Fixed
---

`sfactory issue spec-check` section detection now skips headings inside fenced code blocks, so a specification that quotes markdown containing e.g. `## Goal` inside a fence no longer falsely satisfies the missing-section advisory.
