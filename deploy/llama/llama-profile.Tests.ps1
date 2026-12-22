# Pester 5 tests for the launch profiles, the launch record and the reuse decision.
# Run: Invoke-Pester deploy/llama
BeforeAll {
  . (Join-Path $PSScriptRoot 'llama-server-lib.ps1')
  $script:ProfileDir = Join-Path $PSScriptRoot 'profiles'
  $script:GemmaPath = Join-Path $script:ProfileDir 'gemma4-e4b.json'
  $script:QwenPath = Join-Path $script:ProfileDir 'qwen3-1.7b.json'
  $script:Exe = 'C:\Users\Timo\ask-llama\bin\llama-server.exe'
  $script:Root = 'C:\Users\Timo\ask-llama'
  $script:StartTime = '2026-12-01T15:20:39.0000000Z'
  $script:ListenerPid = 4242

  # Copies the Gemma profile with the given fields replaced or ($null) removed.
  $script:WriteProfile = {
    param([hashtable]$Change = @{}, [string]$Source = $script:GemmaPath)
    $data = Get-Content -LiteralPath $Source -Raw | ConvertFrom-Json -AsHashtable
    foreach ($key in $Change.Keys) {
      if ($null -eq $Change[$key]) { $data.Remove($key) } else { $data[$key] = $Change[$key] }
    }
    $path = Join-Path ([IO.Path]::GetTempPath()) "profile-$([guid]::NewGuid()).json"
    ($data | ConvertTo-Json -Compress) | Set-Content -LiteralPath $path -Encoding utf8
    $path
  }
  $script:LoadProfile = {
    param([hashtable]$Change = @{}, [string]$Source = $script:GemmaPath)
    $path = & $script:WriteProfile $Change $Source
    try { Read-LaunchProfile -Path $path } finally { Remove-Item -LiteralPath $path -Force }
  }

  $script:Gemma = Read-LaunchProfile -Path $script:GemmaPath
  $script:Qwen = Read-LaunchProfile -Path $script:QwenPath
  $script:TemplatePath = {
    param($Profile)
    Join-Path $script:Root $Profile.template
  }
  # A llama-server process as Get-ListenerProcess reports it, running the profile.
  $script:Running = {
    param($Profile, [hashtable]$Change = @{})
    $listener = @{
      Id = $script:ListenerPid
      Path = $script:Exe
      StartTime = $script:StartTime
      Priority = $Profile.priority
      CommandLine = ('"{0}" --model {1} --alias {2} --jinja --chat-template-file {3} -ngl {4} -c {5} -np {6} --no-webui --host 0.0.0.0 --port 8091 --api-key-file K' -f
        $script:Exe, (Join-Path $script:Root $Profile.ggufFile), $Profile.alias, (& $script:TemplatePath $Profile),
        $Profile.gpuLayers, $Profile.contextTokens, $Profile.parallelSlots)
    }
    foreach ($key in $Change.Keys) { $listener[$key] = $Change[$key] }
    [pscustomobject]$listener
  }
  $script:Launched = {
    param($Profile, [hashtable]$Change = @{})
    $record = @{
      schemaVersion = 1; pid = $script:ListenerPid; startTime = $script:StartTime
      profileName = $Profile.name; profileSha256 = $Profile.Sha256
      ggufSha256 = $Profile.ggufSha256; templateSha256 = $Profile.templateSha256
    }
    foreach ($key in $Change.Keys) {
      if ($null -eq $Change[$key]) { $record.Remove($key) } else { $record[$key] = $Change[$key] }
    }
    [pscustomobject]$record
  }
  $script:Decide = {
    param($Profile, $Listener, $Record)
    Get-PortDecision -Listener $Listener -ExpectedExe $script:Exe -Profile $Profile `
      -Template (& $script:TemplatePath $Profile) -Record $Record -Port 8091
  }
}

Describe 'shipped profiles' {
  It 'describe the Gemma 4 E4B profile exactly' {
    $script:Gemma.name | Should -Be 'gemma4-e4b'
    $script:Gemma.backend | Should -Be 'llama-server'
    $script:Gemma.ggufFile | Should -Be 'models/gemma4-e4b.gguf'
    $script:Gemma.ggufSha256 | Should -Be '370c2879f17648d337b0ab4e208fdce348e24d1060064e93d7645daafd56d39c'
    $script:Gemma.alias | Should -Be 'gemma4-e4b@sha256-370c2879f17648d337b0ab4e208fdce348e24d1060064e93d7645daafd56d39c'
    $script:Gemma.template | Should -Be 'gemma4-plain.jinja'
    $script:Gemma.templateSha256 | Should -Be '875a465bafb54e48ca81e68426181cf8403b142c5be308edb03e3a01fd864be5'
    $script:Gemma.contextTokens | Should -Be 16384
    $script:Gemma.parallelSlots | Should -Be 2
    $script:Gemma.gpuLayers | Should -Be 99
    $script:Gemma.priority | Should -Be 'High'
  }
  It 'describe the Qwen 3 1.7B profile exactly' {
    $script:Qwen.name | Should -Be 'qwen3-1.7b'
    $script:Qwen.ggufFile | Should -Be 'models/qwen3-1.7b.gguf'
    $script:Qwen.ggufSha256 | Should -Be '3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6'
    $script:Qwen.alias | Should -Be 'qwen3-1.7b@sha256-3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6'
    $script:Qwen.template | Should -Be 'qwen3-1.7b-ollama.jinja'
    $script:Qwen.templateSha256 | Should -Be 'e265dbe5e1420cdf06dc56a3439cf8e1c8e494a82ada910b38a6fa0eef7d7952'
    $script:Qwen.contextTokens | Should -Be 16384
    $script:Qwen.parallelSlots | Should -Be 2
    $script:Qwen.gpuLayers | Should -Be 99
    $script:Qwen.priority | Should -Be 'High'
  }
  It 'name the template file that is shipped next to them, with its real hash' -ForEach @(
    @{ File = 'gemma4-e4b.json' }, @{ File = 'qwen3-1.7b.json' }) {
    $profile = Read-LaunchProfile -Path (Join-Path $script:ProfileDir $File)
    $template = Join-Path $PSScriptRoot $profile.template
    (Get-Sha256Check -Path $template -Expected $profile.templateSha256).Ok | Should -BeTrue
  }
  It 'use the field names and order of schema version 1' {
    $names = (Get-Content -LiteralPath $script:GemmaPath -Raw | ConvertFrom-Json).PSObject.Properties.Name
    $names | Should -Be @('schemaVersion', 'name', 'backend', 'ggufFile', 'ggufSha256', 'alias', 'template',
      'templateSha256', 'contextTokens', 'parallelSlots', 'gpuLayers', 'priority')
  }
  It 'carry the digest of the profile file' {
    $script:Gemma.Sha256 | Should -Be (Get-FileHash -LiteralPath $script:GemmaPath -Algorithm SHA256).Hash.ToLowerInvariant()
  }
}

Describe 'Read-LaunchProfile' {
  It 'accepts a profile with another context size' {
    (& $script:LoadProfile @{ contextTokens = 2048 }).contextTokens | Should -Be 2048
  }
  It 'refuses a missing field' -ForEach @(
    'schemaVersion', 'name', 'backend', 'ggufFile', 'ggufSha256', 'alias', 'template',
    'templateSha256', 'contextTokens', 'parallelSlots', 'gpuLayers', 'priority' | ForEach-Object { @{ Field = $_ } }) {
    { & $script:LoadProfile @{ $Field = $null } } | Should -Throw "*missing*$Field*"
  }
  It 'refuses an unknown field' {
    { & $script:LoadProfile @{ threads = 8 } } | Should -Throw '*unknown*threads*'
  }
  It 'refuses another schema version' {
    { & $script:LoadProfile @{ schemaVersion = 2 } } | Should -Throw '*schemaVersion*'
  }
  It 'refuses another backend' {
    { & $script:LoadProfile @{ backend = 'ollama' } } | Should -Throw '*backend*'
  }
  It 'refuses a context size that is not a positive whole number' -ForEach @(
    @{ Value = 0 }, @{ Value = -1 }, @{ Value = 4096.5 }, @{ Value = '4096' }, @{ Value = $true }) {
    { & $script:LoadProfile @{ contextTokens = $Value } } | Should -Throw '*contextTokens*'
  }
  It 'refuses zero parallel slots' {
    { & $script:LoadProfile @{ parallelSlots = 0 } } | Should -Throw '*parallelSlots*'
  }
  It 'refuses a negative GPU layer count but accepts zero' {
    { & $script:LoadProfile @{ gpuLayers = -1 } } | Should -Throw '*gpuLayers*'
    (& $script:LoadProfile @{ gpuLayers = 0 }).gpuLayers | Should -Be 0
  }
  It 'refuses a hash that is not 64 lower-case hex characters' -ForEach @(
    @{ Field = 'ggufSha256' }, @{ Field = 'templateSha256' }) {
    { & $script:LoadProfile @{ $Field = 'ABC' } } | Should -Throw "*$Field*"
    { & $script:LoadProfile @{ $Field = ('A' * 64) } } | Should -Throw "*$Field*"
  }
  It 'refuses an alias that does not name the verified GGUF hash' {
    { & $script:LoadProfile @{ alias = 'gemma4-e4b@sha256-' + ('0' * 64) } } | Should -Throw '*alias*'
  }
  It 'refuses an unknown priority' {
    { & $script:LoadProfile @{ priority = 'Turbo' } } | Should -Throw '*priority*'
  }
  It 'refuses file names that leave the install folder' -ForEach @(
    @{ Field = 'ggufFile'; Value = '../models/x.gguf' }, @{ Field = 'ggufFile'; Value = 'C:/x.gguf' },
    @{ Field = 'ggufFile'; Value = '/x.gguf' }, @{ Field = 'template'; Value = '..\t.jinja' },
    @{ Field = 'template'; Value = 'a b.jinja' }) {
    { & $script:LoadProfile @{ $Field = $Value } } | Should -Throw "*$Field*"
  }
  It 'refuses a file that is not JSON' {
    $path = Join-Path ([IO.Path]::GetTempPath()) "profile-$([guid]::NewGuid()).json"
    Set-Content -LiteralPath $path -Value 'not json'
    try { { Read-LaunchProfile -Path $path } | Should -Throw '*JSON*' } finally { Remove-Item -LiteralPath $path }
  }
  It 'refuses a missing file' {
    { Read-LaunchProfile -Path (Join-Path ([IO.Path]::GetTempPath()) "none-$([guid]::NewGuid()).json") } | Should -Throw '*not found*'
  }
}

Describe 'Get-LaunchProfilePath' {
  It 'finds a profile by name in the profiles folder' {
    Get-LaunchProfilePath -Root 'C:\x' -Name 'gemma4-e4b' | Should -Be 'C:\x\profiles\gemma4-e4b.json'
  }
  It 'refuses names that are not plain profile names' -ForEach @(
    @{ Name = '..\x' }, @{ Name = 'a/b' }, @{ Name = '' }, @{ Name = 'A B' }) {
    { Get-LaunchProfilePath -Root 'C:\x' -Name $Name } | Should -Throw '*profile name*'
  }
}

Describe 'Get-LaunchFileCheck' {
  BeforeAll {
    $script:Dir = Join-Path ([IO.Path]::GetTempPath()) "launch-$([guid]::NewGuid())"
    New-Item -ItemType Directory -Path "$script:Dir\models" | Out-Null
    [IO.File]::WriteAllText("$script:Dir\models\m.gguf", 'model')
    [IO.File]::WriteAllText("$script:Dir\t.jinja", 'template')
    $script:ModelHash = (Get-FileHash "$script:Dir\models\m.gguf" -Algorithm SHA256).Hash.ToLowerInvariant()
    $script:TemplateHash = (Get-FileHash "$script:Dir\t.jinja" -Algorithm SHA256).Hash.ToLowerInvariant()
    $script:Check = {
      param([hashtable]$Change = @{})
      $profile = [pscustomobject]@{
        ggufFile = 'models/m.gguf'; ggufSha256 = $script:ModelHash
        template = 't.jinja'; templateSha256 = $script:TemplateHash
      }
      foreach ($key in $Change.Keys) { $profile.$key = $Change[$key] }
      Get-LaunchFileCheck -Profile $profile -Root $script:Dir
    }
  }
  AfterAll { Remove-Item -LiteralPath $script:Dir -Recurse -Force }
  It 'passes when both files match their hashes' {
    (& $script:Check).Ok | Should -BeTrue
  }
  It 'fails on a template with another hash and says so' {
    $result = & $script:Check @{ templateSha256 = ('0' * 64) }
    $result.Ok | Should -BeFalse
    $result.Reason | Should -Match 'template'
    $result.Reason | Should -Match $script:TemplateHash
  }
  It 'fails on a GGUF with another hash and says so' {
    $result = & $script:Check @{ ggufSha256 = ('0' * 64) }
    $result.Ok | Should -BeFalse
    $result.Reason | Should -Match 'GGUF'
  }
  It 'fails on a missing file' {
    $result = & $script:Check @{ template = 'none.jinja' }
    $result.Ok | Should -BeFalse
    $result.Reason | Should -Match 'missing'
  }
}

Describe 'launch record' {
  BeforeAll { $script:RecordPath = Join-Path ([IO.Path]::GetTempPath()) "record-$([guid]::NewGuid()).json" }
  AfterEach { Remove-Item -LiteralPath $script:RecordPath -Force -ErrorAction SilentlyContinue }
  It 'holds the PID, the start time, the profile name and digest and the verified GGUF and template digests, and nothing else' {
    $record = New-LaunchRecord -Profile $script:Gemma -ProcessId 7 -StartTime $script:StartTime
    $record.PSObject.Properties.Name | Should -Be @(
      'schemaVersion', 'pid', 'startTime', 'profileName', 'profileSha256', 'ggufSha256', 'templateSha256')
    $record.pid | Should -Be 7
    $record.profileName | Should -Be 'gemma4-e4b'
    $record.profileSha256 | Should -Be $script:Gemma.Sha256
    $record.ggufSha256 | Should -Be $script:Gemma.ggufSha256
    $record.templateSha256 | Should -Be $script:Gemma.templateSha256
  }
  It 'carries the digests of the profile it was made for' {
    $record = New-LaunchRecord -Profile $script:Qwen -ProcessId 7 -StartTime $script:StartTime
    $record.ggufSha256 | Should -Be $script:Qwen.ggufSha256
    $record.templateSha256 | Should -Be $script:Qwen.templateSha256
  }
  It 'survives a write and a read' {
    $record = New-LaunchRecord -Profile $script:Gemma -ProcessId 7 -StartTime $script:StartTime
    Write-LaunchRecord -Path $script:RecordPath -Record $record
    $read = Read-LaunchRecord -Path $script:RecordPath
    $read.pid | Should -Be 7
    $read.startTime | Should -Be $script:StartTime
    $read.profileSha256 | Should -Be $script:Gemma.Sha256
    $read.ggufSha256 | Should -Be $script:Gemma.ggufSha256
    $read.templateSha256 | Should -Be $script:Gemma.templateSha256
  }
  It 'reads as nothing when the file is missing' {
    Read-LaunchRecord -Path $script:RecordPath | Should -BeNullOrEmpty
  }
  It 'reads as nothing when the file is damaged' {
    Set-Content -LiteralPath $script:RecordPath -Value '{ nope'
    Read-LaunchRecord -Path $script:RecordPath | Should -BeNullOrEmpty
  }
  It 'reads as nothing when a field is missing' {
    Set-Content -LiteralPath $script:RecordPath -Value '{"schemaVersion":1,"pid":7}'
    Read-LaunchRecord -Path $script:RecordPath | Should -BeNullOrEmpty
  }
  It 'reads as nothing when a record of the older shape lacks the digests' -ForEach @('ggufSha256', 'templateSha256') {
    $record = New-LaunchRecord -Profile $script:Gemma -ProcessId 7 -StartTime $script:StartTime
    $record.PSObject.Properties.Remove($_)
    Write-LaunchRecord -Path $script:RecordPath -Record $record
    Read-LaunchRecord -Path $script:RecordPath | Should -BeNullOrEmpty
  }
}

Describe 'Get-PortDecision reuse' {
  It 'starts when nothing listens' {
    (& $script:Decide $script:Gemma $null $null).Action | Should -Be 'Start'
  }
  It 'reuses the launched Gemma process: 16384 context, two slots' {
    $d = & $script:Decide $script:Gemma (& $script:Running $script:Gemma) (& $script:Launched $script:Gemma)
    $d.Action | Should -Be 'Reuse'
    $d.Reason | Should -Match '4242'
  }
  It 'reuses the launched Qwen process: 16384 context, two slots' {
    $d = & $script:Decide $script:Qwen (& $script:Running $script:Qwen) (& $script:Launched $script:Qwen)
    $d.Action | Should -Be 'Reuse'
  }
  It 'matches the exe and template paths case-insensitively and normalised' {
    $running = & $script:Running $script:Gemma @{ Path = 'c:\users\timo\ask-llama\bin\..\bin\LLAMA-SERVER.EXE' }
    (& $script:Decide $script:Gemma $running (& $script:Launched $script:Gemma)).Action | Should -Be 'Reuse'
  }
  It 'refuses <Name> running with a context of <Wrong> instead of <Right>' -ForEach @(
    @{ Name = 'gemma4-e4b'; Right = 16384; Wrong = 2048 },
    @{ Name = 'qwen3-1.7b'; Right = 16384; Wrong = 4096 }) {
    $profile = if ($Name -eq 'gemma4-e4b') { $script:Gemma } else { $script:Qwen }
    $running = & $script:Running $profile
    $running.CommandLine = $running.CommandLine -replace "-c $Right", "-c $Wrong"
    $d = & $script:Decide $profile $running (& $script:Launched $profile)
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match '-c'
    $d.Reason | Should -Match "$Wrong"
  }
  It 'refuses <Name> running without a context option' -ForEach @(
    @{ Name = 'gemma4-e4b'; Right = 16384 },
    @{ Name = 'qwen3-1.7b'; Right = 16384 }) {
    $profile = if ($Name -eq 'gemma4-e4b') { $script:Gemma } else { $script:Qwen }
    $running = & $script:Running $profile
    $running.CommandLine = $running.CommandLine -replace "-c $Right ", ''
    $d = & $script:Decide $profile $running (& $script:Launched $profile)
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match '-c'
  }
  It 'refuses another slot count or GPU layer count' -ForEach @(
    @{ Pattern = '-np 2'; Replacement = '-np 4'; Flag = '-np' },
    @{ Pattern = '-ngl 99'; Replacement = '-ngl 0'; Flag = '-ngl' }) {
    $running = & $script:Running $script:Gemma
    $running.CommandLine = $running.CommandLine -replace $Pattern, $Replacement
    $d = & $script:Decide $script:Gemma $running (& $script:Launched $script:Gemma)
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match $Flag
  }
  It 'refuses <Name> running with the template of the other profile' -ForEach @(
    @{ Name = 'gemma4-e4b'; Own = 'gemma4-plain\.jinja'; Other = 'qwen3-1.7b-ollama.jinja' },
    @{ Name = 'qwen3-1.7b'; Own = 'qwen3-1\.7b-ollama\.jinja'; Other = 'gemma4-plain.jinja' }) {
    $profile = if ($Name -eq 'gemma4-e4b') { $script:Gemma } else { $script:Qwen }
    $running = & $script:Running $profile
    $running.CommandLine = $running.CommandLine -replace $Own, $Other
    $d = & $script:Decide $profile $running (& $script:Launched $profile)
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'template'
  }
  It 'refuses the wrong priority' {
    $running = & $script:Running $script:Gemma @{ Priority = 'BelowNormal' }
    $d = & $script:Decide $script:Gemma $running (& $script:Launched $script:Gemma)
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'priority'
    $d.Reason | Should -Match 'BelowNormal'
  }
  It 'refuses the right alias without a launch record, never reusing on the alias alone' {
    $d = & $script:Decide $script:Gemma (& $script:Running $script:Gemma) $null
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'launch record'
  }
  It 'refuses a stale launch record of another PID' {
    $record = & $script:Launched $script:Gemma @{ pid = 1111 }
    $d = & $script:Decide $script:Gemma (& $script:Running $script:Gemma) $record
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'stale|1111'
  }
  It 'refuses a PID that was reused: same PID, other start time' {
    $record = & $script:Launched $script:Gemma @{ startTime = '2026-11-30T08:00:00.0000000Z' }
    $d = & $script:Decide $script:Gemma (& $script:Running $script:Gemma) $record
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'start time'
  }
  It 'refuses a record of another profile or another profile digest' -ForEach @(
    @{ Change = @{ profileName = 'qwen3-1.7b' }; Match = 'profile' },
    @{ Change = @{ profileSha256 = ('0' * 64) }; Match = 'digest' }) {
    $d = & $script:Decide $script:Gemma (& $script:Running $script:Gemma) (& $script:Launched $script:Gemma $Change)
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match $Match
  }
  It 'refuses the same exe with another alias' {
    $running = & $script:Running $script:Gemma
    $running.CommandLine = $running.CommandLine -replace [regex]::Escape($script:Gemma.alias), 'other@sha256-x'
    $d = & $script:Decide $script:Gemma $running (& $script:Launched $script:Gemma)
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'alias'
  }
  It 'refuses another program and names it' {
    $d = & $script:Decide $script:Gemma (& $script:Running $script:Gemma @{ Path = 'C:\Tools\ollama.exe' }) (& $script:Launched $script:Gemma)
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'ollama.exe'
    $d.Reason | Should -Match '4242'
    $d.Reason | Should -Match '8091'
  }
  It 'refuses when the owner cannot be inspected' {
    $listener = [pscustomobject]@{ Id = 7; Path = $null; CommandLine = $null; StartTime = $null; Priority = $null }
    $d = & $script:Decide $script:Gemma $listener $null
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'cannot'
  }
}

Describe 'Get-CommandLineOption' {
  It 'reads a bare value' {
    Get-CommandLineOption 'x.exe -c 4096 -np 1' -Name '-c' | Should -Be '4096'
  }
  It 'reads a quoted value with spaces' {
    Get-CommandLineOption 'x.exe --chat-template-file "C:\a b\t.jinja" -c 1' -Name '--chat-template-file' | Should -Be 'C:\a b\t.jinja'
  }
  It 'reads --name=value' {
    Get-CommandLineOption 'x.exe --alias=a@b' -Name '--alias' | Should -Be 'a@b'
  }
  It 'does not mistake a longer option for a shorter one' {
    Get-CommandLineOption 'x.exe -ngl 99' -Name '-n' | Should -BeNullOrEmpty
  }
  It 'returns nothing without the option or a command line' {
    Get-CommandLineOption 'x.exe --port 1' -Name '-c' | Should -BeNullOrEmpty
    Get-CommandLineOption $null -Name '-c' | Should -BeNullOrEmpty
  }
}
