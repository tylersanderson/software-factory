---
section: Added
---

validated per-change changelog fragments under `changelog.d/` replace concurrent edits to a shared Unreleased `CHANGELOG.md` section. Each fragment declares its changelog section in front matter and carries one consumer-oriented entry; release preflight validates fragment filenames, section metadata, content, and duplicates offline, and maintainers compose the dated release entry deterministically (canonical section order, then fragment id order) with `npm run changelog:compose -- --date YYYY-MM-DD`, which inserts the entry and removes consumed fragments.
