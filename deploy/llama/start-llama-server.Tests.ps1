# Pester 5 tests for how start-llama-server.ps1 uses the launch profile, and for the
# shipped chat template. Run: Invoke-Pester deploy/llama
BeforeAll {
  . (Join-Path $PSScriptRoot 'llama-server-lib.ps1')
  $script:StartScript = Join-Path $PSScriptRoot 'start-llama-server.ps1'
  $script:TemplateFile = Join-Path $PSScriptRoot 'gemma4-plain.jinja'
  $script:Text = Get-Content -LiteralPath $script:StartScript -Raw
  $script:Ast = [Management.Automation.Language.Parser]::ParseFile($script:StartScript, [ref]$null, [ref]$null)

  # Offset of the first call of a command in the start script.
  $script:CallPosition = {
    param([string]$CommandName)
    $call = $script:Ast.Find({
        param($node)
        $node -is [Management.Automation.Language.CommandAst] -and
        $node.GetCommandName() -eq $CommandName
      }, $true)
    if ($call) { $call.Extent.StartOffset }
  }
}

Describe 'profile parameter' {
  It 'takes -Profile and defaults to the Gemma 4 E4B profile' {
    $parameter = $script:Ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'Profile' }
    $parameter | Should -Not -BeNullOrEmpty
    $parameter.StaticType | Should -Be ([string])
    $parameter.DefaultValue.Value | Should -Be 'gemma4-e4b'
  }
  It 'has a shipped profile file for its default' {
    Test-Path -LiteralPath (Get-LaunchProfilePath -Root $PSScriptRoot -Name 'gemma4-e4b') | Should -BeTrue
  }
}

