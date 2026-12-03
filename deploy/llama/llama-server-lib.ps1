# Helpers for start-llama-server.ps1 (dot-sourced). Tested by
# llama-server-lib.Tests.ps1 and llama-profile.Tests.ps1: Invoke-Pester deploy/llama

function Get-LlamaServerArguments {
  param(
    [string]$Gguf, [string]$Alias, [string]$Template, [string]$KeyFile,
    [int]$Port, [string]$ListenHost,
    [int]$ContextTokens, [int]$ParallelSlots, [int]$GpuLayers
  )
  # One element per value: ProcessStartInfo.ArgumentList quotes each itself.
  [string[]]@(
    '--model', $Gguf,
    '--alias', $Alias,
    '--jinja', '--chat-template-file', $Template,
    '-ngl', "$GpuLayers",
    '-c', "$ContextTokens",
    '-np', "$ParallelSlots",
    '--no-webui',
    '--host', $ListenHost, '--port', "$Port",
    '--api-key-file', $KeyFile
  )
}

function New-ServerStartInfo {
  param([string]$Exe, [string[]]$Arguments)
  $psi = [Diagnostics.ProcessStartInfo]::new($Exe)
  foreach ($argument in $Arguments) { $psi.ArgumentList.Add($argument) }
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi
}

function Set-ProcessPriority {
  param(
    [Diagnostics.Process]$Process,
    [ValidateSet('Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High', 'RealTime')]
    [string]$Priority
  )
  $Process.PriorityClass = $Priority
  $Process.Refresh()
  [string]$Process.PriorityClass
}

function Get-Sha256Check {
  param([string]$Path, [string]$Expected)
  $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
  [pscustomobject]@{
    Ok = ($actual -eq $Expected.ToLowerInvariant())
    Actual = $actual
    Expected = $Expected.ToLowerInvariant()
  }
}

# Launch profile: one JSON file per runtime in profiles\, schema version 1. Every
# setting of a launch lives there; the start script holds none of them.
$script:ProfileSchemaVersion = 1
$script:ProfileBackend = 'llama-server'
$script:ProfileNamePattern = '^[a-z0-9][a-z0-9.-]*$'
$script:RelativeFilePattern = '^(?!/)(?![A-Za-z]:)(?!.*\.\.)[A-Za-z0-9._/-]+$'
$script:Sha256Pattern = '^[0-9a-f]{64}$'
$script:Priorities = 'Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High', 'RealTime'
$script:ProfileFieldKinds = [ordered]@{
  schemaVersion = 'integer'; name = 'name'; backend = 'backend'; ggufFile = 'file'
  ggufSha256 = 'sha256'; alias = 'alias'; template = 'file'; templateSha256 = 'sha256'
  contextTokens = 'positive'; parallelSlots = 'positive'; gpuLayers = 'nonnegative'; priority = 'priority'
}
$script:LaunchRecordFields = 'schemaVersion', 'pid', 'startTime', 'profileName', 'profileSha256', 'ggufSha256', 'templateSha256'

function Get-LaunchProfilePath {
  param([string]$Root, [string]$Name)
  if ($Name -notmatch $script:ProfileNamePattern) { throw "invalid profile name '$Name'" }
  Join-Path (Join-Path $Root 'profiles') "$Name.json"
}

function Test-ProfileValue {
  param([string]$Kind, $Value, $Profile)
  $isInteger = $Value -is [int] -or $Value -is [long]
  switch ($Kind) {
    'integer' { $isInteger -and $Value -eq $script:ProfileSchemaVersion }
    'name' { $Value -is [string] -and $Value -match $script:ProfileNamePattern }
    'backend' { $Value -is [string] -and $Value -ceq $script:ProfileBackend }
    'file' { $Value -is [string] -and $Value -match $script:RelativeFilePattern }
    'sha256' { $Value -is [string] -and $Value -cmatch $script:Sha256Pattern }
    'alias' { $Value -is [string] -and $Value -ceq "$($Profile.name)@sha256-$($Profile.ggufSha256)" }
    'positive' { $isInteger -and $Value -ge 1 }
    'nonnegative' { $isInteger -and $Value -ge 0 }
    'priority' { $Value -is [string] -and $script:Priorities -ccontains $Value }
  }
}

