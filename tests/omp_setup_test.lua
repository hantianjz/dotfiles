local script = debug.getinfo(1, "S").source:sub(2)
local root = script:match("^(.*)/tests/") or "."
if root:sub(1, 1) ~= "/" then root = assert(os.getenv("PWD")) .. "/" .. root end
local function quote(s) return "'" .. s:gsub("'", [['"'"']]) .. "'" end
local run = envy.run
root = run("cd " .. quote(root) .. " && pwd", { capture = true }).stdout:gsub("%s+$", "")
local function put(path, content)
  local file = assert(io.open(path, "w")); assert(file:write(content)); assert(file:close())
end
local temp = run("mktemp -d /tmp/omp-setup-test.XXXXXX", { capture = true }).stdout:gsub("%s+$", "")
local ok, failure = pcall(function()
  run("mkdir -p " .. quote(temp .. "/bin") .. " " .. quote(temp .. "/home with spaces"))
  local home = temp .. "/home with spaces"
  local work = { plannotator = true, plannotator_config = root .. "/ai/work/omp/plannotator.json" }
  local personal = { personal = true, plannotator = true }
  for _, command in ipairs({ "bash", "sh", "cat", "cmp", "cp", "chmod", "mkdir", "dirname", "jq", "rm" }) do
    local binary = run("command -v " .. command, { capture = true }).stdout:gsub("%s+$", "")
    run("ln -s " .. quote(binary) .. " " .. quote(temp .. "/bin/" .. command))
  end
  put(temp .. "/bun", [[#!/bin/sh
if [ "${1:-}" = upgrade ]; then
  [ ! -f "$HOME/update-fails" ] || exit 42
  : > "$HOME/bun-updated"
fi
if [ "${1:-}" = "$HOME/plugin/scripts/install-ponytail-caveman.mjs" ]; then
  [ ! -f "$HOME/skills-install-fails" ] || exit 47
  for name in ponytail caveman; do
    mkdir -p "$HOME/.agents/skills/$name"
    printf '# %s\n' "$name" > "$HOME/.agents/skills/$name/SKILL.md"
  done
fi
]])
  put(temp .. "/omp", [[#!/bin/sh
set -eu
case "$*" in
  'plugin list --json')
    ponytail=false
    plannotator=false
    [ ! -f "$HOME/plugin-enabled" ] || ponytail=true
    [ ! -f "$HOME/plannotator-installed" ] || plannotator=true
    jq -n --arg path "$HOME/plugin" --argjson ponytail "$ponytail" --argjson plannotator "$plannotator" \
      --argjson disabled "$([ -f "$HOME/plannotator-disabled" ] && echo true || echo false)" \
      --argjson rex "$([ -f "$HOME/rex-installed" ] && echo true || echo false)" \
      --argjson rex_disabled "$([ -f "$HOME/rex-disabled" ] && echo true || echo false)" \
      '{npm: [if $ponytail then {name:"omp-ponytail-caveman",enabled:true,path:$path} else empty end,
        if $rex then {name:"omp-rex",enabled:($rex_disabled|not)} else empty end,
        if $plannotator then {name:"@plannotator/pi-extension",enabled:($disabled|not)} else empty end]}' ;;
  'config path') printf '%s\n' "$HOME/.omp/agent" ;;
  'plugin install github:phenome/omp-ponytail-caveman')
    command -v bun >/dev/null
    : > "$HOME/plugin-enabled" ;;
  'plugin install github:trozzelle/omp-rex#v0.4.0') : > "$HOME/rex-installed" ;;
  'plugin enable omp-rex') rm "$HOME/rex-disabled" ;;
  'plugin install @plannotator/pi-extension') : > "$HOME/plannotator-installed" ;;
  'plugin enable @plannotator/pi-extension') rm "$HOME/plannotator-disabled" ;;
  'plugin upgrade @plannotator/pi-extension')
    [ -f "$HOME/plannotator-installed" ]
    [ ! -f "$HOME/plannotator-upgrade-fails" ] || exit 48
    : > "$HOME/plannotator-upgraded" ;;
  update) : > "$HOME/omp-updated" ;;
  *) exit 1 ;;
esac
]])
  put(temp .. "/plannotator", [[#!/bin/sh
case "$*" in
  'inbox --help') printf '%s\n' '# Plannotator Inbox: a guide for agents' ;;
  'data-dir') printf '%s\n' "$HOME/plannotator data" ;;
  *) exit 1 ;;
