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
  rex.set("resume.trust.omp", {
    command = { omp_executable, "--restore", rex.match.under("~/.omp/agent/sessions") },
  })
end

local screen_byte_limit = 8192

local function screen_content(block_id, capture)
  if not capture.id then
    if capture.eof ~= false then return capture.content end
    return
  end
  if not capture.total then return end

  local offset = math.max(0, capture.total - screen_byte_limit)
  local tail = rex.block.call(terminal, "blob_read", {
    block_id = block_id, id = capture.id, offset = offset, max_bytes = 65536,
  })
  if not tail or not tail.eof or not tail.data then return end
  if offset == 0 then return tail.data end
  local newline = tail.data:find("\n", 1, true)
  if newline then return tail.data:sub(newline + 1) end
end

local function focused_screen(block_id)
  local pane = rex.session.describe_block{ block_id = block_id }
  local format = pane and pane.api and pane.api.methods and pane.api.methods.format
  local properties = format and format.input_schema and format.input_schema.properties
  -- Older Rex ignores area and omits blank bottom rows, so its tail can include history.
  if not properties or not properties.area then return end

  local size = rex.block.call(terminal, "size", { block_id = block_id })
  if not size or not size.rows or size.rows < 1 then return end
  local capture = rex.block.call(terminal, "format", {
    block_id = block_id,
    format = "text",
    area = { from = { tag = "active", x = 0, y = 0 } },
    unwrap = false,
    trim = false,
    max_bytes = screen_byte_limit,
  })
  local text = capture and screen_content(block_id, capture)
  if not text or #text > screen_byte_limit then return end

  -- Count physical rows before stripping padding, including blank bottom rows.
  local rows = math.min(size.rows, 24)
  for i = #text, 1, -1 do
    if text:byte(i) == 10 then
      rows = rows - 1
      if rows == 0 then
        text = text:sub(i + 1)
        break
      end
    end
  end
  text = text:gsub("[%z\1-\9\11-\31\127]", ""):gsub(" +\n", "\n"):gsub(" +$", "")
  text = text:gsub("^\n+", ""):gsub("\n+$", "")
  if text:match("%S") then return text end
end

local function nonblank(text)
  if text and text:match("%S") then return text end
end

local function window_context(window, active)
  local tab = { label = nonblank(window.label), focused = active, panes = {} }
  local focused_terminal
  for _, layer in ipairs(window.layers or {}) do
    for _, block in ipairs(layer.blocks or {}) do
      local pane = {
        label = nonblank(block.label),
        focused = active and block.block_id ~= nil and block.block_id == window.focused_block_id,
      }
      if block.block_id and block.creator_name == terminal then
        local process = rex.block.call(terminal, "process", { block_id = block.block_id })
        local foreground = process and process.foreground
        if foreground then
          pane.process = nonblank(foreground.name)
          pane.cwd = foreground.cwd and nonblank(foreground.cwd:match("([^/\\]+)[/\\]*$"))
        end
        if pane.focused then focused_terminal = block.block_id end
      end
      if pane.label or pane.process or pane.cwd then table.insert(tab.panes, pane) end
    end
  end
  if tab.label or #tab.panes > 0 then return tab, focused_terminal end
  return nil, focused_terminal
end

local function naming_context(view)
  local context = { tabs = {} }
  for _, window in ipairs(view.windows or {}) do
    local active = view.active_window_id ~= nil and window.window_id == view.active_window_id
    local tab, focused_terminal = window_context(window, active)
    if tab then table.insert(context.tabs, tab) end
    if focused_terminal then context.focused_screen = focused_screen(focused_terminal) end
  end
  if #context.tabs == 0 and not context.focused_screen then
    error("No usable Rex session context", 0)
  end
  return context
end

local invalid_name = "Expected 1 to 3 words separated by spaces or hyphens"
local function session_name(text)
  local name = text:gsub("^ +", ""):gsub(" +$", ""):gsub("[A-Z]", string.lower):gsub(" +", "-")
  if #name > 128 then return end
  -- Each gap between alphanumeric words must be exactly one hyphen.
  local gaps, count = name:gsub("[a-z0-9]+", "")
  if count >= 1 and count <= 3 and gaps == string.rep("-", count - 1) then return name end
end

local function naming_prompt()
  local path = os.getenv("HOME") .. "/.config/rex/prompts/session-name.md"
  local file = io.open(path, "r")
  if file then
    local text = file:read("*a")
    local closed = file:close()
    if closed and nonblank(text) then return text end
  end
  error("Missing, unreadable or blank Rex naming prompt: " .. path, 0)
end

local function suggest_name(view, prompt)
  local input = rex.json.encode(naming_context(view))
  if not input then error("Could not encode Rex naming context", 0) end
  local result = rex.exec({
    omp_executable, "-p", "--model", "@smol", "--no-session", "--no-tools",
    "--no-extensions", "--no-skills", "--no-rules", "--no-context-files", "--no-title",
    "--system-prompt", prompt,
  }, { stdin = input, cwd = "/", timeout = 20 })
  if not result then error("Could not launch Omp for session naming", 0) end
  if result.timed_out then error("Omp session naming timed out", 0) end
  if not result.ok then error("Omp session naming failed", 0) end

  local name = session_name((result.stdout:gsub("\r?\n$", "")))
  if not name then error(invalid_name, 0) end
  return name
end

local function review_name(label, suggestion)
  local title = "Rename " .. label .. " (1–3 words)"
  local options = { title = title, value = suggestion, confirm = "Rename" }
  while true do
    local text, why = rex.ui.input(options)
    if text == nil then
      if why == "cancelled" or why == "timeout" then return end
      error("Rex naming input failed: " .. why, 0)
    end
    local name = session_name(text)
    if name then return name end
    options.title = invalid_name .. " — " .. title
    options.value = text
  end
end

rex.action{
  name = "name_session",
  title = "Name Session with Omp",
  category = "Sessions",
  run = function(ctx)
    local session_id = ctx.session_id
    if not session_id then error("No Rex session to name", 0) end
    if not omp_executable then error("Omp executable not found; install Omp and reload Rex config", 0) end

    local prompt = naming_prompt()
    local view, err = rex.session.view{ session_id = session_id }
    if not view then error(err, 0) end
    local name = review_name(view.label, suggest_name(view, prompt))
    if not name then return end

    local current, view_error = rex.session.view{ session_id = session_id }
    if not current then error(view_error, 0) end
    if current.label ~= view.label then error("Rex session name changed during review", 0) end
    if current.label == name then return end
    local _, rename_error = rex.session.set_label{ session_id = session_id, label = name }
    if rename_error then error(rename_error, 0) end
  end,
}
rex.bind("ctrl+a>r", "name_session")
