local ok, vscode = pcall(require, 'vscode')
if not ok then
  return
end

local function setup_vscode_plugins()
  local lazypath = vim.fn.stdpath 'data' .. '/lazy/lazy.nvim'
  if not (vim.uv or vim.loop).fs_stat(lazypath) then
    local lazyrepo = 'https://github.com/folke/lazy.nvim.git'
    local out = vim.fn.system { 'git', 'clone', '--filter=blob:none', '--branch=stable', lazyrepo, lazypath }
    if vim.v.shell_error ~= 0 then
      vim.notify('Failed to bootstrap lazy.nvim for VSCode mode:\n' .. out, vim.log.levels.ERROR)
      return
    end
  end

  vim.opt.rtp:prepend(lazypath)

  local lazy_ok, lazy = pcall(require, 'lazy')
  if not lazy_ok then
    return
  end

  -- Keep VSCode mode minimal: only load textobject support needed for `viq`.
  lazy.setup {
    {
      'echasnovski/mini.nvim',
      config = function()
        require('mini.ai').setup()
        require('mini.surround').setup()
      end,
    },
    {
      'folke/flash.nvim',
      event = 'VeryLazy',
      opts = {},
      keys = {
        {
          's',
          mode = { 'n', 'x', 'o' },
          function()
            require('flash').jump()
          end,
          desc = 'Flash',
        },
        {
          'r',
          mode = 'o',
          function()
            require('flash').remote()
          end,
          desc = 'Remote Flash',
        },
        {
          'R',
          mode = { 'o', 'x' },
          function()
            require('flash').treesitter_search()
          end,
          desc = 'Treesitter Search',
        },
        {
          '<c-s>',
          mode = { 'c' },
          function()
            require('flash').toggle()
          end,
          desc = 'Toggle Flash Search',
        },
      },
    },
  }
end

setup_vscode_plugins()

local map = function(mode, lhs, rhs, desc)
  vim.keymap.set(mode, lhs, rhs, { silent = true, noremap = true, desc = desc })
end

