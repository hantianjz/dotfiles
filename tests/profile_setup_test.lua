local script = debug.getinfo(1, "S").source:sub(2)
local root = script:match("^(.*)/tests/") or script:match("^(.*)tests/")
if not root or root == "" then root = "." end

if root:sub(1, 1) ~= "/" then root = assert(os.getenv("PWD")) .. "/" .. root end
local function quote(value)
  return string.format("%q", value)
end

local function run(command, check)
  return envy.run(command, { capture = true, quiet = true, check = check ~= false })
end

local function trim(value)
  return (value or ""):gsub("^%s+", ""):gsub("%s+$", "")
end

local temp = run("mktemp -d /tmp/envy-profile-test.XXXXXX").stdout:gsub("%s+$", "")
local profile_path = temp .. "/machine profile/current"
local gitconfig_path = temp .. "/git config/local"

local opts = {
  profile = "work",
  profile_path = profile_path,
  gitconfig_path = gitconfig_path,
  git_user_email = "hjz@block.xyz",
}

dofile(root .. "/envy/local.profile@r0.lua")
assert(not SETUP.profile.CHECK(nil, opts), "missing profile files should need setup")
run(SETUP.profile.INSTALL(nil, opts))
assert(SETUP.profile.CHECK(nil, opts), "installed work profile should be current")

local profile_file = assert(io.open(profile_path, "r"))
assert(trim(profile_file:read("*a")) == "work", "profile marker should record work")
profile_file:close()

local email = trim(run("git config --file " .. quote(gitconfig_path) .. " --get user.email").stdout)
assert(email == "hjz@block.xyz", "work profile should set the work email")

run("git config --file " .. quote(gitconfig_path) .. " user.signingkey preserved-key")
opts.profile = "personal"
opts.git_user_email = "hjz@hackjumpzero.ca"
assert(not SETUP.profile.CHECK(nil, opts), "switching profiles should need setup")
run(SETUP.profile.INSTALL(nil, opts))
assert(SETUP.profile.CHECK(nil, opts), "installed personal profile should be current")

local preserved = trim(run("git config --file " .. quote(gitconfig_path) .. " --get user.signingkey").stdout)
assert(preserved == "preserved-key", "profile setup must preserve unrelated local git settings")
email = trim(run("git config --file " .. quote(gitconfig_path) .. " --get user.email").stdout)
assert(email == "hjz@hackjumpzero.ca", "personal profile should set the personal email")

opts.profile = "remote"
assert(not pcall(SETUP.profile.CHECK, nil, opts), "removed profile must be rejected")
assert(not pcall(SETUP.profile.INSTALL, nil, opts), "removed profile must not overwrite profile files")

