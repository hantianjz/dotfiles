-- @envy schema "1"
IDENTITY = "local.omp@r0"
USER_MANAGED = true

DEPENDENCIES = {
  { spec = "local.system_packages@r0", setup = { "packages" }, needed_by = "check" },
}

-- Include fresh installations before invoking installers or the plugin manager.
-- Bun's installer also avoids rewriting shell configuration when bun is on PATH.
local environment = [[
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
set -o pipefail
plugin_enabled() {
  omp plugin list --json | jq -e --arg name "$1" 'any(.npm[]?, .marketplace[]?; .name == $name and .enabled)' >/dev/null
}
]]

local personal_tools = [[
skills_ready() {
  local agent_dir name
  agent_dir="$(omp config path)" || return
  for name in ponytail caveman; do
    if ! test -f "$agent_dir/skills/$name/SKILL.md" &&
       ! test -f "$HOME/.agents/skills/$name/SKILL.md"; then
      return 1
    fi
  done
}
]]

local plannotator = [[
plannotator_has_inbox() {
  case "$(plannotator inbox --help 2>/dev/null)" in
    '# Plannotator Inbox: a guide for agents'*) return 0 ;;
    *) return 1 ;;
  esac
}
]]

local plannotator_config = [[
plannotator_config_path() {
  local data_dir
  data_dir="$(plannotator data-dir)" || return
  printf '%s/config.json\n' "$data_dir"
}
config_exists() {
  test -e "$1" || test -L "$1"
}
]]

local function check(_, opts)
  local command = "command -v bun >/dev/null && plugin_enabled omp-ponytail-caveman && plugin_enabled omp-rex"
  if opts.personal then
    command = personal_tools .. command .. " && skills_ready"
  end
  if opts.plannotator then
    command = plannotator .. command .. " && plugin_enabled @plannotator/pi-extension && plannotator_has_inbox"
    if opts.plannotator_config then
      command = plannotator_config .. command .. ' && config="$(plannotator_config_path)" && config_exists "$config"'
    end
  end
  return envy.run(environment .. command, { capture = true, quiet = true, check = false }).exit_code == 0
end

local function install(_, opts)
  local command = [[
set -eu
if ! command -v bun >/dev/null 2>&1; then
  curl -fsSL https://bun.sh/install | BUN_INSTALL="$HOME/.bun" bash
fi
if ! command -v omp >/dev/null 2>&1; then
  if [ "$(uname -s)" = Darwin ]; then
    brew install can1357/tap/omp
  else
    curl -fsSL https://omp.sh/install.sh | PI_INSTALL_DIR="$HOME/.local/bin" sh -s -- --binary
  fi
fi
if ! plugin_enabled omp-ponytail-caveman; then
  omp plugin install github:phenome/omp-ponytail-caveman
fi
if ! plugin_enabled omp-rex; then
  if omp plugin list --json | jq -e 'any(.npm[]?, .marketplace[]?; .name == "omp-rex")' >/dev/null; then
    omp plugin enable omp-rex
  else
    omp plugin install github:trozzelle/omp-rex#v0.4.0
  fi
fi
]]
  if opts.personal then
    command = command .. personal_tools .. [[
if ! skills_ready; then
  plugin_dir="$(omp plugin list --json | jq -er '.npm[] | select(.name == "omp-ponytail-caveman") | .path')"
  bun "$plugin_dir/scripts/install-ponytail-caveman.mjs"
  if ! skills_ready; then
    echo "Missing Ponytail or Caveman skill after installation" >&2
    exit 1
  fi
fi
]]
  end
  if opts.plannotator then
    command = command .. plannotator .. [[
if ! plannotator_has_inbox; then
  curl -fsSL https://plannotator.ai/install.sh | bash -s -- --minimal --non-interactive
  plannotator_has_inbox
fi
if ! plugin_enabled @plannotator/pi-extension; then
  if omp plugin list --json | jq -e 'any(.npm[]; .name == "@plannotator/pi-extension")' >/dev/null; then
    omp plugin enable @plannotator/pi-extension
  else
    omp plugin install @plannotator/pi-extension
  fi
fi
]]
    if opts.plannotator_config then
      local source = "'" .. opts.plannotator_config:gsub("'", [['"'"']]) .. "'"
      command = command .. plannotator_config .. "source=" .. source .. "\n" .. [[
config="$(plannotator_config_path)"
if ! config_exists "$config"; then
  test -r "$source"
  umask 077
  mkdir -p "${config%/*}"
  (set -C; cat "$source" > "$config")
fi
]]
    end
  end
  return environment .. command
end

SETUP = { tools = { CHECK = check, INSTALL = install } }