# Reads and validates a profile; refuses missing and unknown fields. The result
# carries Sha256, the digest of the file, which the launch record names.
function Read-LaunchProfile {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { throw "profile file not found: $Path" }
  $text = Get-Content -LiteralPath $Path -Raw
  try { $data = $text | ConvertFrom-Json -ErrorAction Stop } catch { throw "profile $Path is not valid JSON" }
  if ($data -isnot [pscustomobject]) { throw "profile $Path is not valid JSON: expected an object" }
  $present = @($data.PSObject.Properties.Name)
  foreach ($field in $script:ProfileFieldKinds.Keys) {
    if ($present -cnotcontains $field) { throw "profile ${Path}: missing field '$field'" }
  }
  foreach ($field in $present) {
    if (-not $script:ProfileFieldKinds.Contains($field)) { throw "profile ${Path}: unknown field '$field'" }
  }
  foreach ($field in $script:ProfileFieldKinds.Keys) {
    if (-not (Test-ProfileValue -Kind $script:ProfileFieldKinds[$field] -Value $data.$field -Profile $data)) {
      throw "profile ${Path}: invalid value for field '$field'"
    }
  }
  $data | Add-Member -NotePropertyName Sha256 -NotePropertyValue (
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant())
  $data
}

# Hashes the GGUF and the chat template of a profile; a missing file or a hash
# that differs from the profile is a refusal reason.
function Get-LaunchFileCheck {
  param($Profile, [string]$Root)
  foreach ($file in @(
      @{ Label = 'template'; Path = $Profile.template; Hash = $Profile.templateSha256 },
      @{ Label = 'GGUF'; Path = $Profile.ggufFile; Hash = $Profile.ggufSha256 })) {
    $full = Join-Path $Root $file.Path
    if (-not (Test-Path -LiteralPath $full)) {
      return [pscustomobject]@{ Ok = $false; Reason = "missing file $full" }
    }
    $check = Get-Sha256Check -Path $full -Expected $file.Hash
    if (-not $check.Ok) {
      return [pscustomobject]@{
        Ok = $false
        Reason = "$($file.Label) SHA-256 mismatch: expected $($check.Expected), got $($check.Actual)"
      }
    }
  }
  [pscustomobject]@{ Ok = $true; Reason = $null }
}

# The launch record names the process the start script started: PID, process start
# time (UTC, round-trip format), profile name and profile file digest. No secrets.
function New-LaunchRecord {
  param($Profile, [int]$ProcessId, [string]$StartTime)
  [pscustomobject][ordered]@{
    schemaVersion = $script:ProfileSchemaVersion
    pid = $ProcessId
    startTime = $StartTime
    profileName = $Profile.name
    profileSha256 = $Profile.Sha256
    ggufSha256 = $Profile.ggufSha256
    templateSha256 = $Profile.templateSha256
  }
}

function Write-LaunchRecord {
  param([string]$Path, $Record)
  $Record | ConvertTo-Json -Compress | Set-Content -LiteralPath $Path -Encoding utf8
}

# Null when the file is missing, damaged or lacks a field.
function Read-LaunchRecord {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  try { $record = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json -DateKind String -ErrorAction Stop } catch { return $null }
  if ($record -isnot [pscustomobject]) { return $null }
  foreach ($field in $script:LaunchRecordFields) {
    if (@($record.PSObject.Properties.Name) -cnotcontains $field) { return $null }
  }
  $record
}

function Get-ProcessStartTimeText {
  param([Diagnostics.Process]$Process)
  $Process.StartTime.ToUniversalTime().ToString('o')
}

