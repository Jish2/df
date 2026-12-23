# Tab History

A manifest 3 Ardia plugin that adds NeoVim-style tab selection history, modeled on Satori's
`ZenTabHistory`.

It keeps a running list of the tabs you select and lets you walk back and forward through that list.
History is browser-wide, so a step can land on a tab in another window and bring that window forward.
Normal and private windows keep separate lists, and the list holds up to 100 entries.

## Commands

| Command | Keys |
| --- | --- |
| Go Back in Tab History | Ctrl+I |
| Go Forward in Tab History | Ctrl+O |

The shortcuts start unbound in Satori's keyboard shortcut migration, so this plugin binds them.
On Windows and Linux, Ctrl+O otherwise opens a file; the plugin takes it while enabled.

## Behavior

- Selecting a tab records it. Going back and then selecting a tab from there drops the forward entries.
- Tabs that were closed or are no longer live are skipped while walking.
- The history lives in memory for the current Ardia session and resets when the plugin is reloaded or
  Ardia restarts.
- If another tab selection lands while a jump is waiting for the window to come forward, the plugin
  ignores it until the jump finishes.

## Install

Copy this folder to `~/.config/ardia/plugins/tab-history`, then turn it on in
Settings › Plugins › Plugin Access after reviewing what it gets.

## Test

```sh
node --test ~/.config/ardia/plugins/tab-history/test/history.test.ts
```
