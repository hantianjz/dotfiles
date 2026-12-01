-- @envy schema "1"
IDENTITY = "local.aerospace_swift@r0"
USER_MANAGED = true

local commands = {
  "/usr/bin/xcode-select -p",
  "/usr/bin/xcrun --sdk macosx swift -e 'import Foundation; import AppKit; import CoreGraphics'",
}
local failure

local function check()
  for _, command in ipairs(commands) do
    local result = envy.run(command, { capture = true, quiet = true, check = false })
    if result.exit_code ~= 0 then
      failure = ("%s exited %d\n%s%s"):format(command, result.exit_code, result.stdout or "", result.stderr or "")
      return false
    end
  end
  return true
end

local function install()
  error(failure .. "\nWork AeroSpace requires Apple Swift and a compatible macOS SDK. " ..
    "Install Command Line Tools with `xcode-select --install`, or select an installed Xcode toolchain. " ..
    "After installation or repair, rerun `./bin/envy sync`.")
end

SETUP = { swift = { CHECK = check, INSTALL = install } }