function Get-CommandLineOption {
  param([string]$CommandLine, [string]$Name)
  if ($CommandLine -match "(?:^|\s)$([regex]::Escape($Name))(?:\s+|=)(?:`"([^`"]*)`"|(\S+))") {
    if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
  }
}

function Get-ListenerProcess {
  param([int]$Port)
  $connection = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $connection) { return $null }
  $id = $connection.OwningProcess
  $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
  $process = Get-Process -Id $id -ErrorAction SilentlyContinue
  [pscustomobject]@{
    Id = $id
    Path = $cim.ExecutablePath
    CommandLine = $cim.CommandLine
    StartTime = if ($process) { Get-ProcessStartTimeText -Process $process } else { $null }
    Priority = if ($process) { [string]$process.PriorityClass } else { $null }
  }
}

function Test-SamePath([string]$A, [string]$B) {
  [string]::Equals([IO.Path]::GetFullPath($A), [IO.Path]::GetFullPath($B), 'OrdinalIgnoreCase')
}

function Test-SameInstant([string]$A, [string]$B) {
  $first = [DateTimeOffset]::MinValue
  $second = [DateTimeOffset]::MinValue
  $styles = [Globalization.DateTimeStyles]::RoundtripKind
  [DateTimeOffset]::TryParse($A, [Globalization.CultureInfo]::InvariantCulture, $styles, [ref]$first) -and
  [DateTimeOffset]::TryParse($B, [Globalization.CultureInfo]::InvariantCulture, $styles, [ref]$second) -and
  $first -eq $second
}

# First reason why the launch record does not describe the live listener, else null.
function Get-RecordMismatch {
  param($Listener, $Record)
  if (-not $Record) {
    return "launch record missing or unreadable for PID $($Listener.Id): the server was not started by this script, so it is not reused on its alias alone"
  }
  if ($Record.pid -ne $Listener.Id) {
    return "launch record is stale: it names PID $($Record.pid), the listener is PID $($Listener.Id)"
  }
  if (-not (Test-SameInstant $Record.startTime $Listener.StartTime)) {
    return "PID $($Listener.Id) was reused: launch record start time $($Record.startTime) differs from process start time $($Listener.StartTime)"
  }
}

# What the evaluator's --instance-probe-command prints: the launch record of the
# process that owns the port, only when the record is that process's own.
function Get-InstanceReport {
  param($Listener, $Record, [int]$Port)
  $refuse = { param([string]$Reason) [pscustomobject]@{ Ok = $false; Reason = $Reason; Instance = $null } }
  if (-not $Listener) { return & $refuse "nothing listens on port $Port" }
  if (-not $Listener.StartTime) { return & $refuse "the start time of PID $($Listener.Id) on port $Port cannot be read" }
  $mismatch = Get-RecordMismatch -Listener $Listener -Record $Record
  if ($mismatch) { return & $refuse $mismatch }
  $instance = [pscustomobject][ordered]@{
    pid = $Record.pid
    startTime = $Record.startTime
    profileName = $Record.profileName
    profileSha256 = $Record.profileSha256
    ggufSha256 = $Record.ggufSha256
    templateSha256 = $Record.templateSha256
  }
  [pscustomobject]@{ Ok = $true; Reason = $null; Instance = $instance }
}

# First reason why a running server is not the one this profile launched, else null.
function Get-ReuseMismatch {
  param($Listener, $Profile, [string]$Template, $Record)
  $instanceMismatch = Get-RecordMismatch -Listener $Listener -Record $Record
  if ($instanceMismatch) { return $instanceMismatch }
  if ($Record.profileName -cne $Profile.name) {
    return "launch record is for profile '$($Record.profileName)', expected '$($Profile.name)'"
  }
  if ($Record.profileSha256 -cne $Profile.Sha256) {
    return "launch record profile digest $($Record.profileSha256) differs from the profile file digest $($Profile.Sha256)"
  }
  $running = Get-CommandLineOption $Listener.CommandLine -Name '--chat-template-file'
  if (-not $running -or -not (Test-SamePath $running $Template)) {
    return "running with chat template '$running', profile requires '$Template'"
  }
  foreach ($option in @(
      @{ Flag = '-c'; Want = "$($Profile.contextTokens)" },
      @{ Flag = '-np'; Want = "$($Profile.parallelSlots)" },
      @{ Flag = '-ngl'; Want = "$($Profile.gpuLayers)" })) {
    $got = Get-CommandLineOption $Listener.CommandLine -Name $option.Flag
    if ($got -cne $option.Want) { return "running with $($option.Flag) '$got', profile requires $($option.Want)" }
  }
  if ($Listener.Priority -cne $Profile.priority) {
    return "running at priority $($Listener.Priority), profile requires $($Profile.priority)"
  }
}

# Start: port is free. Reuse: the listener is the process this script launched
# (exe, alias, launch record, template, settings and priority all match). Refuse:
# anything else; never pick another port.
function Get-PortDecision {
  param($Listener, [string]$ExpectedExe, $Profile, [string]$Template, $Record, [int]$Port)
  if (-not $Listener) {
    return [pscustomobject]@{ Action = 'Start'; Reason = "port $Port is free" }
  }
  if (-not $Listener.Path -or -not $Listener.CommandLine) {
    return [pscustomobject]@{
      Action = 'Refuse'
      Reason = "port $Port is held by PID $($Listener.Id), which cannot be inspected"
    }
  }
  if (-not (Test-SamePath $Listener.Path $ExpectedExe)) {
    return [pscustomobject]@{
      Action = 'Refuse'
      Reason = "port $Port is held by PID $($Listener.Id) ($($Listener.Path)), not $ExpectedExe"
    }
  }
  $alias = Get-CommandLineOption $Listener.CommandLine -Name '--alias'
  if ($alias -cne $Profile.alias) {
    return [pscustomobject]@{
      Action = 'Refuse'
      Reason = "port $Port is held by PID $($Listener.Id) running $ExpectedExe with alias '$alias', expected '$($Profile.alias)'"
    }
  }
  $mismatch = Get-ReuseMismatch -Listener $Listener -Profile $Profile -Template $Template -Record $Record
  if ($mismatch) {
    return [pscustomobject]@{ Action = 'Refuse'; Reason = "port $Port is held by PID $($Listener.Id): $mismatch" }
  }
  [pscustomobject]@{
    Action = 'Reuse'
    Reason = "PID $($Listener.Id) already serves $($Profile.alias) on port $Port, as launched"
  }
}
