---
section: Fixed
---

sequential interactive operator prompts now share one buffered line reader (`openOperatorPrompt`), so answers that arrive before the next prompt is awaited are no longer dropped, including in `pr approve`.
