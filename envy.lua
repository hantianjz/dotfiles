-- envy.lua - Project manifest
-- @envy version "0.5.1"
-- @envy sha256sums "3ab2574d9e651564c53cd257911c43d10b99cfed297ceda273059946117ec911"
-- @envy bin "bin"
-- @envy deploy "true"

local MANIFEST = debug.getinfo(1, "S").source:sub(2)
local ROOT = MANIFEST:match("(.*)/") or "."
if ROOT:sub(1, 1) ~= "/" then
  local cwd = assert(os.getenv("PWD"), "PWD is not set")
  ROOT = ROOT == "." and cwd or cwd .. "/" .. ROOT
end
local HOME = assert(os.getenv("HOME"), "HOME is not set")
local platform = dofile(ROOT .. "/envy/platform.lua")

local tmux = envy.import("envy/tmux.lua")
PACKAGES = {}
envy.extend(PACKAGES, tmux.PACKAGES)

local function quote(value)
  return string.format("%q", value)
end

local function command_exists(command)
  local res = envy.run("command -v " .. command, {
    capture = true,
    quiet = true,
    check = false,
  })
  return res.exit_code == 0
end

local PROFILE, PACKAGE_MANAGER = platform.detect(envy.PLATFORM, command_exists)
local PACKAGE_PROFILE = platform.packages(PROFILE, PACKAGE_MANAGER)

local MACHINE_PROFILE_EMAILS = {
  personal = "hjz@hackjumpzero.ca",
  work = "hjz@block.xyz",
}
local MACHINE_PROFILE_PATH = HOME .. "/.dotfiles_profile"

local function read_machine_profile(path)
  local file = io.open(path, "r")
  if not file then
    return nil
  end
  local line = file:read("*l")
  file:close()
  if line == "" then
    return nil
  end
  return line
end

local MACHINE_PROFILE = os.getenv("DOTFILES_PROFILE")
if not MACHINE_PROFILE or MACHINE_PROFILE == "" then
  MACHINE_PROFILE = read_machine_profile(MACHINE_PROFILE_PATH)
end
local MACHINE_PROFILE_EMAIL = MACHINE_PROFILE and MACHINE_PROFILE_EMAILS[MACHINE_PROFILE] or nil
if MACHINE_PROFILE and not MACHINE_PROFILE_EMAIL then
  error("unknown dotfiles profile '" .. MACHINE_PROFILE .. "' (expected personal or work)")
end

if MACHINE_PROFILE_EMAIL then
  envy.extend(PACKAGES, { {
    spec = "local.profile@r0",
    source = "envy/local.profile@r0.lua",
    setup = { "profile" },
    options = {
      profile = MACHINE_PROFILE,
      profile_path = MACHINE_PROFILE_PATH,
      gitconfig_path = HOME .. "/.gitconfig_local",
      git_user_email = MACHINE_PROFILE_EMAIL,
    },
  } })
end

envy.extend(PACKAGES, { {
  spec = "local.file_setup@r0",
  source = "envy/local.file_setup@r0.lua",
  setup = { "files" },
  options = {
    paths = {
      HOME .. "/bin/",
      HOME .. "/.vim/backup/",
      HOME .. "/.gitconfig_local",
      HOME .. "/.config/local_config.fish",
    },
  },
} })

local AGENT_INSTRUCTIONS = ROOT .. (MACHINE_PROFILE == "work" and "/ai/work/AGENTS.md" or "/ai/CLAUDE.md")

