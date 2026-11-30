# Starts the production Ask selector runtime (llama-server) on the dev PC.
# Layout (same folder as this script): bin\, models\, logs\, llama-api-key,
# qwen3-1.7b-ollama.jinja. Refuses to start when the GGUF hash does not match.
# Exit codes: 0 = server stopped cleanly, 1 = refused to start or server crashed.
$ErrorActionPreference = 'Stop'

$ExpectedGgufSha256 = '3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6'
$ModelAlias = "qwen3-1.7b@sha256-$ExpectedGgufSha256"
$PreferredPort = 8091
$FallbackPorts = 8092, 8093, 8094
$ContextTokens = 2048
$ParallelSlots = 1
$GpuLayersAll = 99
$ListenHost = '0.0.0.0'
$LogKeepCount = 10
# Task Scheduler starts tasks at BelowNormal priority and llama-server inherits
# it. With the CPU busy, token generation then stalls for seconds even though
# the model runs on the GPU (measured 30 Nov 2026: 0.5-8.8 s at BelowNormal,
# 0.22-0.30 s at High, CPU at 100%).
$ServerPriority = 'High'

$Root = $PSScriptRoot
$Exe = Join-Path $Root 'bin\llama-server.exe'
$Gguf = Join-Path $Root 'models\qwen3-1.7b.gguf'
$Template = Join-Path $Root 'qwen3-1.7b-ollama.jinja'
$KeyFile = Join-Path $Root 'llama-api-key'
$LogDir = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Log = Join-Path $LogDir "start-$Stamp.log"

function Write-Log([string]$Message) {
  "$(Get-Date -Format o) $Message" | Add-Content -Path $Log -Encoding utf8
}

function Stop-Refused([string]$Reason) {
  Write-Log "REFUSED: $Reason"
  exit 1
}

Get-ChildItem $LogDir -Filter 'start-*.log' | Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $LogKeepCount | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem $LogDir -Filter 'server-*.log' | Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $LogKeepCount | Remove-Item -Force -ErrorAction SilentlyContinue

foreach ($path in $Exe, $Gguf, $Template, $KeyFile) {
  if (-not (Test-Path -LiteralPath $path)) { Stop-Refused "missing file $path" }
}

$actual = (Get-FileHash -LiteralPath $Gguf -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $ExpectedGgufSha256) {
  Stop-Refused "GGUF SHA-256 mismatch: expected $ExpectedGgufSha256, got $actual"
}
Write-Log "GGUF SHA-256 verified"

$Port = $null
foreach ($candidate in @($PreferredPort) + $FallbackPorts) {
  $busy = Get-NetTCPConnection -LocalPort $candidate -State Listen -ErrorAction SilentlyContinue
  if (-not $busy) { $Port = $candidate; break }
  Write-Log "port $candidate is in use (PID $($busy[0].OwningProcess))"
}
if (-not $Port) { Stop-Refused 'no free port among the preferred and fallback ports' }
if ($Port -ne $PreferredPort) { Write-Log "WARNING: using fallback port $Port, not $PreferredPort" }

$serverArgs = @(
  '--model', $Gguf,
  '--alias', $ModelAlias,
  '--jinja', '--chat-template-file', $Template,
  '-ngl', $GpuLayersAll,
  '-c', $ContextTokens,
  '-np', $ParallelSlots,
  '--no-webui',
  '--host', $ListenHost, '--port', $Port,
  '--api-key-file', $KeyFile
)
Write-Log "starting $Exe on port $Port (alias $ModelAlias)"
$process = Start-Process -FilePath $Exe -ArgumentList $serverArgs -NoNewWindow -PassThru `
  -RedirectStandardOutput (Join-Path $LogDir "server-$Stamp.out.log") `
  -RedirectStandardError (Join-Path $LogDir "server-$Stamp.err.log")
$process.PriorityClass = $ServerPriority
Write-Log "llama-server PID $($process.Id), priority $($process.PriorityClass)"
$process.WaitForExit()
Write-Log "llama-server exited with code $($process.ExitCode)"
exit ([int]($process.ExitCode -ne 0))