esac
]])
  -- Replace only network downloads; execute the recipe's real shell control flow.
  put(temp .. "/bin/curl", [[#!/bin/sh
set -eu
[ ! -f "$HOME/download-fails" ] || exit 22
case "$2" in
  https://bun.sh/install) echo 'mkdir -p "$BUN_INSTALL/bin"; cp "$FIXTURES/bun" "$BUN_INSTALL/bin/bun"' ;;
  https://omp.sh/install.sh) echo 'mkdir -p "$PI_INSTALL_DIR"; cp "$FIXTURES/omp" "$PI_INSTALL_DIR/omp"' ;;
  https://plannotator.ai/install.sh)
    [ ! -f "$HOME/plannotator-download-fails" ] || exit 22
    printf '%s\n' '[ "$*" = "--minimal --non-interactive" ] || exit 1; mkdir -p "$HOME/.local/bin"; cp "$FIXTURES/plannotator" "$HOME/.local/bin/plannotator"'
    ;;
  *) exit 1 ;;
esac
]])
  put(temp .. "/bin/brew", [[#!/bin/sh
set -eu
case "$*" in
  'install can1357/tap/omp') cp "$FIXTURES/omp" "$FIXTURES/bin/omp" ;;
  update) : ;;
  upgrade) : > "$HOME/omp-updated" ;;
  *) exit 1 ;;
esac
]])
  put(temp .. "/bin/uname", [[#!/bin/sh
printf '%s\n' "$TEST_PLATFORM"
]])
  run("chmod +x " .. quote(temp .. "/bun") .. " " .. quote(temp .. "/omp") .. " " ..
    quote(temp .. "/plannotator") .. " " ..
    quote(temp .. "/bin/curl") .. " " .. quote(temp .. "/bin/brew") .. " " .. quote(temp .. "/bin/uname"))
  local project = temp .. "/project with spaces"
  local updater = quote(project .. "/bin/update")
  run("mkdir -p " .. quote(project .. "/bin") .. " " .. quote(project .. "/scripts") .. " " ..
    quote(project .. "/config/tmux") .. " " ..
    quote(temp .. "/home with spaces/.config"))
  run("cp " .. quote(root .. "/bin/update") .. " " .. quote(project .. "/bin/update"))
  run("ln -s " .. quote(project .. "/config/tmux") .. " " .. quote(temp .. "/home with spaces/.config/tmux"))
  put(project .. "/bin/envy", [[#!/bin/sh
set -eu
if [ "${4:-}" = local.neovim@r0 ]; then
  [ "$#" -eq 5 ]
  [ "$5" = local.system_packages@r0 ]
else
  [ "$#" -eq 4 ]
fi
[ "$1" = --project ]
[ "$2" = "$FIXTURES/project with spaces" ]
case "$3:$4" in
  install:local.yazi@r0) : ;;
  install:local.neovim@r0)
    [ ! -f "$HOME/neovim-fails" ] || exit 45
    : > "$HOME/neovim-updated"
    ;;
  install:local.tree_sitter@r0)
    [ ! -f "$HOME/tree-sitter-fails" ] || exit 46
    : > "$HOME/tree-sitter-updated"
    ;;
  install:local.binstall@r0) [ ! -f "$HOME/bootstrap-fails" ] || exit 44 ;;
  vendor:--all)
    [ ! -f "$HOME/vendor-fails" ] || exit 43
    : > "$HOME/tmux-vendored"
    ;;
  *) exit 99 ;;
esac
]])
  put(temp .. "/bin/fish", [[#!/bin/sh
set -eu
case "$*" in
  '-c type -q fisher') : ;;
  '-c fisher update') : > "$HOME/fisher-updated" ;;
  *) exit 1 ;;