local SYMLINKS = {
  { source = AGENT_INSTRUCTIONS,                    dest = HOME .. "/.claude/CLAUDE.md" },
  { source = AGENT_INSTRUCTIONS,                    dest = HOME .. "/.codex/AGENTS.md" },
  { source = AGENT_INSTRUCTIONS,                    dest = HOME .. "/.agents/AGENTS.md" },
  { source = AGENT_INSTRUCTIONS,                    dest = HOME .. "/.omp/agent/AGENTS.md" },
  { source = ROOT .. "/ai/omp/commands/discussion.md", dest = HOME .. "/.omp/agent/commands/discussion.md" },
  { source = ROOT .. "/ai/omp/extensions/explore.ts",  dest = HOME .. "/.omp/agent/extensions/explore.ts" },
  { source = ROOT .. "/ai/omp/extensions/rex-read.ts", dest = HOME .. "/.omp/agent/extensions/rex-read.ts" },
  { source = ROOT .. "/fish",                       dest = HOME .. "/.config/fish" },
  { source = ROOT .. "/config/shellrc/bashrc",      dest = HOME .. "/.bashrc" },
  { source = ROOT .. "/nvim",                       dest = HOME .. "/.config/nvim" },
  { source = ROOT .. "/config/gitconfig",           dest = HOME .. "/.gitconfig" },
  { source = ROOT .. "/config/gitignore",           dest = HOME .. "/.gitignore" },
  { source = ROOT .. "/config/ghostty",             dest = HOME .. "/.config/ghostty" },
  { source = ROOT .. "/config/rex/init.lua",        dest = HOME .. "/.config/rex/dotfiles.lua" },
  { source = ROOT .. "/config/rex/sesh-picker",     dest = HOME .. "/.config/rex/sesh-picker" },
  { source = ROOT .. "/config/rex/.luarc.json",     dest = HOME .. "/.config/rex/.luarc.json" },
  { source = ROOT .. "/config/tmux",                dest = HOME .. "/.config/tmux" },
  { source = ROOT .. "/config/gdbinit",             dest = HOME .. "/.gdbinit" },
  { source = ROOT .. "/scripts/batch_find_replace", dest = HOME .. "/bin/batch_find_replace" },
  { source = ROOT .. "/scripts/find_replace",       dest = HOME .. "/bin/find_replace" },
  { source = ROOT .. "/scripts/grb",                dest = HOME .. "/bin/grb" },
  { source = ROOT .. "/scripts/gprune",             dest = HOME .. "/bin/gprune" },
  { source = ROOT .. "/scripts/usb",                dest = HOME .. "/bin/usb" },
}

local RETIRED_LINKS = {
  { source = ROOT .. "/shellrc/environment", dest = HOME .. "/.config/shell/environment" },
  { source = ROOT .. "/shellrc/profile",     dest = HOME .. "/.profile" },
  { source = ROOT .. "/scripts/aerospace-move", dest = HOME .. "/bin/aerospace-move" },
  { source = ROOT .. "/ai/omp/extensions/rex-watch.ts", dest = HOME .. "/.omp/agent/extensions/rex-watch.ts" },
  { source = ROOT .. "/ai/omp/prompts/rex-session-name.md", dest = HOME .. "/.config/rex/prompts/session-name.md" },
}
for profile, source in pairs({ personal = "/ai/omp/config.yml", work = "/ai/work/omp/config.yml" }) do
  local link = { source = ROOT .. source, dest = HOME .. "/.omp/agent/config.yml" }
  if MACHINE_PROFILE == profile then
    table.insert(SYMLINKS, link)
  elseif not MACHINE_PROFILE then
    table.insert(RETIRED_LINKS, link)
  end
end

-- A retired .profile link is already dangling when we load the manifest.
if PROFILE == "macos" or envy.run("test \"$(readlink \"$HOME/.bash_profile\" 2>/dev/null)\" = " ..
      quote(ROOT .. "/shellrc/bashrc"), { capture = true, quiet = true, check = false }).exit_code == 0 or envy.run([[
  test ! -e "$HOME/.bash_profile" && test ! -L "$HOME/.bash_profile" &&
  test ! -r "$HOME/.bash_login" && test ! -r "$HOME/.profile"
]], { capture = true, quiet = true, check = false }).exit_code == 0 then
  table.insert(SYMLINKS, { source = ROOT .. "/config/shellrc/bashrc", dest = HOME .. "/.bash_profile" })
end

if PROFILE == "macos" then
  table.insert(SYMLINKS, { source = ROOT .. "/config/aerospace.toml", dest = HOME .. "/.aerospace.toml" })
  table.insert(SYMLINKS, {
    source = ROOT .. "/config/aerospace/aerospace-move",
    dest = HOME .. "/.config/aerospace/aerospace-move",
  })
  table.insert(SYMLINKS, {
    source = ROOT .. "/config/aerospace/chrome-first-window",
    dest = HOME .. "/.config/aerospace/chrome-first-window",
  })
  table.insert(SYMLINKS, {
    source = ROOT .. "/config/aerospace/work-displays.swift",
    dest = HOME .. "/.config/aerospace/work-displays.swift",
  })
end

for _, package in ipairs(tmux.PACKAGES) do
  local name = package.options.dest
  table.insert(SYMLINKS, {
    source = ROOT .. "/" .. package.vendor .. "/" .. name,
    dest = ROOT .. "/config/tmux/plugins/" .. name,
  })
end

