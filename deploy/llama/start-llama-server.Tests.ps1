# Pester 5 tests for the production configuration in start-llama-server.ps1 and
# the shipped chat template. Run: Invoke-Pester deploy/llama
BeforeAll {
  . (Join-Path $PSScriptRoot 'llama-server-lib.ps1')
  $script:StartScript = Join-Path $PSScriptRoot 'start-llama-server.ps1'
  $script:TemplateFile = Join-Path $PSScriptRoot 'gemma4-plain.jinja'
  $script:ExpectedHash = '370c2879f17648d337b0ab4e208fdce348e24d1060064e93d7645daafd56d39c'
  $script:ExpectedAlias = "gemma4-e4b@sha256-$script:ExpectedHash"
  $script:ExpectedContextTokens = 4096
  $script:ExpectedTemplateSha256 = $null # filled below once the template exists
  $script:ConfigNames = 'ExpectedGgufSha256', 'ModelAlias', 'ContextTokens', 'ParallelSlots', 'GpuLayersAll', 'ServerPriority'

  $script:Ast = [Management.Automation.Language.Parser]::ParseFile($script:StartScript, [ref]$null, [ref]$null)
  # Evaluates the top-level `$Name = <literal>` lines of the start script, in order.
  $assignments = $script:Ast.FindAll({
      param($node)
      $node -is [Management.Automation.Language.AssignmentStatementAst] -and
      $node.Left -is [Management.Automation.Language.VariableExpressionAst] -and
      $script:ConfigNames -contains $node.Left.VariablePath.UserPath
    }, $false)
  $block = [scriptblock]::Create(
    (($assignments | ForEach-Object { $_.Extent.Text }) -join "`n") + "`n" +
    '[pscustomobject]@{ ' + (($script:ConfigNames | ForEach-Object { "$_ = `$$_" }) -join '; ') + ' }')
  $script:Config = & $block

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

Describe 'production model configuration' {
  It 'pins the Gemma 4 E4B GGUF hash' {
    $script:Config.ExpectedGgufSha256 | Should -Be $script:ExpectedHash
  }
  It 'names the model by the hash of the verified GGUF' {
    $script:Config.ModelAlias | Should -Be $script:ExpectedAlias
  }
  It 'serves a 4096 token context, one slot, all layers on the GPU, at High priority' {
    $script:Config.ContextTokens | Should -Be $script:ExpectedContextTokens
    $script:Config.ParallelSlots | Should -Be 1
    $script:Config.GpuLayersAll | Should -Be 99
    $script:Config.ServerPriority | Should -Be 'High'
  }
  It 'loads the Gemma GGUF and the plain template next to the script' {
    $text = Get-Content -LiteralPath $script:StartScript -Raw
    $text | Should -Match "models\\gemma4-e4b\.gguf"
    $text | Should -Match "'gemma4-plain\.jinja'"
    $text | Should -Not -Match 'qwen3-1\.7b\.gguf'
  }
  It 'passes exactly the flags of the measured run' {
    $arguments = Get-LlamaServerArguments -Gguf 'G' -Alias $script:Config.ModelAlias -Template 'T' `
      -KeyFile 'K' -Port 8091 -ListenHost '0.0.0.0' -ContextTokens $script:Config.ContextTokens `
      -ParallelSlots $script:Config.ParallelSlots -GpuLayers $script:Config.GpuLayersAll
    $arguments | Should -Be @(
      '--model', 'G', '--alias', $script:ExpectedAlias, '--jinja', '--chat-template-file', 'T',
      '-ngl', '99', '-c', '4096', '-np', '1', '--no-webui',
      '--host', '0.0.0.0', '--port', '8091', '--api-key-file', 'K')
  }
}

Describe 'start order' {
  It 'raises its own priority before it hashes the GGUF' {
    $raise = & $script:CallPosition 'Set-ProcessPriority'
    $hash = & $script:CallPosition 'Get-Sha256Check'
    $raise | Should -Not -BeNullOrEmpty
    $hash | Should -Not -BeNullOrEmpty
    $raise | Should -BeLessThan $hash
  }
  It 'raises the priority of the current process' {
    $text = Get-Content -LiteralPath $script:StartScript -Raw
    $text | Should -Match 'Set-ProcessPriority\s+-Process\s+\(?\[Diagnostics\.Process\]::GetCurrentProcess\(\)'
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
