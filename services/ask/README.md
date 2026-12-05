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
$env:ASK_MODEL_RUNTIME = 'ollama'
ollama pull qwen3:1.7b
node services/ask/server.ts
```

`ASK_MODEL_RUNTIME=ollama` is required here: without it the gateway (and
`evaluate.ts --lexical` or the gateway mode) uses the default `llama-server`
runtime and stops asking for `ASK_LLAMA_URL`.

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

## Granite ranker service (containers)

Without a ranker the container gateway takes the lexical path only, which
scores far lower on the dev set. The ranker runs as the compose service
`ask-ranker` (`services/ask/Dockerfile.ranker`, CPU only), behind the
`ranker` profile so CI and the plain smoke stack need no weights. It sits on the
internal `inference` network only and publishes no port.

- **Weights** stay on the host and are mounted read-only at `/models/granite`;
  they are neither baked into the image nor downloaded. Put the three files of
  the pinned release (see "Try the optional Granite ranker locally") in one
  directory and set `ASK_GRANITE_DIR` to it (default `/srv/ask/granite`). The
  worker verifies their hashes at startup and exits on a mismatch.
- **Gateway**: set `ASK_RANKER_URL=http://ask-ranker:4515` (origin only, plain
  http, internal network). `ASK_GRANITE=local` stays native-only and is refused
  in a container and together with `ASK_RANKER_URL`.
- **Startup corpus check**: the gateway probes the service and compares its
  `corpusVersion` with its own `facts.json`. A mismatch logs
  `Ask ranker refused: ... Running without the ranker.` and the gateway runs
  lexical-only. A service that is not ready (connection refused or reset,
  timeout, HTTP 5xx or 429, empty or malformed body) logs
  `Ask ranker not reachable yet` and stays wired: requests fall back to the
  lexical path meanwhile, and the corpus check is retried in the background
  (1 s doubling to 30 s, 10 checks) until it passes, so it recovers without a
  gateway restart. A retry that finds another corpus switches the ranker off;
  any reply with another corpus version is also rejected per request. The
  evaluator waits the same way. The worker answers 503 (not 400) for model
  failures while `/health` still answers. Compose avoids that case at start: `ask-ranker` has a
  healthcheck on its `GET /health` (answers only once the model is loaded) and
  `ask` waits for it (`depends_on ... service_healthy`, `required: false`, so
  the plain stack without the ranker is unchanged). No manual restart of the
  gateway is needed after a cold start.
- **Start**: `ASK_RANKER_URL=http://ask-ranker:4515 ASK_GRANITE_DIR=<dir> docker compose -f deploy/docker-compose.ask.yml --profile ranker up --build -d`.
  `docker-compose.ask-public.example.yml` starts it without the profile.
- **Verify**: the gateway log shows `Ask ranker service serves the current
facts (<version>)`, and that version equals `corpusVersion` from
  `/api/ask/health`. Rebuild and restart `ask-ranker` after any change to
  `src/data/ask/facts.json`.

### Visitor identity behind your own TLS proxy

nginx overwrites `X-Forwarded-For` with `$remote_addr` for the gateway. Behind
an outer proxy that is the proxy's address, so all visitors would share one
quota. Copy `deploy/ask-real-ip.example.conf` to `deploy/ask-real-ip.conf`,
replace the placeholder (`set_real_ip_from 192.0.2.10;`) with your proxy's
address, and mount it (the public example does). nginx then derives
`$remote_addr` from `X-Forwarded-For` only for requests coming from that
proxy (`real_ip_recursive on` takes the right-most untrusted address), so a
client-supplied header from anyone else cannot choose a quota bucket.
`src/lib/ask/visitor-identity.test.ts` checks the snippet and the gateway
buckets; confirm it with two real visitors on the running stack.

## Evaluate and release

