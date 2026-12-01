# Helpers for start-llama-server.ps1 (dot-sourced). Tested by
# llama-server-lib.Tests.ps1: Invoke-Pester deploy/llama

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

function Get-CommandLineAlias {
  param([string]$CommandLine)
  if ($CommandLine -match '(?:^|\s)--alias(?:\s+|=)(?:"([^"]*)"|(\S+))') {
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
  [pscustomobject]@{
    Id = $id
    Path = $cim.ExecutablePath
    CommandLine = $cim.CommandLine
  }
}

function Test-SamePath([string]$A, [string]$B) {
  [string]::Equals([IO.Path]::GetFullPath($A), [IO.Path]::GetFullPath($B), 'OrdinalIgnoreCase')
}

# Start: port is free. Reuse: the listener is the verified instance (same exe,
# same alias), leave it alone. Refuse: anything else; never pick another port.
function Get-PortDecision {
  param($Listener, [string]$ExpectedExe, [string]$ExpectedAlias, [int]$Port)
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
  $alias = Get-CommandLineAlias $Listener.CommandLine
  if ($alias -ne $ExpectedAlias) {
    return [pscustomobject]@{
      Action = 'Refuse'
      Reason = "port $Port is held by PID $($Listener.Id) running $ExpectedExe with alias '$alias', expected '$ExpectedAlias'"
    }
  }
  [pscustomobject]@{
    Action = 'Reuse'
    Reason = "PID $($Listener.Id) already serves $ExpectedAlias on port $Port"
  }
}
