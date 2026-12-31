# Global agent instructions

- Commit messages and PR titles use Conventional Commits unless the repo says otherwise.
- Browser tests launch Playwright's own Chromium, never the installed Google Chrome: Chromes that tests had closed got stuck and nearly filled the Mac's process limit.
- Put a lesson for the next agent where it will be seen: a check if one can catch it, else a comment at the trap, else that area's doc. A root `AGENTS.md` only takes costly or outward-facing rules.
