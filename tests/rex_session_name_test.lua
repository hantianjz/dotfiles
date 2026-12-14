local terminal = "com.superlogical.terminal"
local session_id = "session:parser"
local active_pane = "block:parser"
local sidebar = "block:logs"
local inactive_pane = "block:editor"
local prompt_path = "/fixture/.config/rex/prompts/session-name.md"
local invalid = "Expected 1 to 3 words separated by spaces or hyphens"

local function assert_equal(actual, expected, field)
  if type(expected) ~= "table" then
    assert(actual == expected, (field or "value") .. ": expected " .. tostring(expected) .. ", got " .. tostring(actual))
    return
  end
  assert(type(actual) == "table", field)
  for key, value in pairs(expected) do assert_equal(actual[key], value, tostring(key)) end
  for key in pairs(actual) do assert(expected[key] ~= nil, "unexpected field: " .. tostring(key)) end
end

local function fixture_view()
  return {
    session_id = session_id, label = "random-label", active_window_id = "window:tests",
    windows = {
      { window_id = "window:tests", label = "Tests", focused_block_id = active_pane, layers = {
        { blocks = { { block_id = active_pane, creator_name = terminal, label = "Parser" } } },
        { blocks = { { block_id = sidebar, creator_name = terminal, label = "Logs" } } },
      } },
      { window_id = "window:code", label = "Code", focused_block_id = inactive_pane, layers = {
        { blocks = { { block_id = inactive_pane, creator_name = terminal, label = "Editor" } } },
      } },
    },
  }
end

