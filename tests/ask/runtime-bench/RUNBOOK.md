# Ask runtime benchmark: dev PC runbook

Compares Ollama and llama-server, each with qwen3:1.7b and Qwen3-4B-Instruct-2507 Q4_K_M, on the real gateway selector requests. Run on the dev PC (Ryzen 9 5950X). Nothing here is downloaded or installed on the server.

## 1. Files (official sources only)

Size and SHA-256 were **not verifiable when this was written** (no network access to them from the build box). Fill the expected values from the official page before the first run, then verify every file; a mismatch means do not use the file.

| File                                                                                                    | Source                                                                                                       | Expected size                | Expected SHA-256                                                     |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------- | -------------------------------------------------------------------- |
| llama.cpp Windows CPU build, `llama-<tag>-bin-win-cpu-x64.zip` (CUDA/Vulkan build only for the GPU run) | https://github.com/ggml-org/llama.cpp/releases (latest release, Assets)                                      | _fill from the release page_ | _the release page shows `sha256:` beside each asset_                 |
| `Qwen3-4B-Instruct-2507-Q4_K_M.gguf`                                                                    | https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507-GGUF (Files, then the file's "Copy SHA256" / LFS details) | _fill from the file page_    | _fill from the file page_                                            |
| qwen3:1.7b GGUF                                                                                         | already in Ollama: `ollama pull qwen3:1.7b` (no separate download)                                           | n/a                          | its blob filename is `sha256-<hash>`; the hash is the file's SHA-256 |

Verify (PowerShell):

```powershell
Get-FileHash -Algorithm SHA256 .\llama-bin-win-cpu-x64.zip
```

```powershell
Get-FileHash -Algorithm SHA256 .\Qwen3-4B-Instruct-2507-Q4_K_M.gguf
```

Unzip llama.cpp into an empty folder, e.g. `C:\bench\llama.cpp`. `llama-server.exe` must be in it.

## 2. One-time setup

1. Ollama with a single resident model:

```powershell
setx OLLAMA_MAX_LOADED_MODELS 1
```

Restart Ollama afterwards.

2. Find the qwen3:1.7b GGUF that both runtimes will load:

```powershell
ollama pull qwen3:1.7b
```

```powershell
ollama show qwen3:1.7b --modelfile
```

The `FROM` line is the blob path (`...\blobs\sha256-<hash>`). Use that path as `--gguf-1.7b`.

3. Import the 4B GGUF into Ollama from the same file llama-server will load:

```powershell
Set-Content Modelfile "FROM C:\bench\Qwen3-4B-Instruct-2507-Q4_K_M.gguf"
```

```powershell
ollama create qwen3-4b-2507-bench -f Modelfile
```

4. Read the 4B model's digest as Ollama reports it (the gateway needs this pin, `ASK_OLLAMA_MODEL_DIGEST`, 64 lowercase hex digits, for any model other than its default qwen3:1.7b):

```powershell
(Invoke-RestMethod http://127.0.0.1:11434/api/tags).models | Where-Object name -like 'qwen3-4b-2507-bench*' | Select-Object name, digest
```

The benchmark itself always presents the reviewed default model to the gateway, so it needs no pin; it records each Ollama digest and each GGUF's SHA-256 in the report (`models`). Keep the 4B digest for the follow-up gateway change.

The harness unloads models itself, so nothing else needs to be loaded. Close other heavy programs while it runs.

## 3. Run

From the repo root (Node 24+, `pnpm install` done):

```powershell
node tests/ask/runtime-bench/cli.ts `
  --llama-server-bin C:\bench\llama.cpp\llama-server.exe `
  --gguf-1.7b "<blob path from step 2>" `
  --gguf-4b C:\bench\Qwen3-4B-Instruct-2507-Q4_K_M.gguf `
  --threads 16
```

- `--threads` is the CPU thread budget for both runtimes and is recorded in the report (default 16, the 5950X's physical cores; try 32 as a second run if wanted).
- `--passes 3` repeats the warm cases for steadier p95.
- `--gpu` adds a separate GPU-offload run (`-ngl 99`, Ollama default GPU use) only if `nvidia-smi -L` lists a GPU; the CPU run always happens, so the two never mix. For the GPU run use a CUDA or Vulkan llama.cpp build.
- Output: `.local-ask/runtime-bench/report-cpu.{json,md}` (and `report-gpu.*`). That folder is gitignored.
- `--dry-run` exercises everything against fake servers without any runtime or file.

Order: Ollama 1.7B, Ollama 4B, llama-server 1.7B, llama-server 4B, one model loaded at a time. The first lines show each combination's warm p95 as it finishes. The run takes a few minutes per combination on CPU.

## 4. Reading the result

- Every combination gets byte-identical gateway requests (prompt, few-shot prefix, schema); the report says `Identical requests: yes`. If it says NO, stop: the comparison is invalid.
- Context 2048, output cap 96 tokens, thinking off, same thread budget.
- Warm: median and p95 of validated answers over all cases; timeouts counted at the 6 s selector deadline. Cold: model unloaded (Ollama: unload; llama-server: process restarted, its load time included), then the first request.
- Correct and Unsupported use the gateway's own validation and the expected ids from the question sets. Unsupported = a selected fact that is not acceptable, or an answer where unknown was expected.
- Verdict rules (named constants in `config.ts`): prefer 4B only if accuracy rises by at least 5 points, unsupported answers do not increase, and warm p95 stays under 2 s; keep Ollama unless llama-server cuts warm p95 by at least 25% with no loss of correct answers.

## 5. Caveats

- "Cold" means the model is unloaded from the runtime, not evicted from the OS page cache, so the file read is usually fast on the second and later models. A truly cold disk read needs a reboot; note it if you do one.
- Do not run it while the Ask stack or another model server competes for the CPU.
- The Ollama import of the 4B GGUF uses Ollama's default chat template. llama-server uses the GGUF's own template (`--jinja`). Small wording differences between runtimes come from that and are part of what is measured.
