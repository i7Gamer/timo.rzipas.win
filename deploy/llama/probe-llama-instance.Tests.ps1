# Pester 5 tests for the instance probe: what it prints for the evaluator's
# --instance-probe-command, and when it refuses. Run: Invoke-Pester deploy/llama
BeforeAll {
  . (Join-Path $PSScriptRoot 'llama-server-lib.ps1')
  $script:ProbeScript = Join-Path $PSScriptRoot 'probe-llama-instance.ps1'
  $script:ProfileNames = 'gemma4-e4b', 'qwen3-1.7b'
  $script:StartTime = '2026-12-01T15:20:39.0000000Z'
  $script:ListenerPid = 4242
  $script:Port = 8091
  $script:OutputKeys = 'pid', 'startTime', 'profileName', 'profileSha256', 'ggufSha256', 'templateSha256'

  $script:LoadProfile = {
    param([string]$Name)
    Read-LaunchProfile -Path (Get-LaunchProfilePath -Root $PSScriptRoot -Name $Name)
  }
  $script:Listener = {
    param([hashtable]$Change = @{})
    $listener = @{ Id = $script:ListenerPid; StartTime = $script:StartTime }
    foreach ($key in $Change.Keys) { $listener[$key] = $Change[$key] }
    [pscustomobject]$listener
  }
  $script:Record = {
    param($Profile, [hashtable]$Change = @{})
    $record = New-LaunchRecord -Profile $Profile -ProcessId $script:ListenerPid -StartTime $script:StartTime
    foreach ($key in $Change.Keys) { $record.$key = $Change[$key] }
    $record
  }
}

Describe 'Get-InstanceReport' {
  It 'reports the launch record of <Name> when pid and start time match the live process' -ForEach @(
    @{ Name = 'gemma4-e4b' }, @{ Name = 'qwen3-1.7b' }) {
    $profile = & $script:LoadProfile $Name
    $report = Get-InstanceReport -Listener (& $script:Listener) -Record (& $script:Record $profile) -Port $script:Port
    $report.Ok | Should -BeTrue
    $instance = $report.Instance
    $instance.PSObject.Properties.Name | Should -Be $script:OutputKeys
    $instance.pid | Should -Be $script:ListenerPid
    $instance.startTime | Should -Be $script:StartTime
    $instance.profileName | Should -Be $profile.name
    $instance.profileSha256 | Should -Be $profile.Sha256
    $instance.ggufSha256 | Should -Be $profile.ggufSha256
    $instance.templateSha256 | Should -Be $profile.templateSha256
  }
  It 'accepts the same instant written with another time notation' {
    $profile = & $script:LoadProfile 'gemma4-e4b'
    $listener = & $script:Listener @{ StartTime = '2026-12-01T16:20:39.0000000+01:00' }
    (Get-InstanceReport -Listener $listener -Record (& $script:Record $profile) -Port $script:Port).Ok | Should -BeTrue
  }
  It 'refuses when nothing listens on the port' {
    $profile = & $script:LoadProfile 'gemma4-e4b'
    $report = Get-InstanceReport -Listener $null -Record (& $script:Record $profile) -Port $script:Port
    $report.Ok | Should -BeFalse
    $report.Reason | Should -Match "$script:Port"
    $report.Reason | Should -Match 'listen'
    $report.Instance | Should -BeNullOrEmpty
  }
  It 'refuses when the live start time cannot be read' {
    $profile = & $script:LoadProfile 'gemma4-e4b'
    $report = Get-InstanceReport -Listener (& $script:Listener @{ StartTime = $null }) -Record (& $script:Record $profile) -Port $script:Port
    $report.Ok | Should -BeFalse
    $report.Reason | Should -Match 'start time'
  }
  It 'refuses without a launch record, for <Name>' -ForEach @(
    @{ Name = 'gemma4-e4b' }, @{ Name = 'qwen3-1.7b' }) {
    $report = Get-InstanceReport -Listener (& $script:Listener) -Record $null -Port $script:Port
    $report.Ok | Should -BeFalse
    $report.Reason | Should -Match 'launch record'
    $report.Instance | Should -BeNullOrEmpty
  }
  It 'refuses a stale record of another PID, for <Name>' -ForEach @(
    @{ Name = 'gemma4-e4b' }, @{ Name = 'qwen3-1.7b' }) {
    $profile = & $script:LoadProfile $Name
    $report = Get-InstanceReport -Listener (& $script:Listener) -Record (& $script:Record $profile @{ pid = 1111 }) -Port $script:Port
    $report.Ok | Should -BeFalse
    $report.Reason | Should -Match '1111'
    $report.Reason | Should -Match "$script:ListenerPid"
  }
  It 'refuses a PID that was reused: same PID, other start time, for <Name>' -ForEach @(
    @{ Name = 'gemma4-e4b' }, @{ Name = 'qwen3-1.7b' }) {
    $profile = & $script:LoadProfile $Name
    $record = & $script:Record $profile @{ startTime = '2026-11-30T08:00:00.0000000Z' }
    $report = Get-InstanceReport -Listener (& $script:Listener) -Record $record -Port $script:Port
    $report.Ok | Should -BeFalse
    $report.Reason | Should -Match 'start time'
    $report.Instance | Should -BeNullOrEmpty
  }
}