local skills = envy.run("find " .. quote(ROOT .. "/ai/skills") .. " -mindepth 1 -maxdepth 1 -type d", {
  capture = true,
  quiet = true,
  check = false,
})
if skills.exit_code == 0 then
  for source in skills.stdout:gmatch("[^\r\n]+") do
    local name = source:match("([^/]+)$")
    if name then
      table.insert(SYMLINKS, { source = source, dest = HOME .. "/.agents/skills/" .. name })
      table.insert(SYMLINKS, { source = source, dest = HOME .. "/.claude/skills/" .. name })
    end
  end
end

envy.extend(PACKAGES, { {
  spec = "local.symlink@r0",
  source = "envy/local.symlink@r0.lua",
  setup = { "links" },
  options = {
    links = SYMLINKS,
    retired_links = RETIRED_LINKS,
  },
} })

envy.extend(PACKAGES, { {
  spec = "local.rex@r0",
  source = "envy/local.rex@r0.lua",
  setup = { "loader" },
  options = {
    source = ROOT .. "/config/rex/loader.lua",
    dest = HOME .. "/.config/rex/init.lua",
    legacy = ROOT .. "/config/rex/init.lua",
  },
} })

envy.extend(PACKAGES, { {
  spec = "local.system_packages@r0",
  source = "envy/local.system_packages@r0.lua",
  setup = { "packages" },
  options = {
    manager = PACKAGE_MANAGER,
    packages = PACKAGE_PROFILE.packages,
    taps = PACKAGE_PROFILE.taps,
    casks = PACKAGE_PROFILE.casks,
  },
} })

if PROFILE == "macos" and MACHINE_PROFILE == "work" then
  envy.extend(PACKAGES, { {
    spec = "local.aerospace_swift@r0",
    source = "envy/local.aerospace_swift@r0.lua",
    setup = { "swift" },
    options = {},
  } })
end

envy.extend(PACKAGES, { {
  spec = "local.omp@r0",
  source = "envy/local.omp@r0.lua",
  setup = { "tools" },
  options = {
    personal = MACHINE_PROFILE == "personal",
    plannotator = MACHINE_PROFILE ~= nil,
    plannotator_config = MACHINE_PROFILE == "work" and ROOT .. "/ai/work/omp/plannotator.json" or nil,
  },
} })

envy.extend(PACKAGES, { {
  spec = "local.bun_lsp@r0",
  source = "envy/local.bun_lsp@r0.lua",
  setup = { "servers" },
  options = {},
} })

envy.extend(PACKAGES, { {
  spec = "local.rustup@r0",
  source = "envy/local.rustup@r0.lua",
  setup = { "rustup" },
  options = {},
}, {
  spec = "local.rustup_toolchain@r0",
  source = "envy/local.rustup_toolchain@r0.lua",
  setup = { "toolchain" },
  options = { toolchain = "stable" },
} })

if PROFILE == "ubuntu" then
  envy.extend(PACKAGES, {
    { spec = "local.neovim@r0",      source = "envy/local.neovim@r0.lua",      setup = { "editor" } },
    { spec = "local.tree_sitter@r0", source = "envy/local.tree_sitter@r0.lua", setup = { "tools" } },
    { spec = "local.yazi@r0",        source = "envy/local.yazi@r0.lua",        setup = { "package" } },
    { spec = "local.binstall@r0",    source = "envy/local.binstall@r0.lua",    setup = { "tools" } },
    {
      spec = "local.binstall_tools@r0",
      source = "envy/local.binstall_tools@r0.lua",
      setup = { "tools" },
      options = { script = ROOT .. "/scripts/rust-tools" },
    },
  })
end

envy.extend(PACKAGES, {
  {
    spec = "local.shell@r0",
    source = "envy/local.shell@r0.lua",
    setup = { "command" },
    options = {
      check = [[fish -c '
        type -q fisher; or exit 1
        set -l plugins (string match --regex -- "^[^\s]+\$" < $__fish_config_dir/fish_plugins); or exit 1
        set -l installed (fisher list)
        for plugin in $plugins
          contains -- $plugin $installed; or exit 1
        end
      ']],
      install = [[fish -c '
        set -l plugins (string match --regex -- "^[^\s]+\$" < $__fish_config_dir/fish_plugins); or exit 1
        if not type -q fisher
          set -l fisher_source (curl -fsSL https://raw.githubusercontent.com/jorgebucaran/fisher/main/functions/fisher.fish); or exit 1
          printf "%s\n" $fisher_source | source; or exit 1
        end
        fisher install $plugins; or exit 1
        set -l installed (fisher list)
        for plugin in $plugins
          contains -- $plugin $installed; or exit 1
        end
      ']],
    },
  },
})
