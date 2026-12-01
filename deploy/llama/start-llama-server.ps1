# Starts the production Ask selector runtime (llama-server, Gemma 4 E4B) on the dev PC.
# Layout (same folder as this script): bin\, models\gemma4-e4b.gguf, logs\, llama-api-key,
# gemma4-plain.jinja, llama-server-lib.ps1. Refuses to start when the GGUF
# hash does not match or the port is held by something other than the verified
# instance. It never picks another port.
# Exit codes: 0 = server stopped cleanly or the verified instance already runs,
# 1 = refused to start or server crashed.
# -Port and -ListenHost default to the production values; only tests override them.
param(
  [int]$Port = 8091,
  [string]$ListenHost = '0.0.0.0'
)
$ErrorActionPreference = 'Stop'

$ExpectedGgufSha256 = '370c2879f17648d337b0ab4e208fdce348e24d1060064e93d7645daafd56d39c'
$ModelAlias = "gemma4-e4b@sha256-$ExpectedGgufSha256"
$ContextTokens = 4096
$ParallelSlots = 1
$GpuLayersAll = 99
$LogKeepCount = 10
# Task Scheduler starts tasks at BelowNormal priority and llama-server inherits
# it. With the CPU busy, token generation then stalls for seconds even though
# the model runs on the GPU (measured 30 Nov 2026: 0.5-8.8 s at BelowNormal,
# 0.22-0.30 s at High, CPU at 100%).
$ServerPriority = 'High'

$Root = $PSScriptRoot
. (Join-Path $Root 'llama-server-lib.ps1')
$Exe = Join-Path $Root 'bin\llama-server.exe'
$Gguf = Join-Path $Root 'models\gemma4-e4b.gguf'
# Plain Gemma 4 turn format without the empty thought channel: with it the model
# selects slots Ollama's prompt leaves empty (see services/ask/README.md).
$Template = Join-Path $Root 'gemma4-plain.jinja'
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

# Task Scheduler starts this script at BelowNormal as well; hashing the 5 GB GGUF
# at that priority starved for minutes while the CPU was at 100%.
Set-ProcessPriority -Process ([Diagnostics.Process]::GetCurrentProcess()) -Priority $ServerPriority | Out-Null

Get-ChildItem $LogDir -Filter 'start-*.log' | Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $LogKeepCount | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem $LogDir -Filter 'server-*.log' | Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $LogKeepCount | Remove-Item -Force -ErrorAction SilentlyContinue

foreach ($path in $Exe, $Gguf, $Template, $KeyFile) {
  if (-not (Test-Path -LiteralPath $path)) { Stop-Refused "missing file $path" }
}

$hash = Get-Sha256Check -Path $Gguf -Expected $ExpectedGgufSha256
if (-not $hash.Ok) {
  Stop-Refused "GGUF SHA-256 mismatch: expected $($hash.Expected), got $($hash.Actual)"
}
Write-Log 'GGUF SHA-256 verified'

$decision = Get-PortDecision -Listener (Get-ListenerProcess -Port $Port) `
  -ExpectedExe $Exe -ExpectedAlias $ModelAlias -Port $Port
if ($decision.Action -eq 'Refuse') { Stop-Refused $decision.Reason }
if ($decision.Action -eq 'Reuse') {
  Write-Log "NOT STARTING: $($decision.Reason)"
  exit 0
}

$serverArgs = Get-LlamaServerArguments -Gguf $Gguf -Alias $ModelAlias -Template $Template `
  -KeyFile $KeyFile -Port $Port -ListenHost $ListenHost -ContextTokens $ContextTokens `
  -ParallelSlots $ParallelSlots -GpuLayers $GpuLayersAll
Write-Log "starting $Exe on port $Port (alias $ModelAlias)"
$process = [Diagnostics.Process]::Start((New-ServerStartInfo -Exe $Exe -Arguments $serverArgs))
Set-ProcessPriority -Process $process -Priority $ServerPriority | Out-Null
$logFiles = foreach ($stream in @(
    @($process.StandardOutput.BaseStream, "server-$Stamp.out.log"),
    @($process.StandardError.BaseStream, "server-$Stamp.err.log"))) {
  $file = [IO.File]::Open((Join-Path $LogDir $stream[1]), 'Create', 'Write', 'Read')
  [pscustomobject]@{ File = $file; Copy = $stream[0].CopyToAsync($file) }
}
Write-Log "llama-server PID $($process.Id), priority $($process.PriorityClass)"
$process.WaitForExit()
foreach ($log in $logFiles) { $log.Copy.Wait(); $log.File.Dispose() }
Write-Log "llama-server exited with code $($process.ExitCode)"
exit ([int]($process.ExitCode -ne 0))