Describe 'probe script' {
  BeforeAll {
    $script:Install = Join-Path ([IO.Path]::GetTempPath()) "probe-$([guid]::NewGuid())"
    New-Item -ItemType Directory -Path "$script:Install\profiles" | Out-Null
    foreach ($file in 'probe-llama-instance.ps1', 'llama-server-lib.ps1') {
      Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) $script:Install
    }
    foreach ($name in $script:ProfileNames) {
      Copy-Item -LiteralPath (Join-Path $PSScriptRoot "profiles\$name.json") "$script:Install\profiles"
    }
    # This process is the listener the probe will find.
    $script:Server = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $script:Server.Start()
    $script:LivePort = $script:Server.LocalEndpoint.Port
    $script:RecordPath = Join-Path $script:Install 'launch-record.json'
    $script:Probe = {
      param([string[]]$Arguments)
      $pwsh = (Get-Process -Id $PID).Path
      $stdout = & $pwsh -NoProfile -File "$script:Install\probe-llama-instance.ps1" @Arguments 2>$null
      [pscustomobject]@{ Exit = $LASTEXITCODE; Output = ($stdout -join "`n") }
    }
  }
  AfterAll {
    $script:Server.Stop()
    Remove-Item -LiteralPath $script:Install -Recurse -Force
  }
  AfterEach { Remove-Item -LiteralPath $script:RecordPath -Force -ErrorAction SilentlyContinue }

  It 'prints the record as JSON, and only that, for <Name>' -ForEach @(
    @{ Name = 'gemma4-e4b' }, @{ Name = 'qwen3-1.7b' }) {
    $profile = & $script:LoadProfile $Name
    $self = Get-Process -Id $PID
    Write-LaunchRecord -Path $script:RecordPath -Record (
      New-LaunchRecord -Profile $profile -ProcessId $PID -StartTime (Get-ProcessStartTimeText -Process $self))
    $result = & $script:Probe @('-Profile', $Name, '-Port', $script:LivePort)
    $result.Exit | Should -Be 0
    $json = $result.Output | ConvertFrom-Json
    $json.PSObject.Properties.Name | Should -Be $script:OutputKeys
    $json.pid | Should -Be $PID
    $json.ggufSha256 | Should -Be $profile.ggufSha256
    $json.templateSha256 | Should -Be $profile.templateSha256
  }
  It 'exits non-zero with a reason and no output when the record is missing' {
    $result = & $script:Probe @('-Port', $script:LivePort)
    $result.Exit | Should -Not -Be 0
    $result.Output | Should -BeNullOrEmpty
  }
  It 'exits non-zero with no output when the record is stale' {
    $profile = & $script:LoadProfile 'gemma4-e4b'
    Write-LaunchRecord -Path $script:RecordPath -Record (
      New-LaunchRecord -Profile $profile -ProcessId $PID -StartTime '2026-11-30T08:00:00.0000000Z')
    $result = & $script:Probe @('-Port', $script:LivePort)
    $result.Exit | Should -Not -Be 0
    $result.Output | Should -BeNullOrEmpty
  }
  It 'exits non-zero when nothing listens' {
    $free = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $free.Start()
    $freePort = $free.LocalEndpoint.Port
    $free.Stop()
    $result = & $script:Probe @('-Port', $freePort)
    $result.Exit | Should -Not -Be 0
    $result.Output | Should -BeNullOrEmpty
  }
  It 'exits non-zero for an unknown profile' {
    $result = & $script:Probe @('-Profile', 'nope', '-Port', $script:LivePort)
    $result.Exit | Should -Not -Be 0
    $result.Output | Should -BeNullOrEmpty
  }
}

Describe 'probe script parameters' {
  It 'defaults to the Gemma profile and the production port' {
    $ast = [Management.Automation.Language.Parser]::ParseFile($script:ProbeScript, [ref]$null, [ref]$null)
    $defaults = @{}
    foreach ($parameter in $ast.ParamBlock.Parameters) {
      $defaults[$parameter.Name.VariablePath.UserPath] = $parameter.DefaultValue.Value
    }
    $defaults['Profile'] | Should -Be 'gemma4-e4b'
    $defaults['Port'] | Should -Be 8091
  }
}