Describe 'no setting is duplicated in the script' {
  BeforeAll {
    $script:Gemma = Read-LaunchProfile -Path (Get-LaunchProfilePath -Root $PSScriptRoot -Name 'gemma4-e4b')
    $script:Qwen = Read-LaunchProfile -Path (Get-LaunchProfilePath -Root $PSScriptRoot -Name 'qwen3-1.7b')
  }
  It 'holds no hash, alias, file name, context size or priority of a profile' {
    foreach ($profile in $script:Gemma, $script:Qwen) {
      $script:Text | Should -Not -Match ([regex]::Escape($profile.ggufSha256))
      $script:Text | Should -Not -Match ([regex]::Escape($profile.templateSha256))
      $script:Text | Should -Not -Match ([regex]::Escape($profile.template))
    }
    # Only the default of -Profile may name a profile.
    $script:Text | Should -Not -Match ([regex]::Escape($script:Qwen.name))
    ([regex]::Matches($script:Text, [regex]::Escape($script:Gemma.name))).Count | Should -Be 1
    $script:Text | Should -Not -Match '\b(4096|2048)\b'
    $script:Text | Should -Not -Match "'High'"
  }
  It 'does not assign a context size, slot count, GPU layer count or priority itself' {
    $assigned = $script:Ast.FindAll({
        param($node)
        $node -is [Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left -is [Management.Automation.Language.VariableExpressionAst]
      }, $false) | ForEach-Object { $_.Left.VariablePath.UserPath }
    $assigned | Should -Not -Contain 'ContextTokens'
    $assigned | Should -Not -Contain 'ParallelSlots'
    $assigned | Should -Not -Contain 'GpuLayersAll'
    $assigned | Should -Not -Contain 'ServerPriority'
    $assigned | Should -Not -Contain 'ModelAlias'
  }
  It 'passes exactly the flags of the measured run, taken from the profile' {
    foreach ($profile in $script:Gemma, $script:Qwen) {
      $arguments = Get-LlamaServerArguments -Gguf 'G' -Alias $profile.alias -Template 'T' `
        -KeyFile 'K' -Port 8091 -ListenHost '0.0.0.0' -ContextTokens $profile.contextTokens `
        -ParallelSlots $profile.parallelSlots -GpuLayers $profile.gpuLayers
      $arguments | Should -Be @(
        '--model', 'G', '--alias', $profile.alias, '--jinja', '--chat-template-file', 'T',
        '-ngl', '99', '-c', "$($profile.contextTokens)", '-np', '1', '--no-webui',
        '--host', '0.0.0.0', '--port', '8091', '--api-key-file', 'K')
    }
    $script:Text | Should -Match 'Get-LlamaServerArguments[^\r\n]*\$Profile|\$launchProfile'
  }
}

Describe 'start order' {
  It 'reads and validates the profile before anything else' {
    $read = & $script:CallPosition 'Read-LaunchProfile'
    $raise = & $script:CallPosition 'Set-ProcessPriority'
    $read | Should -Not -BeNullOrEmpty
    $read | Should -BeLessThan $raise
  }
  It 'raises its own priority before it hashes the GGUF and the template' {
    $raise = & $script:CallPosition 'Set-ProcessPriority'
    $hash = & $script:CallPosition 'Get-LaunchFileCheck'
    $raise | Should -Not -BeNullOrEmpty
    $hash | Should -Not -BeNullOrEmpty
    $raise | Should -BeLessThan $hash
  }
  It 'raises the priority of the current process, to the one in the profile' {
    $script:Text | Should -Match 'Set-ProcessPriority\s+-Process\s+\(?\[Diagnostics\.Process\]::GetCurrentProcess\(\)\)?\s+-Priority\s+\$\w+\.priority'
  }
  It 'hashes the files before it decides about the port' {
    (& $script:CallPosition 'Get-LaunchFileCheck') | Should -BeLessThan (& $script:CallPosition 'Get-PortDecision')
  }
  It 'passes the launch record to the decision, and writes a new one after the start' {
    $decision = $script:Ast.Find({
        param($node)
        $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -eq 'Get-PortDecision'
      }, $true)
    $read = & $script:CallPosition 'Read-LaunchRecord'
    $read | Should -BeGreaterThan $decision.Extent.StartOffset
    $read | Should -BeLessThan $decision.Extent.EndOffset
    (& $script:CallPosition 'Write-LaunchRecord') | Should -BeGreaterThan $decision.Extent.EndOffset
  }
  It 'writes the launch record after it started the process' {
    $text = $script:Text
    $text.IndexOf('Process]::Start(') | Should -BeLessThan $text.IndexOf('Write-LaunchRecord')
  }
  It 'does not fall back to the alias alone' {
    $script:Text | Should -Not -Match 'ExpectedAlias'
  }
}

Describe 'start script refusals' {
  BeforeAll {
    $script:Install = Join-Path ([IO.Path]::GetTempPath()) "install-$([guid]::NewGuid())"
    New-Item -ItemType Directory -Path "$script:Install\bin", "$script:Install\models", "$script:Install\profiles" | Out-Null
    foreach ($file in 'start-llama-server.ps1', 'llama-server-lib.ps1', 'gemma4-plain.jinja') {
      Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) $script:Install
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'profiles\gemma4-e4b.json') "$script:Install\profiles"
    Set-Content -LiteralPath "$script:Install\bin\llama-server.exe" -Value 'not a program'
    Set-Content -LiteralPath "$script:Install\llama-api-key" -Value 'test-key'
    Set-Content -LiteralPath "$script:Install\models\gemma4-e4b.gguf" -Value 'not the model'
    $script:Run = {
      param([string[]]$Arguments = @())
      $pwsh = (Get-Process -Id $PID).Path
      & $pwsh -NoProfile -File "$script:Install\start-llama-server.ps1" @Arguments | Out-Null
      $exit = $LASTEXITCODE
      $log = Get-ChildItem "$script:Install\logs" -Filter 'start-*.log' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      [pscustomobject]@{ Exit = $exit; Log = Get-Content -LiteralPath $log.FullName -Raw }
    }
  }
  AfterAll { Remove-Item -LiteralPath $script:Install -Recurse -Force }
  It 'refuses a template whose hash differs from the profile' {
    Add-Content -LiteralPath "$script:Install\gemma4-plain.jinja" -Value 'changed'
    $result = & $script:Run
    $result.Exit | Should -Be 1
    $result.Log | Should -Match 'REFUSED: template SHA-256 mismatch'
  }
  It 'refuses a GGUF whose hash differs from the profile' {
    Copy-Item -LiteralPath $script:TemplateFile "$script:Install\gemma4-plain.jinja" -Force
    $result = & $script:Run
    $result.Exit | Should -Be 1
    $result.Log | Should -Match 'REFUSED: GGUF SHA-256 mismatch'
  }
  It 'refuses an unknown profile' {
    $result = & $script:Run @('-Profile', 'nope')
    $result.Exit | Should -Be 1
    $result.Log | Should -Match 'REFUSED: profile file not found'
  }
  It 'refuses a profile name that is not a plain name' {
    $result = & $script:Run @('-Profile', '..\gemma4-e4b')
    $result.Exit | Should -Be 1
    $result.Log | Should -Match 'REFUSED: invalid profile name'
  }
}

Describe 'gemma4-plain.jinja' {
  BeforeAll { $script:Template = Get-Content -LiteralPath $script:TemplateFile -Raw }
  It 'ends the generation prompt at the model turn, with no thought channel' {
    $script:Template | Should -Match ([regex]::Escape("'<|turn>model\n'"))
    $script:Template | Should -Not -Match 'channel'
    $script:Template | Should -Not -Match 'thought'
    $script:Template | Should -Not -Match 'enable_thinking'
  }
  It 'renders every message as a turn and maps assistant to model' {
    $script:Template | Should -Match ([regex]::Escape("'<|turn>' ~ ('model' if message.role == 'assistant' else message.role)"))
    $script:Template | Should -Match ([regex]::Escape("'<turn|>\n'"))
  }
  It 'starts with the BOS token' {
    $script:Template | Should -Match '^\{\{-\s*bos_token\s*-\}\}'
  }
}