local function fixture()
  local state = {
    prompt = "Name the parser task", executable = true, schema = { area = {} }, session_id = session_id,
    view = fixture_view(), views = 0, runs = {}, prompts = {}, writes = {}, closed = 0,
    reads = {}, rows = 4, capture = { content = "HISTORY\nDebugging parser tests  \n  \n\n " },
    result = { ok = true, stdout = "Fix Rex\r\n" }, exec_error = "launch details must stay private",
    submit = function(options) return options.value end,
  }
  local actions, bindings = {}, {}
  local rex = {
    action = function(definition) actions[definition.name] = definition.run end,
    bind = function(key, action) bindings[key] = action end,
    unbind = function() end,
    set = function() end,
    match = { under = function(path) return path end },
  }
  rex.exec = function(argv, opts)
    if not opts then
      if state.executable and argv[3]:find("command -v omp", 1, true) then
        return { ok = true, stdout = "/bin/omp\n" }
      end
      return { ok = false }
    end
    table.insert(state.runs, { argv = argv, opts = opts })
    return state.result, state.exec_error
  end
  rex.session = {
    view = function(args)
      assert_equal(args, { session_id = session_id })
      state.views = state.views + 1
      if state.view_error then return nil, state.view_error end
      return state.view
    end,
    describe_block = function(args)
      assert_equal(args, { block_id = active_pane })
      return { api = { methods = { format = { input_schema = { properties = state.schema } } } } }
    end,
    set_label = function(args)
      assert_equal(args.session_id, session_id)
      table.insert(state.writes, args.label)
      if state.rename_error then return nil, state.rename_error end
      return { revision = 2 }
    end,
  }
  rex.block = { call = function(creator, method, args)
    assert(creator == terminal)
    table.insert(state.reads, method)
    if method == "process" then
      if args.block_id == active_pane then
        return { foreground = { name = "nvim", cwd = "/private/code/parser/", argv = { "private argument" } } }
      end
      if args.block_id == inactive_pane then return { foreground = { cwd = "/code/editor" } } end
      assert(args.block_id == sidebar)
      return nil, "unavailable"
    end
    assert(args.block_id == active_pane, "screen reads must target the focused terminal")
    if method == "size" then return { rows = state.rows } end
    if method == "format" then
      assert_equal(args, {
        block_id = active_pane, format = "text", area = { from = { tag = "active", x = 0, y = 0 } },
        unwrap = false, trim = false, max_bytes = 8192,
      })
      return state.capture
    end
    assert(method == "blob_read")
    assert_equal(args, {
      block_id = active_pane, id = state.capture.id,
      offset = math.max(0, state.capture.total - 8192), max_bytes = 65536,
    })
    return state.blob
  end }
  rex.json = { encode = function(value)
    state.context = value
    if state.encode_error then return nil, state.encode_error end
    return "encoded context"
  end }
  rex.ui = { input = function(options)
    assert(#state.writes == 0, "must not rename before confirmation")
    table.insert(state.prompts, { title = options.title, value = options.value, confirm = options.confirm })
    return state.submit(options, #state.prompts)
  end }
  local environment = setmetatable({
    rex = rex,
    os = { getenv = function(key) assert(key == "HOME"); return "/fixture" end },
    io = { open = function(path)
      assert(path == prompt_path)
      if not state.prompt then return nil, "missing" end
      return {
        read = function() if not state.read_error then return state.prompt end end,
        close = function() state.closed = state.closed + 1; return true end,
      }
    end },
  }, { __index = _G })

  function state.load()
    assert(loadfile("config/rex/init.lua", "t", environment))()
    assert(bindings["ctrl+a>r"] == "name_session")
  end
  function state.run(server)
    actions.name_session{ session_id = state.session_id, block_id = sidebar, server = server }
  end
  function state.reject(message)
    local ok, err = pcall(state.run)
    assert(not ok and tostring(err):match("^[^\n]+") == message, "expected error " .. message .. ", got " .. tostring(err))
    assert_equal(state.writes, {})
  end
  state.load()
  return state
end

local function check_context_and_review()
  local state = fixture()
  state.run()
  assert_equal(state.context, {
    focused_screen = "Debugging parser tests",
    tabs = {
      { label = "Tests", focused = true, panes = {
        { label = "Parser", focused = true, process = "nvim", cwd = "parser" },
        { label = "Logs", focused = false },
      } },
      { label = "Code", focused = false, panes = { { label = "Editor", focused = false, cwd = "editor" } } },
    },
  })
  assert_equal(state.runs, { {
    argv = { "/bin/omp", "-p", "--model", "@smol", "--no-session", "--no-tools", "--no-extensions",
      "--no-skills", "--no-rules", "--no-context-files", "--no-title", "--system-prompt", state.prompt },
    opts = { stdin = "encoded context", cwd = "/", timeout = 20 },
  } })
  assert_equal(state.prompts, { { title = "Rename random-label (1–3 words)", value = "fix-rex", confirm = "Rename" } })
  assert_equal(state.writes, { "fix-rex" })
end

local function check_remote_blob_tail()
  local state = fixture()
  state.rows = 50
  state.capture = { id = 71, total = 16384, content = "OLDEST CHUNK" }
  state.blob = { eof = true, data = "PARTIAL ROW\n" .. ("EARLIER ROW\n"):rep(30) .. "Parser\t tests\r  \n" .. (" \n"):rep(19) .. " " }
  state.run("devbox")
  assert_equal(state.context.focused_screen, ("EARLIER ROW\n"):rep(3) .. "Parser tests")
  assert_equal(state.writes, { "fix-rex" })

  state = fixture()
  state.capture = { id = 71, total = 9000, content = "OLDEST CHUNK" }
  state.blob = { eof = true, data = "PARTIAL ROW\nParser\n\n " }
  state.run("devbox")
  assert_equal(state.context.focused_screen, "Parser")
end

local function check_metadata_fallback()
  local scenarios = {
    legacy = function(s) s.schema = {} end,
    zero_rows = function(s) s.rows = 0 end,
    missing_rows = function(s) s.rows = nil end,
    unavailable = function(s) s.capture = nil end,
    blank = function(s) s.capture = { content = " \n\n\n   " } end,
    incomplete = function(s) s.capture = { eof = false, content = "partial" } end,
    incomplete_blob = function(s)
      s.capture = { id = 71, total = 9000, content = "OLDEST CHUNK" }
      s.blob = { eof = false, data = "partial" }
    end,
    oversized_reply = function(s) s.capture = { content = ("x"):rep(8193) } end,
    nonterminal = function(s) s.view.windows[1].layers[1].blocks[1].creator_name = "browser" end,
  }
  for name, configure in pairs(scenarios) do
    local state = fixture()
    configure(state)
    state.run()
    assert(state.context.tabs[1].label == "Tests" and not state.context.focused_screen, name)
    assert_equal(state.writes, { "fix-rex" })
    if name == "legacy" then assert_equal(state.reads, { "process", "process", "process" }) end
  end
end

local function check_names()
  for input, expected in pairs({ parser = "parser", ["  Fix  Rex  \r\n"] = "fix-rex",
      ["fix-rex-picker\n"] = "fix-rex-picker", [string.rep("a", 128)] = string.rep("a", 128) }) do
    local state = fixture()
    state.result.stdout = input
    state.run()
    assert_equal(state.writes, { expected })
  end
  for _, input in ipairs({ "", "  \n", "one two three four", "a\nb", "parser\n\n", "a\tb", "a\0b", "a\127b",
      "a--b", "-a-b", "a-b-", "a_b", "K", string.rep("a", 129) }) do
    local state = fixture()
    state.result.stdout = input
    state.reject(invalid)
    assert_equal(state.prompts, {})
  end
end

local function check_correction()
  local state = fixture()
  state.submit = function(_, count)
    if count == 1 then return "bad--name" end
    return "Parser Tests"
  end
  state.run()
  assert_equal(state.prompts[2], {
    title = invalid .. " — Rename random-label (1–3 words)", value = "bad--name", confirm = "Rename",
  })
  assert_equal(#state.runs, 1)
  assert_equal(state.writes, { "parser-tests" })
end

local function check_prompt_reload_and_errors()
  local state = fixture()
  state.submit = function() return nil, "cancelled" end
  state.run()
  state.prompt = "Changed prompt"
  state.run()
  assert_equal(state.runs[2].argv[13], state.prompt)
  assert_equal(state.closed, 2)
  assert_equal(state.writes, {})

  for _, prompt in ipairs({ false, " \n\t", "unreadable" }) do
    state = fixture()
    state.prompt = prompt
    state.read_error = prompt == "unreadable"
    state.reject("Missing, unreadable or blank Rex naming prompt: " .. prompt_path)
    assert_equal(state.views, 0)
    assert_equal(state.closed, prompt and 1 or 0)
  end
end

local function check_review_exit_paths()
  for _, reason in ipairs({ "cancelled", "timeout", "busy" }) do
    local state = fixture()
    state.submit = function() return nil, reason end
    if reason == "busy" then state.reject("Rex naming input failed: busy") else state.run() end
    assert_equal(state.views, 1)
    assert_equal(state.writes, {})
  end

  local state = fixture()
  state.view.label = "fix-rex"
  state.run()
  assert_equal(state.views, 2)
  assert_equal(state.writes, {})

  state = fixture()
  state.submit = function(options)
    state.view = { label = "newer-name" }
    return options.value
  end
  state.reject("Rex session name changed during review")

  state = fixture()
  state.submit = function(options)
    state.view_error = "session disappeared"
    return options.value
  end
  state.reject("session disappeared")

  state = fixture()
  state.rename_error = "Rex rename failed"
  local ok, err = pcall(state.run)
  assert(not ok and tostring(err):match("^[^\n]+") == state.rename_error)
  assert_equal(state.writes, { "fix-rex" })
end

local function check_generation_failures()
  local scenarios = {
    ["No usable Rex session context"] = function(s) s.view.windows = {} end,
    ["No Rex session to name"] = function(s) s.session_id = nil end,
    ["Could not encode Rex naming context"] = function(s) s.encode_error = "private input" end,
    ["Could not launch Omp for session naming"] = function(s) s.result = nil end,
    ["Omp session naming failed"] = function(s) s.result = { ok = false, stderr = "private output" } end,
    ["Omp session naming timed out"] = function(s) s.result = { ok = false, timed_out = true } end,
    ["Rex session view failed"] = function(s) s.view_error = "Rex session view failed" end,
    ["Omp executable not found; install Omp and reload Rex config"] = function(s) s.executable = false; s.load() end,
  }
  for message, configure in pairs(scenarios) do
    local state = fixture()
    configure(state)
    state.reject(message)
    assert_equal(state.prompts, {})
    assert(#state.runs <= 1, "must not retry Omp")
  end
end

check_context_and_review()
check_remote_blob_tail()
check_metadata_fallback()
check_names()
check_correction()
check_prompt_reload_and_errors()
check_review_exit_paths()
check_generation_failures()
print("Rex session naming tests passed")
