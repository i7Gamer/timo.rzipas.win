# Pester 5 tests for llama-server-lib.ps1. Run: Invoke-Pester deploy/llama
BeforeAll {
  . (Join-Path $PSScriptRoot 'llama-server-lib.ps1')
  $script:Alias = 'qwen3-1.7b@sha256-abc'
  $script:Exe = 'C:\Users\Timo\ask llama\bin\llama-server.exe'
  $script:Base = @{
    Gguf = 'C:\Program Files\ask llama\models\m.gguf'
    Alias = $script:Alias
    Template = 'C:\Program Files\ask llama\t.jinja'
    KeyFile = 'C:\Program Files\ask llama\key'
    Port = 8091
    ListenHost = '0.0.0.0'
    ContextTokens = 2048
    ParallelSlots = 1
    GpuLayers = 99
  }
}

Describe 'Get-LlamaServerArguments' {
  It 'keeps every value, including paths with spaces, as one element' {
    $arguments = Get-LlamaServerArguments @script:Base
    $arguments | Should -Contain $script:Base.Gguf
    $arguments | Should -Contain $script:Base.Template
    $arguments | Should -Contain $script:Base.KeyFile
    $arguments | Should -BeOfType [string]
  }
  It 'pairs each flag with its value' {
    $a = Get-LlamaServerArguments @script:Base
    $at = { param($flag) $a[[array]::IndexOf($a, $flag) + 1] }
    & $at '--model' | Should -Be $script:Base.Gguf
    & $at '--alias' | Should -Be $script:Alias
    & $at '--chat-template-file' | Should -Be $script:Base.Template
    & $at '--api-key-file' | Should -Be $script:Base.KeyFile
    & $at '--host' | Should -Be '0.0.0.0'
    & $at '--port' | Should -Be '8091'
    & $at '-c' | Should -Be '2048'
    & $at '-np' | Should -Be '1'
    & $at '-ngl' | Should -Be '99'
  }
  It 'enables jinja and disables the web UI' {
    $a = Get-LlamaServerArguments @script:Base
    $a | Should -Contain '--jinja'
    $a | Should -Contain '--no-webui'
  }
}

Describe 'New-ServerStartInfo' {
  It 'uses ArgumentList so no quoting is needed' {
    $psi = New-ServerStartInfo -Exe $script:Exe -Arguments @('--a', 'b c', 'd')
    $psi.FileName | Should -Be $script:Exe
    $psi.UseShellExecute | Should -BeFalse
    $psi.CreateNoWindow | Should -BeTrue
    $psi.RedirectStandardOutput | Should -BeTrue
    $psi.RedirectStandardError | Should -BeTrue
    @($psi.ArgumentList) | Should -Be @('--a', 'b c', 'd')
  }
  It 'delivers an argument with spaces to a real process intact' {
    $dir = Join-Path ([IO.Path]::GetTempPath()) "pester dir $([guid]::NewGuid())"
    New-Item -ItemType Directory -Path $dir | Out-Null
    try {
      $script = Join-Path $dir 'echo args.ps1'
      Set-Content -LiteralPath $script -Value 'foreach ($a in $args) { "[$a]" }'
      $pwsh = (Get-Process -Id $PID).Path
      $psi = New-ServerStartInfo -Exe $pwsh -Arguments @('-NoProfile', '-File', $script, 'one two', 'three')
      $process = [Diagnostics.Process]::Start($psi)
      $text = $process.StandardOutput.ReadToEnd()
      $process.WaitForExit()
      ($text -split "\r?\n" | Where-Object { $_ }) | Should -Be @('[one two]', '[three]')
    } finally { Remove-Item -LiteralPath $dir -Recurse -Force }
  }
}

