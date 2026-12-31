---
section: Added
---

`SkillFrontmatter` now exposes the parsed optional `argument-hint` value as `argumentHint?: string`, so programmatic consumers of `parseSkillFrontmatter` no longer need to re-parse the `raw` frontmatter string to read a skill's declared argument hint.
