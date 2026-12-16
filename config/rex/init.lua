-- Rex has no bulk reset. Keep the default font, copy-mode, and command palette shortcuts.
-- https://www.superlogical.com/rex/docs/reference/mac-actions
for _, key in ipairs({
  "cmd+n", "shift+cmd+w", "ctrl+cmd+f",
  "shift+cmd+,", "shift+cmd+u", "alt+shift+cmd+u", "shift+cmd+.",
  "shift+cmd+n", "cmd+r",
  "alt+cmd+w", "ctrl+tab", "shift+cmd+]", "ctrl+shift+tab", "shift+cmd+[",
  "ctrl+shift+up", "ctrl+shift+down",
  "shift+cmd+left", "cmd+d", "shift+cmd+right", "shift+cmd+up", "shift+cmd+d", "shift+cmd+down",
  "cmd+enter", "alt+cmd+left", "alt+cmd+right", "alt+cmd+up", "alt+cmd+down",
  "cmd+]", "cmd+[", "alt+shift+cmd+left", "alt+shift+cmd+right",
  "alt+shift+cmd+up", "alt+shift+cmd+down", "alt+cmd+enter", "alt+cmd+m", "alt+shift+cmd+enter",
  "shift+cmd+enter", "shift+cmd+g", "ctrl+cmd+i", "shift+cmd+c",
  "cmd+backspace", "cmd+left", "cmd+right", "alt+left", "alt+right", "cmd+up", "cmd+down", "cmd+y",
  "cmd+/", "cmd+.", "shift+cmd+s",
  "alt+cmd+t", "alt+shift+cmd+t",
}) do
  rex.unbind(key)
end
for digit = 1, 9 do
  rex.unbind("cmd+[Digit" .. digit .. "]")
end

local directions = { left = "h", down = "j", up = "k", right = "l" }
local terminal = "com.superlogical.terminal"

rex.action{
  name = "navigate_pane",
  title = "Navigate Pane or Neovim Window",
  args = { direction = "string", from_editor = "boolean?" },
  repeats = true,
  run = function(ctx, args)
    local key = assert(directions[args.direction], "Expected left, down, up, or right")
    if args.from_editor then
      -- An asynchronous edge request must not move focus from a different pane.
      local view, err = rex.session.view{}
      if not view then error(err, 0) end
      local focused
      for _, window in ipairs(view.windows) do
        if window.window_id == view.active_window_id then
          focused = window.focused_block_id
          break
        end
      end
      if not focused or focused ~= ctx.block_id then return end
    elseif ctx.block_id then
      local process = rex.block.call(terminal, "process", { block_id = ctx.block_id })
      if process and process.foreground and process.foreground.name == "nvim" then
        local _, err = rex.block.call(terminal, "write", {
          block_id = ctx.block_id,
          data = string.char(key:byte() - 96),
        })
        if err then error(err, 0) end
        return
      end
    end
    local _, err = rex.session.focus_direction{ direction = args.direction }
    if err then error(err, 0) end
  end,
}

for direction, key in pairs(directions) do
  rex.bind("ctrl+" .. key, "navigate_pane", { direction = direction })
end

-- Use the tmux prefix for other pane and tab actions.
-- Match tmux send-prefix so the shell can use Ctrl+A to go to the start of the line.
rex.bind("ctrl+a>ctrl+a", "pane.send_key", { key = "ctrl+a" })
rex.bind("ctrl+a>i", "pane.copy_id")

-- Create pane splits
rex.bind("ctrl+a>ctrl+v", "pane.split", { direction = "right" })
rex.bind("ctrl+a>v", "pane.split", { direction = "right" })
rex.bind("ctrl+a>ctrl+s", "pane.split", { direction = "down" })
rex.bind("ctrl+a>s", "pane.split", { direction = "down" })

--
rex.bind("ctrl+a>n", "client.tab.next")
rex.bind("ctrl+a>shift+z", "pane.zoom")
rex.bind("cmd+shift+w", "client.tab.close")
rex.bind("ctrl+tab", "client.tab.next")

-- Match tmux session navigation.
rex.bind("cmd+n", "session.new")
rex.bind("ctrl+a>-", "session.previous")
rex.bind("ctrl+a>=", "session.next")

local sesh_probe = rex.exec({ "/bin/sh", "-c", [[
  [ "$(uname -s)" = Darwin ] && PATH=/opt/homebrew/bin:/usr/local/bin command -v sesh
]] })
local sesh = sesh_probe and sesh_probe.ok and sesh_probe.stdout:match("^(/[^\r\n]+)\r?\n?$")
if sesh then
  rex.action{
    name = "sesh_pick",
    title = "Sesh Picker",
    category = "Sessions",
    run = function(ctx)
      if ctx.server then
        rex.client.queue("session.switch")
        return
      end
      local layer, err = rex.session.new_layer{
        bounds = { 0.32, 0.225, 0.36, 0.55 },
        focus = true,
        layout = rex.layout.block{
          flavor = terminal .. ".shell",
          options = { command = { "/usr/bin/env", "SESH_REX_CLIENT=" .. (ctx.client_id or ""),
            os.getenv("HOME") .. "/.config/rex/sesh-picker", sesh } },
        },
      }
      if not layer then error(err, 0) end
    end,
  }

  rex.action{
    name = "sesh_last",
    title = "Sesh Last Session",
    category = "Sessions",
    run = function(ctx)
      if ctx.server then error("Sesh is local to this Mac", 0) end

      local home = os.getenv("HOME")
      local rex_dir = home .. "/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS"
      local result, err = rex.exec({ sesh, "last" }, {
        timeout = 10,
        env = {
          HOME = home,
          PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:" .. rex_dir,
          REX_BLOCK = ctx.block_id or "rex",
          SESH_REX_CLIENT = ctx.client_id or "",
        },
      })
      if not result then error(err, 0) end
      if not result.ok then
        error(result.stderr:match("%S") and result.stderr or "sesh last failed", 0)
      end
    end,
  }

  -- Temporarily disable Rex Change Session only while sesh is available.
  rex.unbind("cmd+k", "session.switch")
  rex.bind("cmd+k", "sesh_pick")
  rex.bind("cmd+l", "sesh_last")
end

rex.bind("cmd+p", "pane.go_to")

-- Copy mode already binds y to copy the selection and exit.
rex.bind("ctrl+a>[", "pane.copy_mode.enter")

rex.bind("cmd+c", "pane.copy")
rex.bind("cmd+v", "pane.paste")

-- Omp reports the real executable path, including Homebrew's versioned Cellar path.
local resolved = rex.exec({ "/bin/sh", "-c", [[
  PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
  omp=$(command -v omp) || exit 1
  case "$omp" in /*) exec realpath "$omp" ;; esac
]] })
local omp_executable = resolved and resolved.ok and resolved.stdout:match("^(/[^\r\n]+)\r?\n?$")
if omp_executable then
  -- Load optional plugin actions, then keep the narrower Envy-managed resume rule.
  local loaded, err = pcall(require, "omp")
  if not loaded and not tostring(err):match(":%d+: module omp not found:\n") then
    error(err, 0)
  end
  rex.set("resume.trust.omp", {
    command = { omp_executable, "--restore", rex.match.under("~/.omp/agent/sessions") },
  })
end
