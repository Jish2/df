# Global agent instructions

These apply in every repo and on every machine. A repo's own AGENTS.md adds to them.

- Commit messages and PR titles use Conventional Commits unless the repo says otherwise.
- The Mac mini ("mini") is remote and always on: an SSH breakage means a physical visit. Ask before installing anything on it, and follow `~/.config/nix/FLEET.md` before changing its system config.
- Repos keep agent instructions in `AGENTS.md`, with a `CLAUDE.md` next to each that contains only `@AGENTS.md`.
- When you learn something the next agent needs, put it at the first place that would catch it:
  1. a check (test, lint rule, script guard or repo setting);
  2. a short comment where the mistake happens;
  3. the doc, runbook, skill or ADR for that area;
  4. a nested `AGENTS.md` for a rule about one folder;
  5. the repo's root `AGENTS.md`, only for costly or outward-facing actions, traps where the obvious command is wrong, and the user's process.
  Pointers name the task that triggers them. Don't append to a root file what a lower level can hold.
