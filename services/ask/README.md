# Ask about Timo

This prototype uses the public fact catalogue in `src/data/ask/facts.json`. The
model selects numbered evidence. The gateway renders the reviewed wording and
links from the catalogue, and the browser checks them against its own copy.
The panel includes three static answers in each language.
Ask-enabled builds also extract the main text of every rendered public page into
a matching per-language `/ask-content.json`. The index is generated and served
with the pages, and the browser revalidates it on each question. Named page
overviews can cite the page directly. Compound questions can surface up to
three distinct excerpts across sources. The answer shows the supported parts
first, with each source linked, and identifies any part the excerpts leave open.
When the selector cannot answer, the panel can show related text or link to the
matching page. Page excerpts work with inference offline.

The chat shows the current conversation and uses cited projects or sections to
resolve follow-up questions. **New chat** clears the thread and its context.
Greetings, letter counts, and unambiguous spelling corrections for known
project names are handled in the browser.

The page index includes content in expandable sections. It excludes navigation,
the Ask panel and live service-status labels. For current service uptime, use the
status displayed on the Homelab page.

## Run on this workstation

Use Node 24 and the repository's pinned pnpm. Build both static pages once.

```powershell
pnpm install --frozen-lockfile
$env:ASK_WORK = 'local'
pnpm build
```

Start a dedicated, cloud-disabled Ollama instance in a PowerShell window. It
uses a separate loopback port. Set Ollama's model directory before starting it
if you want a separate model store.

```powershell
$env:OLLAMA_HOST = '127.0.0.1:11435'
$env:OLLAMA_NO_CLOUD = '1'
$env:OLLAMA_MAX_LOADED_MODELS = '1'
$env:OLLAMA_NUM_PARALLEL = '1'
$env:OLLAMA_MAX_QUEUE = '1'
$env:OLLAMA_NOPRUNE = '1'
$env:OLLAMA_DEBUG_LOG_REQUESTS = 'false'
ollama serve
```

In another window, pull the pinned model once and start the gateway.

```powershell
$env:OLLAMA_HOST = '127.0.0.1:11435'
ollama pull qwen3:1.7b
node services/ask/server.ts
```

Start the two previews in separate windows.

```powershell
$env:ASK_WORK = 'local'
$env:LOCALE = 'en' # Use 'de' in the second window.
pnpm preview --ignore-lock
```