-- init.lua returns before requiring core/options when vim.g.vscode is set, so the
-- leader and timeout set there never apply here. Without these the leader is the
-- default `\` and timeoutlen stays at Neovim's 1000ms, which makes a space leader
-- feel laggy: every <space> waits the full second for a possible mapping.
vim.g.mapleader = ' '
vim.g.maplocalleader = ' '
vim.o.timeoutlen = 300

-- Keep common Neovim motions/operators, but route IDE actions to VSCode.
map('n', '<leader>sf', function()
  vscode.action 'workbench.action.quickOpen'
end, 'Search files')

map('n', '<leader>sg', function()
  vscode.action 'workbench.action.findInFiles'
end, 'Search text in files')

-- PR/SCM Changes views are VSCode's multi-diff editor: each file is a virtual
-- document (`pr:` fetched from GitHub, `git:` from local objects) and the rest of
-- the files live in the multi-diff widget, not in this Neovim buffer. Consequences:
--   * `{` / `}` are paragraph motions over this one buffer, so they can never
--     reach the next file.
--   * No language server attaches to `pr:`/`git:` (the TS selector is file,
--     untitled, walkThroughSnippet, vscode-notebook-cell, vscode-chat-code-block),
--     so `gd`/`gf`/`gh` have no provider and silently do nothing. Native `gf` is
--     worse than useless there: with no real path it treats the text under the
--     cursor as a filename and errors with E447 "Can't find file in path".
-- VSCode's change navigation walks hunks *and* wraps into the next/previous file.
local function is_change_view()
  local uri = vim.b.vscode_uri or ''
  return uri:match '^pr:' ~= nil or uri:match '^git:' ~= nil or uri:match '^review:' ~= nil
end

local function change_motion(dir)
  if is_change_view() then
    vscode.action(dir == 'next' and 'multiDiffEditor.goToNextChange' or 'multiDiffEditor.goToPreviousChange')
  else
    vim.cmd(('normal! %s'):format(dir == 'next' and '}' or '{'))
  end
end

map('n', '}', function()
  change_motion 'next'
end, 'Next change (wraps to next file) / paragraph forward')

map('n', '{', function()
  change_motion 'prev'
end, 'Previous change (wraps to previous file) / paragraph back')

-- The multi-diff editor is one continuous scroll surface: a single scrollable
-- element holds every file's diff stacked vertically and virtualizes the items.
-- Neovim, however, only ever sees the one inner editor it is attached to, and
-- ctrl-d/ctrl-f go through `editorScroll` on that inner editor. So they stop dead
-- at the file boundary and the page never feels continuous.
--
-- Driving the cursor instead makes VSCode's own cursor-reveal behaviour scroll the
-- outer surface across the item boundary: the cursor just keeps moving down
-- through the document and the viewport follows. So page motion becomes
-- "move N lines" rather than "scroll N lines".
local function scroll_view(down, lines)
  vscode.action('cursorMove', {
    to = down and 'down' or 'up',
    by = 'line',
    value = lines,
  })
end

local function viewport_lines()
  local ok, h = pcall(vim.api.nvim_win_get_height, 0)
  return ok and h or 40
end

map('n', '<C-d>', function()
  if is_change_view() then
    scroll_view(true, math.max(1, math.floor(viewport_lines() / 2)))
  else
    vim.cmd 'normal! \6\6'
  end
end, 'Half page down (continuous across files) / half page down')

map('n', '<C-u>', function()
  if is_change_view() then
    scroll_view(false, math.max(1, math.floor(viewport_lines() / 2)))
  else
    vim.cmd 'normal! \21\21'
  end
end, 'Half page up (continuous across files) / half page up')

map('n', '<C-f>', function()
  if is_change_view() then
    scroll_view(true, math.max(1, viewport_lines() - 2))
  else
    vim.cmd 'normal! \6\6'
  end
end, 'Page down (continuous across files) / page down')

map('n', '<C-b>', function()
  if is_change_view() then
    scroll_view(false, math.max(1, viewport_lines() - 2))
  else
    vim.cmd 'normal! \21\21'
  end
end, 'Page up (continuous across files) / page up')

map('n', '<C-e>', function()
  if is_change_view() then
    scroll_view(true, 1)
  else
    vim.cmd 'normal! \5'
  end
end, 'Scroll line down (continuous across files) / scroll down')

map('n', '<C-y>', function()
  if is_change_view() then
    scroll_view(false, 1)
  else
    vim.cmd 'normal! \25'
  end
end, 'Scroll line up (continuous across files) / scroll up')

-- Neovim's ctrl-d/ctrl-f bindings are registered by the extension itself and win
-- over the ones above, so those are the realistic test. These two are unambiguous
-- extras: vim-style next/prev hunk, which VSCode itself binds but Neovim does not.
map('n', ']c', function()
  if is_change_view() then
    change_motion 'next'
  else
    vim.cmd 'normal! ]c'
  end
end, 'Next diff hunk')

map('n', '[c', function()
  if is_change_view() then
    change_motion 'prev'
  else
    vim.cmd 'normal! [c'
  end
end, 'Previous diff hunk')

map('n', '<leader>pf', function()
  vscode.action 'multiDiffEditor.focusFileList'
end, 'Focus changed-files list (j/k/gg/G, l or CR opens)')

-- Resolve the active diff buffer to the real file in the working tree.
--
-- `vscode.window.activeTextEditor` is NOT usable here: in the multi-diff editor the
-- active editor is the multi-diff pane, which is not a TextEditor, so that API
-- returns undefined. (The PR extension has the same caveat: pr.openModifiedFile
-- checks `tabGroups.activeTabGroup.activeTab.input instanceof TabInputTextDiff`
-- instead of reading activeTextEditor.) So resolve from the URI Neovim already has
-- rather than asking VSCode which editor is focused.
--
-- Both pr: and review: URIs carry the file path plus the repo root in the query:
--   pr:     query = {fileName, baseCommit, headCommit, prNumber, remoteName, ...}
--   review: query = {path, ref, commit, rootPath, ...}
-- uri.path is left exactly as constructed, so a repo-relative path needs rootPath
-- (or the workspace root) prepended, while an absolute one needs nothing.
local resolve_real_file = [[
(async () => {
  const uri = args.uri;
  let q = {};
  if (uri.query) {
    try { q = JSON.parse(uri.query); } catch {}
  }
  let file = q.fileName || q.path || uri.path || '';
  if (!file) return null;
  if (file.charAt(0) !== '/') {
    let root = q.rootPath;
    if (!root) {
      const folders = vscode.workspace.workspaceFolders;
      if (!folders || folders.length === 0) return null;
      root = folders[0].uri.path;
    }
    file = root.replace(/\/+$/, '') + '/' + file;
  }
  // Let VSCode encode the path (spaces, #, etc.) rather than concatenating
  // 'file://' by hand.
  return vscode.Uri.file(file).toString();
})()
]]

local function open_real_file()
  local uri = vim.b.vscode_uri
  if not uri then
    return false
  end
  local target = vscode.eval(resolve_real_file, { args = { uri = uri }, timeout = 5000 })
  if not target or target == vim.NIL or target == '' then
    return false
  end
  vscode.action('vscode.open', { args = { target } })
  return true
end

map('n', 'gd', function()
  if is_change_view() then
    -- A virtual diff document has no language server attached (its scheme is pr:
    -- or git:, which the TS selector excludes), so there is no definition to jump
    -- to. Open the real working-tree file instead; `gd` then works normally.
    if not open_real_file() then
      vim.notify('No working-tree file found for this diff', vim.log.levels.WARN)
    end
  else
    vscode.action 'editor.action.revealDefinition'
  end
end, 'Go to definition / open real file from diff')

map('n', 'gf', function()
  if is_change_view() then
    if not open_real_file() then
      vim.notify('No working-tree file found for this diff', vim.log.levels.WARN)
    end
  else
    -- Native gf on a virtual buffer has no real path, so Neovim looks up the text
    -- under the cursor as a filename and fails with "Can't find file in path".
    vim.cmd 'normal! gf'
  end
end, 'Go to file / open real file from diff')

map('n', 'gr', function()
  vscode.action 'editor.action.referenceSearch.trigger'
end, 'Find references')

map('n', '<leader>rn', function()
  vscode.action 'editor.action.rename'
end, 'Rename symbol')

map({ 'n', 'x' }, '<leader>ca', function()
  vscode.action 'editor.action.codeAction'
end, 'Code action')

map('n', '<leader>f', function()
  vscode.action 'editor.action.formatDocument'
end, 'Format document')