`node tests/ask/evaluate.ts` runs the question sets through the production
gateway handler (a fresh quota per question) and prints the score by suite and
locale, p50/p95/max latency, miss reasons and selector calls per question. It
exits 1 when the pass rate is under 90%, warm p95 is over 2 s, a model call
takes over 6 s or a question makes more than one selector call (ranker calls
are counted separately). Thresholds: `SCORE_LIMITS` in `tests/ask/score.ts`.
Flags: `--index` (retrieval only), `--lexical` (no ranker), `--original`,
`--paraphrases`, `--routing`, `--answers`, `--misses`, `--questions <file>`,
`--baseline`, `--rank-port <port>`, `--report <file>`, `--release`. Only
`--release` certifies: it runs the pinned suites (dev-questions 120, held-out 48,
original 32, paraphrases 8; `tests/ask/release-suites.ts`) in one gateway run
and fails on a missing, extra or trimmed suite, a missing or repeated question,
unreported or malformed selector/ranker counts or durations, a combined
`X-Ask-Model-Calls` count that is missing or differs from selector plus ranker,
or no latency
sample. A row with zero selector calls (a local or CV answer) is fine. It takes
no other suite, mode or `--questions` flag, and prints `RELEASE thresholds
passed` on success. Every other run prints `DIAGNOSTIC run, not a release
certification` and never `thresholds passed`.

To score through the containerised stack (the ranker publishes no port), run the
`ask-eval` one-off of `deploy/docker-compose.ask.yml` with the same compose
files as the running stack. It takes the stack's runtime, model endpoint,
ranker URL and network from that layout (base: the packaged Ollama's network;
remote and public: `ask`'s `inference` and `remote-model` networks, the same
llama-server URL, alias and key file), so it can never score another backend,
and checks `http://<gateway>:4513/api/ask/health`. It uses `ASK_RANKER_URL`
(never `--rank-port` or `ASK_GRANITE=local`; both fail with a message). Its
image is built from an export of one commit (`tests/ask/eval-manifest.ts`, which reads
git objects and writes a manifest of every file hash), not a bind-mounted
checkout: the build fails if the context differs from the manifest or
`GIT_REVISION` is not the manifest commit. It is stamped with the same
`GIT_REVISION` as the gateway, and the compose command passes `--profile container`. The report goes to its own
writable bind `ASK_EVAL_RESULTS_DIR` (default `deploy/eval-results`,
git-ignored; create it first, writable by the container user). `run --rm`
keeps no other output, so check the exit status and that the report was written:

```powershell
$rev = git rev-parse HEAD
if (git status --porcelain) { throw "dirty working tree" }
Remove-Item -Recurse -Force deploy/eval-context -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force deploy/eval-context
node tests/ask/eval-manifest.ts export $rev deploy/eval-context
New-Item -ItemType Directory -Force deploy/eval-results
Remove-Item deploy/eval-results/release.json -ErrorAction SilentlyContinue
$env:GIT_REVISION = $rev
$env:ASK_EVAL_CONTEXT = "$PWD/deploy/eval-context"
docker compose -f deploy/docker-compose.ask.yml -f deploy/docker-compose.ask.provenance.yml --profile ranker --profile eval run --rm --no-deps ask-eval
if ($LASTEXITCODE -ne 0) { throw "release evaluation failed" }
if (-not (Test-Path deploy/eval-results/release.json)) { throw "no report written" }
```

For the remote or public layout, add `-f deploy/docker-compose.ask-remote.yml`
(and `-f deploy/docker-compose.ask-public.example.yml`, a copy with your
values) to the compose command, with the same environment as the `up` of that
stack (`ASK_LLAMA_URL`, `ASK_LLAMA_MODEL_ALIAS`, `ASK_LLAMA_API_KEY_FILE_HOST`).
The evaluator then joins the gateway's networks and reads the same key file.