Describe 'Set-ProcessPriority' {
  BeforeAll {
    $script:Child = {
      $pwsh = (Get-Process -Id $PID).Path
      [Diagnostics.Process]::Start($pwsh, '-NoProfile -Command Start-Sleep -Seconds 30')
    }
  }
  It 'raises a process from BelowNormal to High and reports the result' {
    $child = & $script:Child
    try {
      $child.PriorityClass = 'BelowNormal'
      $result = Set-ProcessPriority -Process $child -Priority 'High'
      $result | Should -Be 'High'
      $child.Refresh()
      $child.PriorityClass | Should -Be 'High'
    } finally { $child.Kill() }
  }
  It 'leaves a process that already has the priority unchanged' {
    $child = & $script:Child
    try {
      $child.PriorityClass = 'High'
      Set-ProcessPriority -Process $child -Priority 'High' | Should -Be 'High'
    } finally { $child.Kill() }
  }
  It 'rejects an unknown priority name' {
    $child = & $script:Child
    try {
      { Set-ProcessPriority -Process $child -Priority 'Turbo' } | Should -Throw
    } finally { $child.Kill() }
  }
}

Describe 'Get-Sha256Check' {
  BeforeEach {
    $script:File = Join-Path ([IO.Path]::GetTempPath()) "sha-$([guid]::NewGuid()).bin"
    [IO.File]::WriteAllText($script:File, 'abc')
  }
  AfterEach { Remove-Item -LiteralPath $script:File -Force -ErrorAction SilentlyContinue }
  It 'accepts the matching hash in any case' {
    $expected = 'BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD'
    (Get-Sha256Check -Path $script:File -Expected $expected).Ok | Should -BeTrue
  }
  It 'rejects a different hash and reports the actual one' {
    $result = Get-Sha256Check -Path $script:File -Expected ('0' * 64)
    $result.Ok | Should -BeFalse
    $result.Actual | Should -Be 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  }
}

Describe 'Get-CommandLineAlias' {
  It 'reads a bare alias' {
    Get-CommandLineAlias 'llama-server.exe --model m --alias x@y --port 1' | Should -Be 'x@y'
  }
  It 'reads a quoted alias containing spaces' {
    Get-CommandLineAlias 'llama-server.exe --alias "a b" --port 1' | Should -Be 'a b'
  }
  It 'reads --alias=value' {
    Get-CommandLineAlias 'llama-server.exe --alias=x@y' | Should -Be 'x@y'
  }
  It 'returns null without an alias or command line' {
    Get-CommandLineAlias 'llama-server.exe --port 1' | Should -BeNullOrEmpty
    Get-CommandLineAlias $null | Should -BeNullOrEmpty
  }
}

Describe 'Get-PortDecision' {
  BeforeAll {
    $script:Decide = {
      param($Listener)
      Get-PortDecision -Listener $Listener -ExpectedExe $script:Exe -ExpectedAlias $script:Alias -Port 8091
    }
    $script:Running = {
      param($Path = $script:Exe, $Alias = $script:Alias)
      [pscustomobject]@{ Id = 4242; Path = $Path; CommandLine = "`"$Path`" --alias $Alias --port 8091" }
    }
  }
  It 'starts when nothing listens' {
    (& $script:Decide $null).Action | Should -Be 'Start'
  }
  It 'leaves the verified instance alone' {
    $d = & $script:Decide (& $script:Running)
    $d.Action | Should -Be 'Reuse'
    $d.Reason | Should -Match '4242'
  }
  It 'matches the exe path case-insensitively and normalised' {
    $d = & $script:Decide (& $script:Running 'c:\users\timo\ask llama\bin\..\bin\LLAMA-SERVER.EXE')
    $d.Action | Should -Be 'Reuse'
  }
  It 'refuses the same exe with another alias' {
    $d = & $script:Decide (& $script:Running $script:Exe 'other@sha256-x')
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'alias'
  }
  It 'refuses another program and names it' {
    $d = & $script:Decide (& $script:Running 'C:\Tools\ollama.exe')
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'ollama.exe'
    $d.Reason | Should -Match '4242'
    $d.Reason | Should -Match '8091'
  }
  It 'refuses when the owner cannot be inspected' {
    $d = & $script:Decide ([pscustomobject]@{ Id = 7; Path = $null; CommandLine = $null })
    $d.Action | Should -Be 'Refuse'
    $d.Reason | Should -Match 'cannot'
  }
}
