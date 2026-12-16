-- @envy schema "1"
IDENTITY = "local.rex@r0"
USER_MANAGED = true

local function quote(path)
  return "'" .. path:gsub("'", [['"'"']]) .. "'"
end

local function migration(opts)
  return "dest=" .. quote(opts.dest) .. "\nlegacy=" .. quote(opts.legacy) .. "\n" .. [[
needs_loader() {
  if [ -L "$dest" ]; then
    [ "$(readlink "$dest")" = "$legacy" ]
  else
    [ ! -e "$dest" ]
  fi
}
]]
end

SETUP = { loader = {
  CHECK = function(_, opts)
    return envy.run(migration(opts) .. "! needs_loader", { quiet = true, check = false }).exit_code == 0
  end,
  INSTALL = function(_, opts)
    return migration(opts) .. "source=" .. quote(opts.source) .. "\n" .. [[
set -eu
if needs_loader; then
  parent=${dest%/*}
  mkdir -p "$parent"
  tmp=$(mktemp "$parent/.init.lua.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  cat "$source" > "$tmp"
  if needs_loader; then mv -f "$tmp" "$dest"; fi
fi
]]
  end,
} }