The run refuses `ASK_SELECTOR_TIMEOUT_MS` other than 6000. `--release`
needs `--health-url` and certifies only when the deployed gateway's
`/health` matches the run in every field: `gitSha`, `modelRuntime`,
`modelAlias`, `corpusVersion`, `selectorTimeoutMs`, `profile` (`native` or
`container`) and `ranker` (`service`, `loopback` or `none`) and `rankerAddress`. A gateway at
8,000 ms, an old gateway lacking a field or any mismatch fails the run. Without
`--health-url` a run is development-only. The evaluator's own commit must be
known, clean and, for a release, a full 40-character SHA, and the stamp alone
proves nothing: `ASK_GIT_SHA`, a git checkout's HEAD and a verified source
manifest (the image has no git) must agree where present, and at least one of
the last two must exist. A checkout whose cleanliness git cannot tell, a dirty
tree, a manifest whose files differ, or any conflict fails the run. The report records
the full identity and `healthChecked`. `--index` and `--lexical` do not use a
ranker. It checks the service's corpus version first.

`GET /api/ask/health` on the gateway port (not routed by nginx) returns
`gitSha`, `corpusVersion`, `modelRuntime`, `modelAlias`, `selectorTimeoutMs`,
`profile`, `ranker` and `rankerAddress`. `ranker` is the ranker the gateway uses at that
moment: `none` once a later check refused its corpus. `rankerAddress` is the
ranker's internal origin (`none` without one), no secret. The SHA comes from the `GIT_REVISION` build arg
(`ASK_GIT_SHA` in the image; start a native gateway with
`ASK_GIT_SHA=$(git rev-parse HEAD)`, otherwise it reports `unknown` and the
release fails).

Manual release checklist (Ask stays off until every step passes):

1. Build the images with `--build-arg GIT_REVISION=$(git rev-parse HEAD)` and tag them with that SHA.
2. Start the stack; `/api/ask/health` shows the expected SHA, corpus version and model alias.
   With the ranker service, the log reads `Ask ranker service serves the current facts`; anything else means lexical-only.
3. Run the release evaluation (one run covers the dev and old sets), by the ranker the stack uses; never both options together. Native ranker (`ASK_GRANITE=local`): `ASK_GRANITE=local ASK_GIT_SHA=<full-sha> node tests/ask/evaluate.ts --release --rank-port 4535 --health-url http://127.0.0.1:4523/api/ask/health --report <file>`. Start the native gateway with the same ranker worker and revision: `ASK_GRANITE=local ASK_RANK_PORT=4535 ASK_GIT_SHA=$(git rev-parse HEAD)`. `ASK_RANK_PORT` (1 to 65535, native `ASK_GRANITE=local` only, default 4515) is the worker the gateway asks; the health check then confirms the running gateway is configured like the scored one (same revision, deadline, ranker and ranker address). Scoring itself stays in the evaluator process, because of the model quotas. `--profile native` is the default; the container compose command sets `--profile container`, independent of how the ranker is reached. Container stack (`ASK_RANKER_URL`, no `--rank-port`): the `ask-eval` one-off above, which writes `deploy/eval-results/release.json`. It exits 0 and prints `RELEASE thresholds passed`. A diagnostic run does not count. Every suite in a run passes on its own: at least 90% of its questions (dev: 108 of 120), never pooled with another suite, so 100/120 dev plus 88/88 old fails. The report lists each suite as passed or FAILED (`suites` in the `--report` JSON); one failing suite fails the run.
4. Warm p95 is under 2 s and no model call takes over 6 s (the evaluator prints both). At most one selector call per question, counted from the gateway's own `X-Ask-Selector-Calls` header: every dispatch attempt counts, including a failed one, and an abstention that reached no model counts 0. Ranker calls (`X-Ask-Ranker-Calls`) are counted apart and never against the limit; the evaluator's own wrapper calls are not counted.
5. Open the EN and DE pages in local mode; ask one question each.
6. Run `node services/ask/smoke.ts <gateway url>` for the online answers.
7. Outage: stop the model, run `smoke.ts --offline` (offline answers), restart the model, ask again.
8. Switch the public Ask on; repeat step 5 on the public site. To roll back, switch it off.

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
that profile. Latest dev-PC run (1 Dec 2026, `.local-ask/g3-dev.json` / `g3-old.json`): dev set 93/120 (EN 49, DE 44), old set 88/88. An author-reported native run.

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

`--index` needs no inference service and no runtime variable (it runs in a clean
shell; the model clients load only in the modes that call a model). `--lexical` uses the pinned Ollama model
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
