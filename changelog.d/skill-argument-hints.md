---
section: Added
---

workflow skills now declare an `argument-hint` frontmatter field and an explicit Input statement so slash-command arguments such as `/factory-run 123` or `/factory-triage #45` are reliably interpreted as the issue or PR number the workflow operates on, with bare integers always resolving to that number instead of prompting the agent to ask.
