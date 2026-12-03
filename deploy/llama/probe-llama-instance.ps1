# Prints which llama-server instance owns the port, for the evaluator's
# --instance-probe-command: the launch record (launch-record.json, written by
# start-llama-server.ps1) as one JSON line, but only when its PID and start time
# are those of the live listener. Otherwise it prints nothing on stdout, says why
# on stderr and exits 1, so a stale or foreign record is never reported as evidence.
# Output: {"pid":n,"startTime":"...","profileName":"...","profileSha256":"...",
# "ggufSha256":"...","templateSha256":"..."}
# -Profile only selects which profile file is validated; -Port defaults to the production port.
param(
  [string]$Profile = 'gemma4-e4b',
  [int]$Port = 8091
)
$ErrorActionPreference = 'Stop'

$LaunchRecordName = 'launch-record.json'
$RefusedExitCode = 1

. (Join-Path $PSScriptRoot 'llama-server-lib.ps1')

function Stop-Refused([string]$Reason) {
  [Console]::Error.WriteLine("REFUSED: $Reason")
  exit $RefusedExitCode
}

try {
  $launchProfile = Read-LaunchProfile -Path (Get-LaunchProfilePath -Root $PSScriptRoot -Name $Profile)
} catch { Stop-Refused $_.Exception.Message }

$report = Get-InstanceReport -Listener (Get-ListenerProcess -Port $Port) `
  -Record (Read-LaunchRecord -Path (Join-Path $PSScriptRoot $LaunchRecordName)) -Port $Port
if (-not $report.Ok) { Stop-Refused "$($report.Reason) (profile $($launchProfile.name))" }
$report.Instance | ConvertTo-Json -Compress