local developer_probe = "/usr/bin/xcode-select -p"
local swift_probe = "/usr/bin/xcrun --sdk macosx swift -e 'import Foundation; import AppKit; import CoreGraphics'"
for _, scenario in ipairs({
  {},
  { fails = developer_probe, diagnostic = "no active developer directory" },
  { fails = swift_probe, diagnostic = "unable to find utility swift" },
  { fails = swift_probe, diagnostic = "SDK macosx cannot be located" },
  { fails = swift_probe, diagnostic = "no such module 'AppKit'" },
}) do
  local calls = {}
  local spec = setmetatable({
    envy = { run = function(command)
      table.insert(calls, command)
      if command == scenario.fails then return { exit_code = 1, stderr = scenario.diagnostic } end
      return { exit_code = 0 }
    end },
  }, { __index = _G })
  assert(loadfile(root .. "/envy/local.aerospace_swift@r0.lua", "t", spec))()
  assert(spec.USER_MANAGED)
  assert(spec.SETUP.swift.CHECK() == (scenario.fails == nil))
  if scenario.fails then
    local ok, message = pcall(spec.SETUP.swift.INSTALL)
    assert(not ok and message:find(scenario.diagnostic, 1, true))
    assert(message:find("xcode-select --install", 1, true) and message:find("./bin/envy sync", 1, true))
  end
  assert(calls[1] == developer_probe)
  assert(#calls == (scenario.fails == developer_probe and 1 or 2))
  assert(#calls == 1 or calls[2] == swift_probe)
end

local destinations = { "/.claude/CLAUDE.md", "/.codex/AGENTS.md", "/.agents/AGENTS.md", "/.omp/agent/AGENTS.md" }
local skill_destinations = { "/.agents/skills/smart-brevity", "/.claude/skills/smart-brevity" }
local agent_home = temp .. "/agent home"
local omp_config = agent_home .. "/.omp/agent/config.yml"
local rex_prompt = agent_home .. "/.config/rex/prompts/session-name.md"
local rex_init = agent_home .. "/.config/rex/init.lua"
local rex_config = agent_home .. "/.config/rex/dotfiles.lua"
run("mkdir -p " .. quote(agent_home .. "/.config/rex"))
run("ln -s " .. quote(root .. "/config/rex/init.lua") .. " " .. quote(rex_init))
for _, scenario in ipairs({
  { expected = "/ai/CLAUDE.md" },
  { saved = "work", expected = "/ai/work/AGENTS.md", config = "/ai/work/omp/config.yml" },
  { saved = "work", override = "personal", expected = "/ai/CLAUDE.md", config = "/ai/omp/config.yml", personal = true },
  { saved = "personal", override = "work", expected = "/ai/work/AGENTS.md", config = "/ai/work/omp/config.yml" },
  { expected = "/ai/CLAUDE.md" },
  { saved = "personal", expected = "/ai/CLAUDE.md", config = "/ai/omp/config.yml", personal = true },
  { expected = "/ai/CLAUDE.md" },
  { saved = "personal", expected = "/ai/CLAUDE.md", config = "/ai/omp/config.yml", personal = true, local_config = true },
  { saved = "work", expected = "/ai/work/AGENTS.md", config = "/ai/work/omp/config.yml", local_config = true },
}) do
  if scenario.saved then
    local marker = assert(io.open(agent_home .. "/.dotfiles_profile", "w"))
    marker:write(scenario.saved .. "\n")
    marker:close()
  else
    os.remove(agent_home .. "/.dotfiles_profile")
  end
  local manifest = setmetatable({
    os = setmetatable({
      getenv = function(name)
        if name == "HOME" then return agent_home end
        if name == "DOTFILES_PROFILE" then return scenario.override end
        return os.getenv(name)
      end,
    }, { __index = os }),
    envy = setmetatable({
      PLATFORM = "darwin",
      run = function(command, options)
        if command == "command -v pacman" then return { exit_code = 0 } end
        return envy.run(command, options)
      end,
      import = function() return { PACKAGES = {} } end,
    }, { __index = envy }),
  }, { __index = _G })
  if scenario.local_config then
    run("test ! -L " .. quote(omp_config))
    local file = assert(io.open(omp_config, "w"))
    assert(file:write("tui:\n  vimMode: false\n"))
    assert(file:close())
  end
  assert(loadfile(root .. "/envy.lua", "t", manifest))()
  local function has_swift_recipe()
    for _, package in ipairs(manifest.PACKAGES) do
      if package.spec == "local.aerospace_swift@r0" then return true end
    end
    return false
  end
  assert(has_swift_recipe() == (scenario.expected == "/ai/work/AGENTS.md"),
    "only work macOS should require Swift")
  local links, retired_links = {}, {}
  local rex_loader
  local display_link
  local explore_path = agent_home .. "/.omp/agent/extensions/explore.ts"
  local rex_watch_path = agent_home .. "/.omp/agent/extensions/rex-watch.ts"
  local rex_read_path = agent_home .. "/.omp/agent/extensions/rex-read.ts"
  for _, package in ipairs(manifest.PACKAGES) do
    if package.spec == "local.symlink@r0" then
      for _, link in ipairs(package.options.links) do
        if link.dest == agent_home .. "/.config/aerospace/work-displays.swift" then display_link = link end
        if link.dest == omp_config then table.insert(links, link) end
        if link.dest == explore_path or link.dest == rex_config then
          table.insert(links, link)
        end
        for _, destination in ipairs(destinations) do
          if link.dest == agent_home .. destination then table.insert(links, link) end
        end
        if link.source == root .. "/ai/skills/smart-brevity" then table.insert(links, link) end
      end
      for _, link in ipairs(package.options.retired_links) do
        if link.dest == omp_config or link.dest == rex_watch_path or link.dest == rex_read_path or link.dest == rex_prompt then
          table.insert(retired_links, link)
        end
      end
    elseif package.spec == "local.rex@r0" then
      rex_loader = package.options
    elseif package.spec == "local.omp@r0" then
      assert(package.options.personal == (scenario.personal == true), "only personal enables the extra OMP setup")
      assert(package.options.plannotator == (scenario.config ~= nil), "both profiles manage Plannotator")
      local seed = scenario.expected == "/ai/work/AGENTS.md" and root .. "/ai/work/omp/plannotator.json" or nil
      assert(package.options.plannotator_config == seed, "only work seeds the work Plannotator preferences")
    end
  end
  assert(display_link and display_link.source == root .. "/config/aerospace/work-displays.swift")
  assert(#links == #destinations + #skill_destinations + 2 + (scenario.config and 1 or 0),
    "profile must select the expected agent links")
  dofile(root .. "/envy/local.symlink@r0.lua")
  local link_opts = { links = links, retired_links = retired_links }
  run("mkdir -p " .. quote(agent_home .. "/.omp/agent/extensions") .. " " .. quote(agent_home .. "/.config/rex/prompts"))
  run("ln -s " .. quote(root .. "/ai/omp/extensions/rex-watch.ts") .. " " .. quote(rex_watch_path))
  run("ln -s " .. quote(root .. "/ai/omp/extensions/rex-read.ts") .. " " .. quote(rex_read_path))
  run("ln -s " .. quote(root .. "/ai/omp/prompts/rex-session-name.md") .. " " .. quote(rex_prompt))
  if not SETUP.links.CHECK(nil, link_opts) then
    run(SETUP.links.INSTALL(nil, link_opts))
  end
  assert(SETUP.links.CHECK(nil, link_opts), "agent links must converge")
  assert(run("readlink " .. quote(rex_config)).stdout == root .. "/config/rex/init.lua\n")
  assert(rex_loader.dest == rex_init)
  dofile(root .. "/envy/local.rex@r0.lua")
  if not SETUP.loader.CHECK(nil, rex_loader) then
    run(SETUP.loader.INSTALL(nil, rex_loader))
  end
  assert(SETUP.loader.CHECK(nil, rex_loader), "Rex loader must converge")
  run("test ! -L " .. quote(rex_init) .. " && cmp " .. quote(rex_loader.source) .. " " .. quote(rex_init))
  assert(run("readlink " .. quote(explore_path)).stdout == root .. "/ai/omp/extensions/explore.ts\n",
    "Envy must install the Explore extension")
  run("test ! -e " .. quote(rex_watch_path) .. " && test ! -L " .. quote(rex_watch_path))
  run("test ! -e " .. quote(rex_read_path) .. " && test ! -L " .. quote(rex_read_path))
  run("test ! -e " .. quote(rex_prompt) .. " && test ! -L " .. quote(rex_prompt))
  for _, destination in ipairs(destinations) do
    run("cmp " .. quote(root .. scenario.expected) .. " " .. quote(agent_home .. destination))
  end
  for _, destination in ipairs(skill_destinations) do
    run("cmp " .. quote(root .. "/ai/skills/smart-brevity/SKILL.md") .. " " ..
      quote(agent_home .. destination .. "/SKILL.md"))
  end
  manifest.envy.PLATFORM = "linux"
  assert(loadfile(root .. "/envy.lua", "t", manifest))()
  assert(not has_swift_recipe(), "Linux must not require Apple Swift")
  for _, package in ipairs(manifest.PACKAGES) do
    if package.spec == "local.symlink@r0" then
      for _, link in ipairs(package.options.links) do
        assert(link.dest ~= display_link.dest, "Linux must not link the AeroSpace listener")
      end
    end
  end
  if scenario.local_config then
    run("test ! -L " .. quote(omp_config))
    local file = assert(io.open(omp_config))
    assert(file:read("*a") == "tui:\n  vimMode: false\n", "setup must preserve a local config")
    file:close()
  elseif scenario.config then
    assert(run("readlink " .. quote(omp_config)).stdout == root .. scenario.config .. "\n")
    run("cmp " .. quote(root .. scenario.config) .. " " .. quote(omp_config))
  else
    run("test ! -e " .. quote(omp_config) .. " && test ! -L " .. quote(omp_config))
  end
end

dofile(root .. "/envy/local.rex@r0.lua")
local fresh = {
  dest = temp .. "/new Rex config/init.lua",
  legacy = root .. "/config/rex/init.lua",
  source = root .. "/config/rex/loader.lua",
}
assert(not SETUP.loader.CHECK(nil, fresh), "fresh Rex config needs a loader")
run(SETUP.loader.INSTALL(nil, fresh))
run("test ! -L " .. quote(fresh.dest) .. " && cmp " .. quote(fresh.source) .. " " .. quote(fresh.dest))
run("printf '%s\\n' '-- user config' > " .. quote(fresh.dest))
assert(SETUP.loader.CHECK(nil, fresh), "a local Rex config should be left alone")
run(SETUP.loader.INSTALL(nil, fresh))
assert(run("cat " .. quote(fresh.dest)).stdout == "-- user config\n")

run("rm -rf " .. quote(temp))
print("profile setup tests passed")
