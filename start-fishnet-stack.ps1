param(
  [string]$Port = "9665",
  [string]$FishnetArgs = "--no-conf run"
)

$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$FishnetBin = Join-Path $ProjectRoot "fishnet.exe"

if (-not (Test-Path -LiteralPath $FishnetBin)) {
  throw "fishnet.exe was not found at $FishnetBin"
}

$env:PORT = $Port
$env:FISHNET_AUTOSTART = "1"
$env:FISHNET_BIN = $FishnetBin
$env:FISHNET_ENDPOINT = "http://localhost:$Port/fishnet"
$env:FISHNET_ARGS = $FishnetArgs

Write-Host "Starting Fishnet Private Stack"
Write-Host "Project: $ProjectRoot"
Write-Host "Endpoint: $env:FISHNET_ENDPOINT"
Write-Host "Fishnet: $env:FISHNET_BIN $env:FISHNET_ARGS"

Push-Location $ProjectRoot
try {
  npm start
}
finally {
  Pop-Location
}