Open [English](http://127.0.0.1:4511/) or [German](http://127.0.0.1:4512/).
These local preview ports select the two static outputs. The production site
continues to use same-URL language negotiation. The preview proxy handles only
`POST /api/ask` at the gateway, whose listener is on `127.0.0.1:4513`.

Qwen3 1.7B Q4_K_M is a 1.4 GB text model with a pinned manifest digest, run
without thinking. It uses 2,048 context tokens and a 96-token completion
budget. The model receives up to six numbered public records and the question,
which comes last. It picks slot numbers (one slot per part of a multi-part
question) and sets `incomplete` when the evidence cannot settle a requested
detail; no slot means abstaining. More than three slots fail verification and
fall back to the page excerpt. A repeated slot counts once. Worked selections
about an invented person precede the question and form a fixed prompt prefix
that Ollama keeps cached between requests. The project-scope clarification
also picks slot numbers. The browser keeps the
thread in tab memory until reload or reset. When it makes a gateway request,
it can include selected earlier questions and replies, up to 2,000 bytes of
history. Longer turns can be excerpted to fit. Local-only turns stay in the tab.
All callers share a six-per-minute request quota, a separate 60-per-hour
inference quota and one in-flight inference. The inference quota is charged
only when a request actually calls a model, so reviewed answers and
no-evidence abstentions never use it. Every `/api/ask` response carries
`X-Ask-Model-Calls`, the number of model calls that request made. Reviewed
answers can still be served when inference is limited or unavailable.

Recognized summary requests return reviewed facts by default. Set
`ASK_SUMMARIES=on` in a native gateway or preview environment to let the pinned
local `LiquidAI/lfm2.5-1.2b-instruct:q4_k_m` select and order approved fact IDs.
The gateway renders the corresponding reviewed text and citations. This route
has its own inference budget. It returns the reviewed fallback if the model is
unavailable or returns an invalid selection. The packaged Qwen profile sets
`ASK_SUMMARIES=off`.

The gateway gives evidence selection six seconds and summary generation eight
seconds. The browser and nginx allow ten seconds for the gateway response.
After a selector deadline, one request can reserve the inference slot and let
Ollama settle for up to 350 ms inside that request's deadline. The existing
cooldown still applies after repeated upstream failures.

Use a validated chat probe to warm the pinned selector. Set `ASK_WARMUP=on`
to run it at gateway startup. Reviewed answers remain available during the
probe, and the gateway logs `Ask chat ready` after a verified response.

```sh
node services/ask/ollama.ts
```

For the static preview with examples and page excerpts, set `ASK_WORK=index`,
rebuild, and start the previews with that setting. Use `ASK_WORK=off` or unset
the variable for the ordinary site build. Opt-in output goes into `dist/ask-local` or
`dist/ask-index`. Stop the local processes with Ctrl+C in their windows.

## Try the optional Granite ranker locally

Use the same build and preview commands with `ASK_WORK=local` and
`ASK_GRANITE=local`. Set `ASK_GRANITE=local` in the gateway and prewarm
windows as well. Start the dedicated Ollama on `127.0.0.1:11436` using a
separate model store. Open the [English preview](http://127.0.0.1:4521/) or
[German preview](http://127.0.0.1:4522/). The gateway listens on port 4523.

Use Python 3 with an isolated environment. Put `onnx/model_quint8_avx2.onnx`,
`tokenizer.json` and `tokenizer_config.json` from the
[pinned Granite 97M release](https://huggingface.co/ibm-granite/granite-embedding-97m-multilingual-r2/tree/835ad14087e140460703cf0fae09f97d469d65c2)
in the same model directory. The worker verifies the three file hashes on startup.

```powershell
python -m pip install onnxruntime==1.32.0 tokenizers==0.23.3 numpy==2.5.5
python -B services/ask/granite.py C:/path/to/granite
```

Wait until the worker prints its listening line, then send a rank request.
Expect a `corpusVersion` and a ranked list drawn from the requested IDs.
The ranker benchmark below exercises the same worker through the gateway.

```powershell
$rankRequest = '{"question":"How did SpotifyTracker recover missed plays?","locale":"en","ids":["spotify-recovery","spotify-python"]}'
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4515/rank -ContentType application/json -Body $rankRequest
```

The worker binds to `127.0.0.1:4515` by default. It ranks facts only when a question mentions
a catalogue topic and keyword matching comes up empty. A follow-up that names
no topic is ranked within the topics of the previous turn. Qwen sees at most
four ranked facts on this path (two beside the broad topic overviews), under
the same six-second gateway deadline. When keyword matching finds only weak
hits (aliases that are just subject names, such as "HTL" or "supervisor"),
a rescue pass ranks the named topics' facts within the ranker's 300 ms budget
and adds at most two of them beside the hits. A compound question is checked
per clause: each clause no hit covers is ranked on its own text in parallel
(one fact per clause), so a strong hit for one clause cannot hide the other.
Questions naming no topic are never widened, and a slow ranker leaves the hits
alone. When the ranker is unavailable or its
catalogue version differs, the gateway returns the index response for those
questions. Restart the worker after any change to `facts.json`; the evaluator
refuses to run against a worker that serves an older catalogue version.

An optional private [Open WebUI model preset](https://docs.openwebui.com/features/workspace/models/)
can test a system prompt and a knowledge base made from the approved public facts.
To test the website's exact answers and citations from Open WebUI, a
[Pipe](https://docs.openwebui.com/features/extensibility/plugin/functions/pipe/)
can use the Ask gateway as the answer source.

## Packaged Qwen Docker verification

Run from the repository root with Docker Compose available. Use a fresh project
name for each run so the model volume and containers are isolated. The checked
port, `18093`, must be free. The setup step downloads only the pinned Qwen model
into that project's volume; it does not start the website or gateway.
The packaged profile warms the chat path at startup and keeps Qwen resident
for ten minutes after use. For a true cold benchmark and repeated gateway
restarts between batches, set `ASK_WARMUP=off` in the isolated test stack
and run the chat probe manually before warm measurements.

```sh
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml config --quiet
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml --profile setup run --rm model-setup
ASK_WARMUP=off ASK_TIMINGS=on docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml up --build -d
mkdir -p .local-ask
node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --cold-only --reset-compose-project ask-qwen-check-20261124 --report .local-ask/qwen-docker-cold.json
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml restart ask
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml exec -T ask node services/ask/ollama.ts
node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --warm-only --report .local-ask/qwen-docker-warm.json
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml restart ask
node services/ask/smoke.ts http://127.0.0.1:18093
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml restart ask
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml pause ollama
node services/ask/smoke.ts http://127.0.0.1:18093 --offline
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml unpause ollama
# Wait for the Ollama container to report healthy before continuing.
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml ps ollama
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml restart ask
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml stop ask
node services/ask/smoke.ts http://127.0.0.1:18093 --gateway-offline
ASK_SMOKE_URL=http://127.0.0.1:18093 pnpm vitest run src/lib/ask/packaged-outage.test.ts
ASK_SMOKE_URL=http://127.0.0.1:18093 pnpm vitest run src/lib/ask/packaged-chromium.test.ts
docker compose -p ask-qwen-check-20261124 -f deploy/docker-compose.ask.yml down
```

The HTTP evaluator runs the full fixture suite selected by its flags:
`--routing` runs the routing gate, `--answers` runs approved-answer fixtures,
and no suite flag runs the full baseline, paraphrase and held-out set. These
HTTP suites use the same expectations as the in-process evaluator. Reports label
the approved expectations `approved-v2` and the raw `--baseline` fixtures
`baseline-v2`. `baseline-v1` is the content before commit `dc5e90d` changed six
expectations; both versions are pinned by content hash in `tests/ask/identity.ts`
and a test fails when a fixture file changes without a new version. Every
report records `benchmarkIdentity`: the version, the hash of each fixture file,
the hash of the rows actually evaluated (question, expectation, `requiresModelCall`
and the conversation history as sent to Ask), and whether the run matches the
pin. `matchesPin` is true only when the files match the pin and the evaluated
rows are the full built-in set; a subset reports false,
and a version without a pin, such as the approved overlay, reports `null`. Run `--suite-only` after preloading to measure the
selected suite separately from a cold probe. The evaluator also has
`--cold-only` and `--warm-only` smoke paths. `--cold-only` needs
`--reset-compose-project`: it restarts `ask`, then unloads the model
(`keep_alive: 0`) and waits until Ollama's `/api/ps` no longer lists it. The
evaluator reads the same `ASK_OLLAMA_URL` (default `http://127.0.0.1:11435`)
`ASK_OLLAMA_MODEL` (default `qwen3:1.7b`) and `ASK_OLLAMA_MODEL_DIGEST` as the
gateway for the unload,
`/api/ps` and the model identity; see "Remote Ollama" below. If that
cannot be proven the run fails; a cold number is never taken from a model that
may be resident. It reports three separate numbers: gateway startup-to-ready,
the first visitor request after ready (not cold), and the cold request after
the proven unload. The cold request must be HTTP 200 `answer`, `mode: local`,
the exact `spotify-python` claim and its canonical citation, with at least one
model call, within 6 s. `--cold-only` exits non-zero when any of this fails or
the budget is exceeded, and the report keeps the diagnostics. Restart only
`ask` afterward to clear gateway quotas; this
leaves Ollama running and its loaded model intact. `node services/ask/ollama.ts`
runs a real selection with the pinned model and validates the result without
consuming gateway quota. The warm
path then requires an English and a German Flask answer with `mode: local` and
the exact reviewed claim and citation in each locale, plus a reviewed Canadian
capital abstention with no claims or citations and `mode: local`. A warm failure
does not hide the cold report, and a cold failure does not prevent a separate
warm run. Each report records HTTP/result status, mode, claim IDs, citation
links, latency and the model-call count; warm p95 includes only local results
that made a model call, so a cheap abstention cannot improve it. The fixed warm set is
three gateway requests, within the retrieval budget.

The default evidence deadline remains six seconds. To compare eight seconds,
set `ASK_SELECTOR_TIMEOUT_MS=8000` with the same warm-up and timing settings,
then run `docker compose up -d --no-deps ask` on the isolated test project and
repeat the warm suite. `ASK_TIMINGS=on` logs model load, prompt processing and
generation timings plus gateway failures without question or answer text.
`ASK_OLLAMA_THREADS` (default 4) sets the CPU threads per model request. On a
busy shared host, more threads made requests slower. On a 20-thread
i5-13500 host at 54–89 % load from other work, a warm selector request in the
8-CPU Docker VM took 3.6–3.7 s with 4 threads and 6.2–6.3 s with Ollama's
default thread count. In a 16-CPU VM, generation ran at about 4 tokens/s with 4
threads and below 1.5 tokens/s with 6 or more.

Full HTTP evaluation exceeds the per-process gateway quota. Add
`--reset-compose-project <project-name>` to an HTTP suite command to restart
only that Compose project's `ask` service after each four fixture requests.
The flag is restricted to loopback URLs and a validated project name; it keeps
Ollama and its loaded model running. Before the first restart it checks that
`docker compose port website 80` for that project publishes the tested URL
and that the project has the `website`, `ask` and `ollama` services (a remote
Ollama needs only `website` and `ask`), and that the `ask` container's
`ASK_OLLAMA_URL`, `ASK_OLLAMA_MODEL` and pinned digest equal the evaluator's;
otherwise it
refuses. Do not use it for a service outside the dedicated evaluation Compose
project.

### Model gate

Three time limits apply, each measured differently:

- **Selector deadline** (`ASK_SELECTOR_TIMEOUT_MS`, 6 s): the gateway's own
  limit for one model selection. Past it the gateway answers 503.
- **Warm p95** (4 s): p95 of local answers that made a model call, end to end
  over HTTP, once the model is loaded.
- **Cold end to end** (6 s): the first request after the model was unloaded
  and shown absent from `/api/ps`. With llama-server, which never unloads its
  model, the first request after a restart of the llama-server process.

`--gate` runs the packaged warm cases plus English and German SpotifyTracker
recovery sentinels that only the local model answers, then the cold
measurement. It fails when a sentinel misses its reviewed answer, when an
EN/DE model case reports no model call, when answers fall back to the index,
when any request times out or fails, or when a time limit is exceeded. It
prints answered/total per route. Only a run with a passing cold measurement
prints `model gate passed`. `--gate --warm-only` takes no cold measurement:
it prints `model gate PARTIAL: no cold measurement, not a pass` (or `FAILED
(partial run ...)`) and exits non-zero. After each `ask` restart the evaluator
waits for the gateway's warm-up log line, because HTTP readiness comes first
and the gateway answers 503 while it warms up. `--recovery` runs on its own: it
waits for warm-up, asks the Flask question once and requires the canonical
`spotify-python` claim and `spotify-code` citation, pauses the project's
`ollama` container, requires a 503 or dropped connection during the outage (a
quota 429 or a fallback does not count), resumes it and then asks every 12
seconds (inside the normal quota, without restarting `ask`) until the same
canonical answer returns. Two minutes from the end of restoration is an
absolute deadline: every poll is given the time left, none starts at or after
it and an answer that finishes after it does not count. Configuration is
validated before the proxy is started, and the proxy is closed on success,
refusal, timeout or error. Both sentinels, before the outage and after resume, must have
made a model call. A 200 `local` or `unknown` answer without the claim is not
recovered. All of them exit non-zero on failure and
keep their diagnostics in the report.

Every HTTP report records the git commit and whether the worktree was clean,
the model and its pinned digest (null for a model other than the packaged
one), context size, budgets, how the model was warmed, and with a Compose
project its image IDs, `ASK_*` settings and Docker CPU and memory. `ollama`
holds the URL, host, Ollama version and model digest as that Ollama reports
them.

```sh
node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --gate --reset-compose-project ask-qwen-check-20261124 --report .local-ask/gate.json
node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --recovery --reset-compose-project ask-qwen-check-20261124 --report .local-ask/recovery.json
```

#### Evaluating a remote Ollama

Set the evaluator's `ASK_OLLAMA_URL`, `ASK_OLLAMA_MODEL` and
`ASK_OLLAMA_MODEL_DIGEST` (a base URL without path; blank means the defaults
above) to what the gateway uses. A
non-loopback host makes the evaluator call that Ollama directly for `/api/ps`,
the unload and the identity, instead of going through the `ask` container.
Gateway restarts, warm-up waits and `--reset-compose-project` work as before,
so the stack still runs in Compose, without an `ollama` service. The evaluator
refuses to run when the `ask` container's `ASK_OLLAMA_URL`, `ASK_OLLAMA_MODEL`
or pinned digest differs from its own, because unloading one Ollama while
the gateway uses another proves nothing.

```sh
ASK_OLLAMA_URL=http://192.0.2.50:11434 ASK_OLLAMA_MODEL=qwen3:4b ASK_OLLAMA_MODEL_DIGEST=<64-hex digest> node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --gate --reset-compose-project ask-remote-check --report .local-ask/gate-remote.json
```

There is no container to pause, so `--recovery` needs
`--recovery-proxy <url>`: the URL by which the gateway reaches this machine,
with an explicit port, for example `http://host.docker.internal:11436`. The
evaluator listens on that port (on `127.0.0.1`, or the address in
`--recovery-proxy-bind`) and forwards plain TCP to `ASK_OLLAMA_URL` (http
only). Start the stack with the gateway's `ASK_OLLAMA_URL` set to the proxy
URL; the evaluator's own `ASK_OLLAMA_URL` stays the real Ollama. It starts the
proxy, restarts `ask` once so warm-up goes through it, asks the Flask question,
then cuts the proxy. A cut drops live connections and holds new ones
unanswered, as a paused container would, so the selector deadline turns the
request into a 503. The proxy then forwards again and the recovery polling is
the same as for a local Ollama: the same canonical answer within two minutes,
without restarting `ask`, inside the normal quota. The proxy is closed when
the run ends. The report's `recovery.outage` records which method was used.

```sh
ASK_OLLAMA_URL=http://192.0.2.50:11434 ASK_OLLAMA_MODEL=qwen3:4b ASK_OLLAMA_MODEL_DIGEST=<64-hex digest> node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --recovery --recovery-proxy http://host.docker.internal:11436 --reset-compose-project ask-remote-check --report .local-ask/recovery-remote.json
```

#### Evaluating llama-server

With `ASK_MODEL_RUNTIME=llama-server` the evaluator reads the gateway's
settings: `ASK_LLAMA_URL` (base URL), `ASK_LLAMA_API_KEY_FILE` (a file holding
the bearer key) and `ASK_LLAMA_MODEL_ALIAS` (the id `/v1/models` must list,
e.g. `gemma4-e4b@sha256-<64 hex>`). All three are required. The key is read
from the file once and only sent as `Authorization: Bearer`; it is never
printed, compared or written to a report (`apiKeyFileSet` only says that a
file was given, and key file paths in the recorded `ASK_*` environment are
shown as `<set>`). The evaluator refuses to run when the `ask` container's
`printenv` shows a different runtime, URL or alias, or no key file. Only
`--http` runs support this runtime; there is no Compose service, so the
stack runs without `ollama`.

The report's `identity.llama` holds runtime, host, alias, the digest named by
the alias, whether `/v1/models` lists it and llama-server's build from
`/props`; `identity.modelRuntime`, `model` and `modelDigest` name the alias.

llama-server never unloads, so the cold measurement restarts it. Pass the
restart as an executable plus arguments (run with `execFile`, no shell):

```sh
ASK_MODEL_RUNTIME=llama-server ASK_LLAMA_URL=http://192.0.2.55:8091 ASK_LLAMA_API_KEY_FILE=<key file> ASK_LLAMA_MODEL_ALIAS=<alias> node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --gate --reset-compose-project ask-llama-check --cold-restart-command ssh --cold-restart-arg remote-pc --cold-restart-arg <restart command> --instance-probe-command ssh --instance-probe-arg remote-pc --instance-probe-arg <probe command> --report .local-ask/gate-llama.json
```

**Instance probe.** On the dev PC, `deploy/llama/probe-llama-instance.ps1
[-Profile <name>] [-Port 8091]` is the probe command. It finds the listener on
the port, reads that process's PID and start time, and prints the launch record
that `start-llama-server.ps1` wrote (`launch-record.json`) as one JSON line, but
only when the record's PID and start time are the live process's own:

```json
{
  "pid": 38668,
  "startTime": "2026-12-01T15:20:39.0000000Z",
  "profileName": "gemma4-e4b",
  "profileSha256": "<64 hex>",
  "ggufSha256": "<64 hex>",
  "templateSha256": "<64 hex>"
}
```

`ggufSha256` and `templateSha256` are the digests the start script verified
before it launched. With no listener, no record, a record of another PID or one
with another start time, it prints nothing on stdout, gives the reason on
stderr and exits 1, so the cold gate has no instance evidence rather than wrong
evidence. Use it as
`--instance-probe-command ssh --instance-probe-arg remote-pc --instance-probe-arg "pwsh -NoProfile -File <install dir>\probe-llama-instance.ps1"`
(the install folder holds the script, `llama-server-lib.ps1`, `profiles\` and
`launch-record.json`). A server started by an older launcher has no record with
digests; restart it with the current script once.

The command must return once the old process is gone and the new one has
been started. The probe command prints `{"pid": <n>, "startTime": "<text>"}`
for the process that owns the exact `ASK_LLAMA_URL` listener. The evaluator
probes before the restart, runs it, then polls `/health` until it is ready,
`/v1/models` until it lists the alias, `/props` until it shows the launcher
profile of the profile file in use (`deploy/llama/profiles/<name>.json`:
Gemma 4 E4B context 4096, Qwen 3 1.7B context 2048, one slot each, and the
alias; fields the server does not report are not judged). That context is the
server's, set at launch; the per-request budget (prompt and completion tokens)
is a separate setting and does not change it. It then polls the probe until it
shows a new instance, with a changed pid and a changed start time. Two minutes is one deadline for all of it: every
request and the probe get the time left, nothing starts at or after it and a
result that arrives late is no success. A
restart that leaves the same instance running (a warm server), a probe without
output before or after, a failing command (only its exit code is reported), a
server that is not ready in time, one that no longer lists the alias or one
with a different live profile fails the cold gate (a healthy listener with the
alias, or an exited restart command, is never enough). The report records restart-to-ready, the first visitor request
after that (the only number held to the 6 second limit) and restart-to-usable-
answer separately, plus the instance before and after. Without
`--cold-restart-command` and `--instance-probe-command` the cold gate prints
`cold gate not measured` and the run is never a pass; both are refused for
Ollama, which keeps the unload and `/api/ps` check.

`--recovery` uses the cuttable proxy as for a remote Ollama (a llama-server
always needs it): `--recovery-proxy <url>` is what the gateway's
`ASK_LLAMA_URL` must be for the run, and the evaluator forwards plain TCP to
its own `ASK_LLAMA_URL` (http only). The forwarder does not look at the
bytes, so the bearer header passes through unchanged.

From the repository root, preload the pinned model and run each packaged suite
against the dedicated target host. Replace the project name and URL with the
values for that run.

```sh
node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --suite-only --routing --reset-compose-project ask-qwen-check-20261124 --report .local-ask/routing.json
node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --suite-only --answers --reset-compose-project ask-qwen-check-20261124 --report .local-ask/approved.json
node tests/ask/evaluate.ts --http http://127.0.0.1:18093 --suite-only --reset-compose-project ask-qwen-check-20261124 --report .local-ask/full.json
```

Restart only `ask` again before the ordinary live smoke. It checks exact
bilingual local answers and their citations while the same Ollama model remains
warm. The `--offline` phase pauses Ollama and checks reviewed index answers plus
the no-store 503 response. The `--gateway-offline` phase stops `ask` and checks
nginx's no-store unavailable response; `packaged-outage.test.ts` then runs the
real browser chat against the packaged page and requires a reviewed excerpt
and citation in English and German. `packaged-chromium.test.ts` (the
`playwright-core` dev dependency; `pnpm exec playwright-core install chromium`
once) repeats those turns in real Chromium, and with `ASK_OFF_URL` set it checks
that the normal image has no Ask panel or Ask routes in both languages. Wait for Ollama's health check after
unpausing it before starting a stopped gateway. CI runs both startup and gateway-stopped
smoke without pulling model weights. The optional JSON reports preserve each
phase's results for review.

The website publishes only localhost port 18093 and proxies exactly
`/api/ask`. The gateway shares Ollama's network namespace and reaches the model
through that namespace's loopback. Neither service publishes a host port and
runtime inference uses an internal network. The ordinary Docker build stays on
the static site with the Ask panel off. `down` removes this project's
containers and network but retains its named model volume; remove the volume
only when you intend to delete the downloaded model.

CI runs the smoke script with `--startup` to check the Ask-enabled image,
nginx proxy and bilingual reviewed replies without downloading model weights.

### Release receipt

One command makes a release decision. It runs the evaluator twice, as two
separate quota-isolated phases (the gate, then the recovery), and joins their
evidence into a versioned receipt; nothing else can say "releasable":

```powershell
node tests/ask/release.ts --candidate-sha <full sha> --http http://127.0.0.1:18093 --reset-compose-project <project> --weights-sha256 <gguf sha256> [--backend-claim cpu|gpu] [--questions <file>] --receipt .local-ask/release-receipt.json
```

Every evaluator flag goes to both phases; the command chooses `--gate`,
`--recovery` and the per-phase report paths itself (and refuses them if given).
Each phase report carries `phaseEvidence`. The join accepts the phases only when
they match on candidate SHA, site and gateway image (ID and revision), target
host, runtime, requested and observed profile, weights and fixture manifest. A
missing, failed or mislabelled phase, or a phase from another run, is a blocker.
The exit code is 1 unless the receipt is releasable. Running `evaluate.ts
--gate` or `--recovery` alone still writes `phaseEvidence`, but only
diagnostics.

`releasable` is true only when `blockers` is empty. The receipt holds the
requested candidate SHA, the checkout commit and state (`clean`, `dirty` or
`unknown`), the image ID and revision of the _running_ `website` and `ask`
containers, the target host, runtime and profile, the weights, the observed
backend, the required fixtures with attempted and completed sets, the timings and
the recovery result. Any of these leaves diagnostics only: no candidate SHA, a
checkout that is another commit, dirty or unknown, an unidentified, unlabelled
or stale image, no target host, an unobserved profile field or one that differs
from the request, no launcher evidence, unverified or differing weights, an
unobserved backend, a claimed GPU without observed offloaded layers, a subset
run, no completed fixture, missing timings, failed recovery or a failed gate.

- Images: the revision is baked into each final image as the
  `org.opencontainers.image.revision` label from a build arg (`PUBLIC_BUILD_SHA`
  for the site image, `GIT_REVISION` for the gateway image). The evaluator reads
  the container's image ID, then runs `docker image inspect <id>` and reads that
  image's label, so a stale image under a fresh container label is rejected.
  Image tags are not pinned.
- Profile: the requested profile (alias, context, slots) and the observed one
  (llama-server's `/props`; Ollama's `/api/ps` context) stay separate. A field the
  runtime did not report is a diagnostic, never evidence, and is never filled in
  from the request. A GPU claim needs observed offloaded layers.
- Weights: pass the reviewed GGUF SHA-256 with `--weights-sha256` (llama-server
  falls back to the alias digest). llama-server's observed value is the
  `ggufSha256` the instance probe prints; Ollama's is the blob in the
  `/api/show` modelfile. The Ollama manifest digest is never the weight hash.
- Backend: `--backend-claim cpu|gpu` (default `cpu`). The probe may add
  `backend` (`cpu` or `gpu`) and `gpuLayers` to its JSON next to `pid` and
  `startTime`. Ollama reports CPU or GPU through `size_vram` but not layers, so
  an Ollama GPU claim cannot pass.
- Fixtures: the required manifest is the gate's built-in cases plus the rows of
  `--questions <file>`, chosen once for both phases (`--manifest-only` prints it
  and stops). Extras append and count as required; they never replace the built-in
  cases.
- Browser identity: the transport stays the loopback `--http` URL, but requests
  carry the Host and Origin a browser sends, taken from the candidate's own
  `ASK_ORIGIN` (read from the running `ask` container). The gateway's origin check
  is not loosened. Without `--reset-compose-project` the transport origin is used.
- Suite: the five-case built-in manifest is named the release suite
  (`describeSuite`); the receipt says which suite ran and whether extras were
  added. Every required case must match its expectation. Attempted,
  transport-completed and matched fixtures are counted separately, so a wrong
  HTTP-200 answer is never a pass, and a passing cold or recovery check never
  overrides a failing accuracy check.
- Exit status: a phase that exits nonzero blocks the release even with a
  complete diagnostic report; a missing exit status blocks too.
- Route: for llama-server (always remote) the release owns ONE isolated
  forwarding route. Pass `--recovery-proxy <url> [--recovery-proxy-bind <addr>]`
  to `release.ts` only; it starts the forwarder before the gate, uncut, hands
  both phases the same gateway URL (`--forwarded-model-url`), and the recovery
  asks it over IPC to cut and restore. The cut happens only after a canonical
  baseline answer, and the forwarder is closed on every exit. The gateway's
  `ASK_LLAMA_URL` must already point at the proxy URL in both phases. A local
  Ollama container is paused through Compose instead.
- Quota: the gateway allows four retrievals per minute and the gate may leave
  it full, so the recovery resets the isolated gateway once, right before its
  baseline, and confirms it by a changed container start time. It is never
  restarted between the outage and the restore.
- Backend: an observed backend that differs between phases blocks. When the
  recovery cannot observe the backend, it rechecks the model process
  non-destructively (instance probe). If the same process is still running the
  gate's observation is carried and noted; otherwise the receipt says "not
  independently observed", never inferred from host or alias.
- Fixture identity: each fixture has a stable id plus a normalized fingerprint
  of its input and expectation (history included). Only genuine duplicates are
  rejected.
- Latency: the receipt and the command print warm p95 against the 2 s target
  and the 4 s gate, and the llama cold times both ways (after readiness; restart
  to first answer). The gate thresholds are unchanged.
- Provenance: the local smoke stack builds without a revision. For a releasable
  receipt, layer `deploy/docker-compose.ask.provenance.yml` (it only sets the
  `PUBLIC_BUILD_SHA` and `GIT_REVISION` build args) and build once:
  `GIT_REVISION=<full sha> docker compose -p <project> -f deploy/docker-compose.ask.yml -f deploy/docker-compose.ask.provenance.yml up --build -d`.
  The ordinary deployment stays Ask-off.
- The opt-in public example (placeholder `https://ask.example.org`, model host
  `192.0.2.50`) layers over the loopback smoke profile, which stays unchanged.
  Build it with `GIT_REVISION` set to the candidate SHA.

## Remote model

The gateway can use an Ollama on another LAN machine. Two settings, read once
at startup (an invalid value stops the gateway):

- `ASK_OLLAMA_URL`: base URL, `http` or `https`, no credentials, path or query.
  Default: the local instance (`http://127.0.0.1:11435`, or `:11436` with
  `ASK_GRANITE=local`).
- `ASK_OLLAMA_MODEL`: Ollama model name. Default `qwen3:1.7b`. The model must
  be listed by Ollama under that exact name and be a local (not cloud) model.
  Timings and reports name the configured model.
- `ASK_OLLAMA_MODEL_DIGEST`: the model's digest as `/api/tags` reports it (64
  lowercase hex digits). The default model keeps its reviewed pin, and a
  different value for it is refused. Any other model requires this pin, so a
  swapped or re-pulled model is never used unnoticed. Read it on the remote
  machine with `ollama list` (the ID column shows only a prefix) or from
  `/api/tags`.

Without them nothing changes. The remote machine needs the model pulled and
Ollama listening on the LAN (`OLLAMA_HOST=0.0.0.0:11434`), with its own firewall
allowing only the server. Use an IP address in the URL.

The packaged stack gives `ask` no network route out (`internal: true`). The
remote variant adds an override that skips the local `ollama` container and puts
`ask` on a second, non-internal network. Docker cannot limit that network to
one destination, so first restrict it on the Docker host to the remote Ollama
port. Replace `REMOTE_IP` and the project name:

```sh
SUBNET=$(docker network inspect ask-remote_remote-model -f '{{(index .IPAM.Config 0).Subnet}}')
iptables -I DOCKER-USER -s "$SUBNET" -j DROP
iptables -I DOCKER-USER -s "$SUBNET" -d REMOTE_IP -p tcp --dport 11434 -j ACCEPT
iptables -I DOCKER-USER -d "$SUBNET" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
```

The network exists after `docker compose ... create`; insert the rules before
`up`. Then:

```sh
export ASK_MODEL_RUNTIME=ollama ASK_OLLAMA_URL=http://REMOTE_IP:11434 ASK_OLLAMA_MODEL=qwen3:4b ASK_OLLAMA_MODEL_DIGEST=<64-hex digest>
docker compose -p ask-remote -f deploy/docker-compose.ask.yml -f deploy/docker-compose.ask-remote.yml up --build -d
```

`ASK_OLLAMA_URL` is required in this variant (with the Ollama runtime; Compose passes an unset one as empty, which the gateway rejects at startup). `ASK_OLLAMA_THREADS` is passed to
the remote Ollama, so raise it for a larger CPU. A larger model may need
`ASK_SELECTOR_TIMEOUT_MS=8000`. An unreachable remote behaves like a stopped
local Ollama: the gateway answers 503 and the browser falls back to reviewed
page excerpts.

### llama-server runtime

`llama-server` is the default runtime: the selector is served from a
llama-server (llama.cpp) on another LAN machine. `ASK_MODEL_RUNTIME=ollama`
selects Ollama instead (`deploy/docker-compose.ask.yml` sets it, as its
packaged stack ships its own Ollama); an empty value counts as unset, any other
value stops the gateway at startup. There is no fallback between runtimes:
without `ASK_LLAMA_URL` or `ASK_LLAMA_API_KEY_FILE` the gateway stops at startup
with an error naming the missing variable, it never switches to Ollama (even
when `ASK_OLLAMA_URL` is set), and nginx answers 503 so the browser shows
reviewed page excerpts. Prompt, few-shot prefix, JSON
schema, 2,048-token context, 96-token cap, decision validation, deadline,
quota and fallback are the same: a timeout or HTTP error is a 503 and the
browser falls back to reviewed page excerpts. The `ASK_OLLAMA_*` settings are
ignored, including `ASK_OLLAMA_THREADS`: the start script passes no `--threads`,
so llama-server uses its own default.

Settings, read once at startup:

- `ASK_LLAMA_URL` (required): base URL, validated like `ASK_OLLAMA_URL`.
- `ASK_LLAMA_API_KEY_FILE` (required): path of a file holding the bearer key.
  The gateway reads it once, trims it, and sends it as
  `Authorization: Bearer ...`. A missing or empty file stops the gateway. The
  key is never an environment value, and never appears in logs, errors,
  timings or reports, so `printenv` comparisons cannot leak it.
- `ASK_LLAMA_MODEL_ALIAS`: the model id llama-server must report. Default:
  `gemma4-e4b@sha256-370c2879…d39c`, the alias of the reviewed Gemma 4 E4B
  GGUF (`DEFAULT_LLAMA_MODEL_SHA256` in `llama.ts`). Reports name this alias.
  The former profile was `qwen3-1.7b@sha256-3d0b79…6ab6` with
  `qwen3-1.7b-ollama.jinja` and `-c 2048`.

**Profiles.** One versioned JSON file per runtime in `deploy/llama/profiles/`
(`gemma4-e4b.json`, `qwen3-1.7b.json`) holds every setting of a launch, and the
start script holds none: `schemaVersion` (1), `name`, `backend`
(`llama-server`), `ggufFile`, `ggufSha256`, `alias`, `template`,
`templateSha256`, `contextTokens`, `parallelSlots`, `gpuLayers` and `priority`.
`start-llama-server.ps1 -Profile <name>` (default `gemma4-e4b`) refuses a
missing or unknown field, a wrong type, a file name that leaves the install
folder, and an alias that is not `<name>@sha256-<ggufSha256>`. Gemma runs with
context 4096 and one slot, Qwen with 2048 and one slot, both with `-ngl 99` at
High priority. The profiles are read by the evaluator too, so they are the one
source of these numbers.

**Pin and start-script contract.** llama-server cannot report a file digest, so
the alias is the pin. The start script on the dev PC hashes the GGUF and the
chat template (SHA-256), refuses to start when either differs from the profile,
and only then starts llama-server with `--alias <alias>`, `--api-key-file
<file>`, `--jinja`, `--chat-template-file <template>`, `-c`, `-np` and `-ngl`
from the profile and the fixed port 8091. It raises its own priority to the
profile's before it hashes (Task Scheduler starts it at BelowNormal, where
hashing starved while the CPU was busy). Before every call the gateway requires
`/v1/models` to list exactly that id; a different or missing id is a failure
like an unpinned Ollama model.

**Reuse.** The script leaves a running server alone only when it is the process
it launched itself. At start it writes `launch-record.json` (PID, process start
time, profile name and profile file digest; no secrets). A listener on 8091 is
reused only if its exe and alias match, the record names the same PID and
start time (a reused PID has another start time), the record's profile name and
digest are the current profile's, and the running template, `-c`, `-np`, `-ngl`
and priority equal the profile. Anything else, including a server with the
right alias but no record, is refused with the reason in the start log, never
reused on the alias alone, and the script never picks another port.

**Template.** `deploy/llama/gemma4-plain.jinja` renders Gemma 4 turns
(`<bos><|turn>role\n…<turn|>\n`, assistant is `model`) and ends the prompt at
`<|turn>model\n`, exactly as Ollama's renderer does. It has no empty thought
channel (`<|channel>thought\n<channel|>`): with it E4B selected slots Ollama's
prompt leaves empty and set `incomplete=true`. Without thinking markers
llama-server applies the grammar from the first token. Prompt token counts and
selector decisions match Ollama (10/10 questions, three runs each). The GGUF's
own template lets the model think first, so it is not used. The former
`deploy/llama/qwen3-1.7b-ollama.jinja` (Ollama's qwen3:1.7b prompt) stays for
that profile. Latest dev-PC run (1 Dec 2026, `.local-ask/g3-dev.json` / `g3-old.json`): dev set 93/120 (EN 49, DE 44), old set 88/88. An author-reported native run, not a packaged receipt.

**Differences.** llama-server never unloads the model, so `ASK_KEEP_MODEL_WARM`
does not apply. `ASK_WARMUP` and `ASK_TIMINGS` work for both; timings and
evaluator call records carry `runtime`. llama-server serves one model, so
`ASK_SUMMARIES=on` (a second model) fails every summary call there.

**Compose.** `deploy/docker-compose.ask-remote.yml` passes `ASK_MODEL_RUNTIME` (default
`llama-server`), `ASK_LLAMA_URL` and `ASK_LLAMA_MODEL_ALIAS`, and mounts the host file
`ASK_LLAMA_API_KEY_FILE_HOST` read-only at `/run/secrets/llama-key`, which
becomes `ASK_LLAMA_API_KEY_FILE`. Open the firewall rule above for the
llama-server port 8091 instead of 11434. The start script uses only 8091: it
refuses (log line, exit 1) when another program holds the port, and leaves a
running verified instance (same exe and alias) alone. It never picks another
port.

```sh
export ASK_LLAMA_URL=http://REMOTE_IP:8091 ASK_LLAMA_API_KEY_FILE_HOST=/etc/ask/llama-key
docker compose -p ask-remote -f deploy/docker-compose.ask.yml -f deploy/docker-compose.ask-remote.yml up --build -d
```

## Verify and update

```powershell
pnpm exec vitest run src/lib/ask/ask.test.ts
python -B -m unittest tests.ask.test_granite_worker
node tests/ask/evaluate.ts --index
node tests/ask/evaluate.ts --lexical
$env:ASK_GRANITE = 'local'
node tests/ask/evaluate.ts --rank-port 4515
Remove-Item Env:ASK_GRANITE
```

`--index` needs no inference service. `--lexical` uses the pinned Ollama model
with lexical retrieval. Start Granite with its default port 4515, then run the
final command with `ASK_GRANITE=local`; it checks real fixture requests through
the gateway. The worker loads and embeds the pinned model before binding, so a
successful connection and `/rank` GET response of `405` confirm ranker
readiness. A fallback response by itself does not. Index and lexical modes are
diagnostic local modes and report no HTTP outages because they do not contact
the gateway. The fixtures compare approved evidence IDs and abstention in both
languages.

On 27 November 2026 the Windows workstation compared three CPU models in the
native gateway at 25–85% host load. The full suite has 49 model-routed
questions.

| Model                      | Correct | Median | p95   |
| -------------------------- | ------- | ------ | ----- |
| Qwen3 4B Instruct 2507     | 48/49   | 4.5 s  | 5.5 s |
| LFM2.5 1.2B                | 38/49   | 2.2 s  | 2.8 s |
| Qwen3 1.7B, slot picking   | 43/49   | 1.5 s  | 2.1 s |
| Qwen3 1.7B, per-slot flags | 45/49   | 2.5 s  | 3.5 s |

The two Qwen3 1.7B rows used worked examples. The per-slot run had 56% host load
against 23% for slot picking, so their times are not directly comparable.

The 4B model missed the six-second deadline for most packaged requests whenever
batch jobs loaded the host. Qwen3 1.7B was chosen for its speed. Its remaining
misses:

- It does not select the reviewed denial that other Abacus teams develop the
  document recognition, for four recognition questions that reach the model.
- It adds a related Hearthcoil fact to both Hearthcoil rules-testing
  paraphrases.

After the recognition fact became an explicit denial, the full suite scored
82/88 (38/44 model questions). Five recognition questions now take the
reviewed route.

Prompt variants did worse: rule lists, a three-level score per record, and
extra sentences about same-project facts each scored 42–43/49. A worked example
of a denial scored 37/44. Passing the `partial` flag with a limitation rule and
the question last scored 33/44. Qwen3 1.7B at Q8 scored the same 82/88 with
different misses and was 15–35% slower than Q4 in alternating runs.

The fixed-candidate test (see below) then showed that per-slot flags mark
every same-project fact relevant once a list holds three or six facts. The
selector went back to slot picking, with the question after the evidence and
one slot per part of a multi-part question. Fixed-candidate results, sizes 1,
3 and 6, natural, reversed and one shuffled order:

| Selector                             | Dev set | Built-in suite |
| ------------------------------------ | ------- | -------------- |
| Qwen3 1.7B, per-slot flags           | –       | 50/314         |
| Qwen3 4B, slot picking (1.7B prompt) | –       | 128/314        |
| Qwen3 1.7B, slot picking             | 183/445 | 219/314        |
| … question last                      | 216/445 | 206/314        |
| … question last, one slot per part   | 267/445 | 187/314        |

The last row, now in use, scored 87/88 end to end (43/44 model questions;
median 2.3 s, p95 3.6 s), against 84/88 for plain slot picking. It still
misses "Did Timo build OCR recognition for Abacus?". A yes/no rule helped
alone but lowered the combination.

On the 120-question dev set, end to end:

| Change                                              | Dev set |
| --------------------------------------------------- | ------- |
| Granite worker serving an older catalogue (stale)   | 30/120  |
| Granite restarted on the current catalogue          | 44/120  |
| Four ranked facts instead of two                    | 45/120  |
| Follow-ups ranked within the previous turn's topics | 58/120  |
| Project names as topics of every project source     | 60/120  |

The built-in suite stayed at 87/88 throughout. Ranking the remaining topic
facts beside a lexical shortlist left the dev set at 60/120 and dropped the
built-in suite to 68/88, because the selector then adds same-project facts.

Remaining dev misses: 21 questions reach the selector with the right facts
but get a wrong selection, and keyword matching often finds only one part of a
two-part question.

Measure again under the Docker host's normal load.

Review the source fields and both CVs when a pinned evidence hash changes.
Update the corresponding bilingual claims before approving the new snapshot.
Use the case study, job section, or CV page that supports each claim.

## Question sets and selector-only runs

`--questions` adds a file to the built-in set; it never replaces it. The built-in 88 questions have shaped the prompt and rules, so treat them as
development data. New question sets are JSON arrays with `id`, `family`,
`category`, `locale`, `question`, optional `history` (earlier questions with
the fact ids they were answered with), `status` and `acceptableIds`. The
loader rejects unknown fact ids, empty answers and more than three facts per
answer.

```powershell
node tests/ask/evaluate.ts --rank-port 4535 --questions tests/ask/dev-questions.json --report .local-ask/dev.json
node tests/ask/fixed-candidates-run.ts --from-report .local-ask/dev.json --sizes 1,6 --shuffles 2 --report .local-ask/dev-fixed.json
```

Every evaluator row records:

- whether `approved-answers.json` replaced its expectation
  (`expectationOverlay`)
- the number of selector calls
- each model call's raw reply, prompt and output tokens, and load, prompt and
  generation times

Over HTTP the gateway runs in another process, so these stay empty. The
selector skips the model when it has no evidence.

The fixed-candidate run measures the selector apart from routing. It gives
the selector the expected facts plus facts from the same project (by fact id
prefix), at each list size. Each list runs in natural, reversed and seeded
shuffled order. The run reports accuracy per size and order, and the
questions whose result depends on the order.

When a final held-out set is imported as `tests/ask/final-questions.json`,
freeze the questions that are already answered without the model:

```powershell
node tests/ask/final-guard.ts --freeze
```

From then on, a test fails if a later rule answers another final question
without the model, since such a rule would leak that question into the code.
Of the current 240 final questions, 4 are frozen as answered without the model
(`tests/ask/final-deterministic.json`).

## Later adapter experiment

Freeze owner-reviewed EN and DE question families for evaluation. Compare the
index, the pinned unmodified model, and the same base with a separate adapter
using the same corpus and evaluation settings. Train the adapter only on
owner-authored examples with documented rights. Score claim and citation
accuracy, abstentions, latency and timeouts. Keep answers and citations in the
catalogue for every trial.
