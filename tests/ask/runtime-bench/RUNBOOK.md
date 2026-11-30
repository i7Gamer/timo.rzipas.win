# Ask runtime benchmark: dev PC runbook

Compares Ollama and llama-server, each with qwen3:1.7b and Qwen3-4B-Instruct-2507 Q4_K_M, on the real gateway selector requests. Run on the dev PC (Ryzen 9 5950X). Nothing here is downloaded or installed on the server.

## 1. Files (official sources only)

Verify every file before use; a mismatch means do not use the file. The Qwen organisation publishes no GGUF of Qwen3-4B-Instruct-2507 (the repository `Qwen/Qwen3-4B-Instruct-2507-GGUF` does not exist), so the 4B model comes from the Ollama library tag `qwen3:4b-instruct-2507-q4_K_M` instead, the same registry as the pinned 1.7B. llama-server loads that tag's blob directly.

| File                                                                                       | Source                                                                                                                                                      | Expected size                         | Expected SHA-256                                                                                                                                  |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `llama-<tag>-bin-win-cpu-x64.zip` (Vulkan build `...-vulkan-x64.zip` only for the GPU run) | https://github.com/ggml-org/llama.cpp/releases (Assets; the tag used in the report is b12867, a pre-release: the release marked "latest" holds no binaries) | cpu 25,420,652 B; vulkan 39,438,523 B | cpu `50d77f0d1e0f0da66d9e33b932eb9302683ccd96a55140ed9721e8061d1d1324`; vulkan `509ce0b050be2ff70b8b119596609f2a537a3e3a0c60b5a2a34929443c55c37f` |
| Qwen3 4B Instruct 2507 Q4_K_M GGUF                                                         | `ollama pull qwen3:4b-instruct-2507-q4_K_M` (blob in `~\.ollama\models\blobs`)                                                                              | 2,497,280,480 B                       | `85e4a5b7b8ef0e48af0e8658f5aaab9c2324c76c1641493f4d1e25fce54b18b9` (the blob filename is `sha256-<hash>`)                                         |
| qwen3:1.7b GGUF                                                                            | `ollama pull qwen3:1.7b` (no separate download)                                                                                                             | 1,359,279,776 B                       | `3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6`                                                                                |
| Node 24 (portable zip, only if the dev PC has no Node 24+)                                 | https://nodejs.org/dist/latest-v24.x (`SHASUMS256.txt`)                                                                                                     | v24.22.3: 37,762,649 B                | `e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f`                                                                                |

Verify (PowerShell; `certutil -hashfile <file> SHA256` also works):

```powershell
Get-FileHash -Algorithm SHA256 .\llama-bin-win-cpu-x64.zip
```

```powershell
Get-FileHash -Algorithm SHA256 "$env:USERPROFILE\.ollama\models\blobs\sha256-85e4a5b7b8ef0e48af0e8658f5aaab9c2324c76c1641493f4d1e25fce54b18b9"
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

3. Pull the 4B model (no import step; the Ollama tag is the model, and its blob is the file for `--gguf-4b`):

```powershell
ollama pull qwen3:4b-instruct-2507-q4_K_M
```

```powershell
ollama show qwen3:4b-instruct-2507-q4_K_M --modelfile
```

The `FROM` line is the blob path; use it as `--gguf-4b`.

4. Read the 4B model's digest as Ollama reports it (the gateway needs this pin, `ASK_OLLAMA_MODEL_DIGEST`, 64 lowercase hex digits, for any model other than its default qwen3:1.7b):

```powershell
(Invoke-RestMethod http://127.0.0.1:11434/api/tags).models | Where-Object name -like 'qwen3:4b-instruct-2507*' | Select-Object name, digest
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
- Output: one new folder per run, `.local-ask/runtime-bench/<kind>-<timestamp>-<cpu|gpu>/report.{json,md}`; nothing is overwritten. That folder is gitignored.
- Run kind (in the folder name, the report and the log): `synthetic` (`--dry-run`, fake servers), `partial` (`--max-cases`, or a model without a recorded Ollama digest or GGUF SHA-256), `full-local` (everything measured and verified). Only `full-local` prints a recommendation; the others say "No recommendation".
- `--dry-run` exercises everything against fake servers without any runtime or file.
- Do not export `ASK_MODEL_RUNTIME` (the run aborts); `ASK_OLLAMA_URL` is honoured, so the gateway's requests still go through the benchmark adapter.

Order: Ollama 1.7B, Ollama 4B, llama-server 1.7B, llama-server 4B, one model loaded at a time. The first lines show each combination's warm p95 as it finishes. The run takes a few minutes per combination on CPU.

## 4. Reading the result

- Every combination gets byte-identical gateway requests (prompt, few-shot prefix, schema); the run aborts if any combination lacks a recorded request for any case, or its requests differ from the first combination's (the selector bypassed the adapter). A finished report therefore always says `Identical, matched requests for every combination: yes`.
- Context 2048, output cap 96 tokens, thinking off, same thread budget.
- Warm: median and p95 of validated answers over all cases; timeouts counted at the 6 s selector deadline. Cold: model unloaded (Ollama: unload; llama-server: process restarted, its load time included), then the first request.
- Correct and Unsupported use the gateway's own validation and the expected ids from the question sets. Unsupported = a selected fact that is not acceptable, or an answer where unknown was expected.
- Verdict rules (named constants in `config.ts`): prefer 4B only if accuracy rises by at least 5 points, unsupported answers do not increase, completion rate does not drop, and the all-attempt warm p95 stays under 2 s; keep Ollama unless llama-server cuts the all-attempt warm p95 by at least 25% with no loss of correct answers or completion rate. All-attempt p95 charges every failed attempt at least the selector deadline; the success-only p95 is shown for diagnosis only.

## 5. Caveats

- "Cold" means the model is unloaded from the runtime, not evicted from the OS page cache, so the file read is usually fast on the second and later models. A truly cold disk read needs a reboot; note it if you do one.
- Do not run it while the Ask stack or another model server competes for the CPU.
- Prompt parity. Ollama 0.40.19 renders the 4B tag with the GGUF's own chat template (it logs `selected=gguf_chat_template`), so llama-server `--jinja` renders the identical prompt (checked: 843 tokens in both for a real gateway request). For qwen3:1.7b Ollama uses its own Go template, which differs from the GGUF's (a blank line after `system`, ` /no_think` on the last user turn, the empty think block); the harness therefore starts llama-server with `--chat-template-file deploy/llama/qwen3-1.7b-ollama.jinja` for that model (checked: 3,834 bytes and 851 tokens in both).