esac
]])
  run("chmod +x " .. quote(project .. "/bin/envy") .. " " .. quote(temp .. "/bin/fish"))
  put(project .. "/scripts/rust-tools", [[#!/bin/sh
set -eu
[ "$1" = update ]
: > "$HOME/rust-tools-updated"
]])
  if os.getenv("OMP_TEST_PLATFORM") == "Linux" then
    for _, command in ipairs({ "apt-get", "dpkg-query", "sudo" }) do
      put(temp .. "/bin/" .. command, "#!/bin/sh\nexit 0\n")
      run("chmod +x " .. quote(temp .. "/bin/" .. command))
    end
  end
  local prefix = "env -i HOME=" .. quote(temp .. "/home with spaces") .. " PATH=" .. quote(temp .. "/bin") ..
    " TEST_PLATFORM=" .. quote(os.getenv("OMP_TEST_PLATFORM") or "Darwin") ..
    " FIXTURES=" .. quote(temp) .. " " .. quote(temp .. "/bin/bash") .. " -c "
  envy.run = function(command, options) return run(prefix .. quote(command), options) end
  dofile(root .. "/envy/local.omp@r0.lua")
  assert(not SETUP.tools.CHECK(nil, work), "fresh home must need setup")
  put(home .. "/download-fails", "")
  assert(envy.run(SETUP.tools.INSTALL(nil, work), { capture = true, check = false }).exit_code ~= 0,
    "failed downloads must fail setup")
  os.remove(home .. "/download-fails")
  envy.run(SETUP.tools.INSTALL(nil, work))
  assert(io.open(home .. "/plannotator-installed")):close()
  assert(io.open(home .. "/rex-installed")):close()
  put(home .. "/rex-disabled", "")
  assert(not SETUP.tools.CHECK(nil, work), "a disabled Rex plugin must need setup")
  envy.run(SETUP.tools.INSTALL(nil, work))
  assert(SETUP.tools.CHECK(nil, work), "installed tools and plugin must satisfy work setup")
  local cli = home .. "/.local/bin/plannotator"
  local config = home .. "/plannotator data/config.json"
  envy.run("cmp " .. quote(work.plannotator_config) .. " " .. quote(config) .. " && test ! -L " .. quote(config))
  put(config, '{"local":true}\n')
  put(cli, "#!/bin/sh\nexit 2\n")
  assert(not SETUP.tools.CHECK(nil, work), "an older CLI without Inbox must need setup")
  put(home .. "/plannotator-download-fails", "")
  assert(envy.run(SETUP.tools.INSTALL(nil, work), { capture = true, check = false }).exit_code ~= 0,
    "failed Plannotator CLI download must fail setup")
  os.remove(home .. "/plannotator-download-fails")
  envy.run(SETUP.tools.INSTALL(nil, work))
  assert(SETUP.tools.CHECK(nil, work), "an older CLI must be replaced with one that supports Inbox")
  local seeded = assert(io.open(config))
  assert(seeded:read("*a") == '{"local":true}\n', "setup must preserve existing Plannotator preferences")
  seeded:close()
  os.remove(home .. "/.bun/bin/bun")
  assert(not SETUP.tools.CHECK(nil, work), "installed plugin must not hide missing Bun")
  envy.run(SETUP.tools.INSTALL(nil, work))
  os.remove(home .. "/plugin-enabled")
  assert(not SETUP.tools.CHECK(nil, work), "missing plugin must need setup")
  envy.run(updater)
  assert(SETUP.tools.CHECK(nil, work), "update must refresh the Git-source plugin")
  os.remove(home .. "/plannotator-installed")
  envy.run(updater)
  assert(not io.open(home .. "/plannotator-installed"), "unprofiled update must not install Plannotator")
  assert(not SETUP.tools.CHECK(nil, work), "work setup must detect missing Plannotator")
  envy.run(SETUP.tools.INSTALL(nil, work))
  put(home .. "/plannotator-disabled", "")
  assert(not SETUP.tools.CHECK(nil, work), "work setup must detect disabled Plannotator")
  envy.run(SETUP.tools.INSTALL(nil, work))
  assert(SETUP.tools.CHECK(nil, work), "work setup must re-enable Plannotator")

  assert(not SETUP.tools.CHECK(nil, personal), "personal setup must detect missing skills")
  put(home .. "/skills-install-fails", "")
  assert(envy.run(SETUP.tools.INSTALL(nil, personal), { capture = true, check = false }).exit_code ~= 0,
    "failed skill installation must fail setup")
  os.remove(home .. "/skills-install-fails")
  os.remove(config)
  assert(not SETUP.tools.CHECK(nil, work), "missing work preferences must need setup")
  envy.run(SETUP.tools.INSTALL(nil, personal))
  assert(SETUP.tools.CHECK(nil, personal), "personal setup must install skills and Plannotator")
  assert(not io.open(config), "personal setup must not seed work preferences")
  envy.run(SETUP.tools.INSTALL(nil, work))
  envy.run("cmp " .. quote(work.plannotator_config) .. " " .. quote(config))
  os.remove(home .. "/.agents/skills/caveman/SKILL.md")
  assert(not SETUP.tools.CHECK(nil, personal), "one missing skill must require repair")
  assert(SETUP.tools.CHECK(nil, work), "work setup must not require personal skills")
  envy.run(SETUP.tools.INSTALL(nil, personal))
  put(home .. "/plannotator-disabled", "")
  assert(not SETUP.tools.CHECK(nil, personal), "disabled Plannotator must require setup")
  envy.run(SETUP.tools.INSTALL(nil, personal))
  assert(SETUP.tools.CHECK(nil, personal), "personal setup must restore the missing skill and enabled plugin")

  put(home .. "/.dotfiles_profile", "work")
  os.remove(home .. "/plannotator-installed")
  envy.run(updater)
  assert(SETUP.tools.CHECK(nil, work), "work update must install missing Plannotator")
  os.remove(home .. "/plannotator-installed")
  put(home .. "/.dotfiles_profile", "personal")
  envy.run(updater)
  assert(SETUP.tools.CHECK(nil, personal), "personal update must install missing Plannotator")
  put(home .. "/.dotfiles_profile", "personal\n")
  envy.run("DOTFILES_PROFILE=work " .. updater)
  assert(io.open(home .. "/plannotator-upgraded")):close()
  put(home .. "/plannotator-upgrade-fails", "")
  local upgrade = envy.run("DOTFILES_PROFILE=personal " .. updater, { capture = true, check = false })
  assert(upgrade.exit_code == 1 and upgrade.stdout:find("Update completed with 1 failure(s).", 1, true),
    "failed Plannotator upgrade must be counted")
  os.remove(home .. "/plannotator-upgrade-fails")
  envy.run(updater)
  for _, marker in ipairs({ "bun-updated", "omp-updated", "tmux-vendored", "fisher-updated" }) do
    local file = assert(io.open(temp .. "/home with spaces/" .. marker)); file:close()
  end
  os.remove(temp .. "/home with spaces/plugin-enabled")
  put(temp .. "/home with spaces/update-fails", "")
  local result = envy.run(updater, { capture = true, check = false })
  assert(result.exit_code ~= 0, "a failed update must exit nonzero")
  local plugin = assert(io.open(temp .. "/home with spaces/plugin-enabled")); plugin:close()
  assert(result.stdout:find("Update completed with 1 failure(s).", 1, true), "update must summarize failures")
  assert(not result.stdout:find("Update complete.", 1, true), "failed update must not report success")
  os.remove(temp .. "/home with spaces/update-fails")
  os.remove(temp .. "/home with spaces/tmux-vendored")
  os.remove(temp .. "/home with spaces/fisher-updated")
  put(temp .. "/home with spaces/vendor-fails", "")
  result = envy.run(updater, { capture = true, check = false })
  assert(result.exit_code == 1, "failed Envy vendoring must fail the updater")
  assert(not io.open(temp .. "/home with spaces/tmux-vendored"), "failed vendoring must not report success")
  local fisher = assert(io.open(temp .. "/home with spaces/fisher-updated")); fisher:close()
  assert(result.stdout:find("Update completed with 1 failure(s).", 1, true))
  assert(not result.stdout:find("Update complete.", 1, true))
  os.remove(temp .. "/home with spaces/.config/tmux")
  run("mkdir -p " .. quote(temp .. "/home with spaces/.config/tmux"))
  result = envy.run(updater, { capture = true, check = false })
  assert(result.exit_code == 0, "user-owned tmux config must skip Envy vendoring")
  assert(not io.open(temp .. "/home with spaces/tmux-vendored"), "user-owned tmux config must remain untouched")
  if os.getenv("OMP_TEST_PLATFORM") == "Linux" then
    local neovim = assert(io.open(temp .. "/home with spaces/neovim-updated")); neovim:close()
    os.remove(temp .. "/home with spaces/neovim-updated")
    put(temp .. "/home with spaces/neovim-fails", "")
    result = envy.run(updater, { capture = true, check = false })
    assert(result.exit_code == 1, "failed Neovim update must fail the updater")
    assert(not io.open(temp .. "/home with spaces/neovim-updated"), "failed Neovim update must not report success")
    assert(result.stdout:find("Update completed with 1 failure(s).", 1, true))
    os.remove(temp .. "/home with spaces/neovim-fails")
    local treesitter = assert(io.open(temp .. "/home with spaces/tree-sitter-updated")); treesitter:close()
    os.remove(temp .. "/home with spaces/tree-sitter-updated")
    put(temp .. "/home with spaces/tree-sitter-fails", "")
    result = envy.run(updater, { capture = true, check = false })
    assert(result.exit_code == 1, "failed Tree-sitter update must fail the updater")
    assert(not io.open(temp .. "/home with spaces/tree-sitter-updated"), "failed Tree-sitter update must not report success")
    os.remove(temp .. "/home with spaces/tree-sitter-fails")
    os.remove(temp .. "/home with spaces/rust-tools-updated")
    os.remove(temp .. "/home with spaces/fisher-updated")
    put(temp .. "/home with spaces/bootstrap-fails", "")
    result = envy.run(updater, { capture = true, check = false })
    assert(result.exit_code == 1, "failed bootstrap must fail the updater")
    assert(not io.open(temp .. "/home with spaces/rust-tools-updated"), "failed bootstrap must not run dependent tool updates")
    local fisher = assert(io.open(temp .. "/home with spaces/fisher-updated")); fisher:close()
    assert(result.stdout:find("Update completed with 1 failure(s).", 1, true))
  else
    assert(not io.open(temp .. "/home with spaces/neovim-updated"), "native platforms must not install the Ubuntu Neovim recipe")
  end
end)
envy.run = run
run("rm -rf " .. quote(temp))
assert(ok, failure)
print("omp setup tests passed: installation, convergence, failed downloads, and updates")
