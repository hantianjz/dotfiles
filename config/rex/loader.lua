-- Envy installs this as a regular init.lua so omp-rex can inspect it.
local function load_omp()
  require("omp")
end

local loaded, err = pcall(load_omp)
if not loaded and not tostring(err):match(":%d+: module omp not found:\n") then
  error(err, 0)
end

-- The managed settings keep the narrower Omp resume rule.
require("dotfiles")
