# Starts the Ask selector runtime (llama-server) on the dev PC from a launch profile.
# Every setting (model, hashes, alias, template, context, slots, GPU layers, priority)
# comes from profiles\<name>.json; this script holds none of them.
# Layout (same folder as this script): bin\, models\, profiles\, logs\, llama-api-key,
# the profile's chat template, llama-server-lib.ps1; launch-record.json is written here.
# Refuses to start when the GGUF or template hash does not match the profile or the
# port is held by something other than the process this script launched
# (launch record, template, settings and priority must all match). It never picks
# another port.
# Exit codes: 0 = server stopped cleanly or the verified instance already runs,
# 1 = refused to start or server crashed.
# -Port and -ListenHost default to the production values; only tests override them.
param(
  [string]$Profile = 'gemma4-e4b',
  [int]$Port = 8091,
  [string]$ListenHost = '0.0.0.0'
)
$ErrorActionPreference = 'Stop'

$LogKeepCount = 10
$LaunchRecordName = 'launch-record.json'

$Root = $PSScriptRoot
. (Join-Path $Root 'llama-server-lib.ps1')
$Exe = Join-Path $Root 'bin\llama-server.exe'
$KeyFile = Join-Path $Root 'llama-api-key'
$LogDir = Join-Path $Root 'logs'
$LaunchRecordFile = Join-Path $Root $LaunchRecordName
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

try {
  $launchProfile = Read-LaunchProfile -Path (Get-LaunchProfilePath -Root $Root -Name $Profile)
  if ($launchProfile.name -cne $Profile) {
    throw "profile file $Profile.json names itself '$($launchProfile.name)'"
  }
} catch { Stop-Refused $_.Exception.Message }
$Gguf = Join-Path $Root $launchProfile.ggufFile
$Template = Join-Path $Root $launchProfile.template

# Task Scheduler starts this script at BelowNormal as well; hashing the 5 GB GGUF
# at that priority starved for minutes while the CPU was at 100%.
Set-ProcessPriority -Process ([Diagnostics.Process]::GetCurrentProcess()) -Priority $launchProfile.priority | Out-Null

Get-ChildItem $LogDir -Filter 'start-*.log' | Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $LogKeepCount | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem $LogDir -Filter 'server-*.log' | Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $LogKeepCount | Remove-Item -Force -ErrorAction SilentlyContinue

foreach ($path in $Exe, $KeyFile) {
  if (-not (Test-Path -LiteralPath $path)) { Stop-Refused "missing file $path" }
}

$files = Get-LaunchFileCheck -Profile $launchProfile -Root $Root
if (-not $files.Ok) { Stop-Refused $files.Reason }
Write-Log "GGUF and template SHA-256 verified (profile $($launchProfile.name), digest $($launchProfile.Sha256))"

$decision = Get-PortDecision -Listener (Get-ListenerProcess -Port $Port) -ExpectedExe $Exe `
  -Profile $launchProfile -Template $Template -Record (Read-LaunchRecord -Path $LaunchRecordFile) -Port $Port
if ($decision.Action -eq 'Refuse') { Stop-Refused $decision.Reason }
if ($decision.Action -eq 'Reuse') {
  Write-Log "NOT STARTING: $($decision.Reason)"
  exit 0
}

$serverArgs = Get-LlamaServerArguments -Gguf $Gguf -Alias $launchProfile.alias -Template $Template `
  -KeyFile $KeyFile -Port $Port -ListenHost $ListenHost -ContextTokens $launchProfile.contextTokens `
  -ParallelSlots $launchProfile.parallelSlots -GpuLayers $launchProfile.gpuLayers
Write-Log "starting $Exe on port $Port (alias $($launchProfile.alias))"
# A record of an earlier process must not outlive it into this launch.
Remove-Item -LiteralPath $LaunchRecordFile -Force -ErrorAction SilentlyContinue
$process = [Diagnostics.Process]::Start((New-ServerStartInfo -Exe $Exe -Arguments $serverArgs))
Set-ProcessPriority -Process $process -Priority $launchProfile.priority | Out-Null
Write-LaunchRecord -Path $LaunchRecordFile -Record (
  New-LaunchRecord -Profile $launchProfile -ProcessId $process.Id -StartTime (Get-ProcessStartTimeText -Process $process))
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
