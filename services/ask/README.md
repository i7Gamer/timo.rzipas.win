# Ask about Timo

A chat on the home page that answers questions about Timo with reviewed text.
It is **off** in ordinary builds.

## How it works

1. `src/data/ask/facts.json` holds every fact the chat may show, in English and
   German, with the published fields each one rests on and the page it cites.
2. The browser sends a question, and up to four earlier ones, to the gateway
   (`server.ts`, `POST /api/ask`).
3. The gateway makes **one** model call. The prompt (`answer.ts`) contains the
   whole catalogue in the question's language; the reply can only be fact IDs
   and a status. No fact means "unknown".
4. The gateway returns the IDs. The browser shows the reviewed text of those
   facts from its own copy, with links to their pages, and rejects a reply that
   belongs to another version of the catalogue.

So the model can choose a wrong fact, but it can never write a sentence that a
visitor sees.

The page answers these turns itself, without the gateway: greetings and thanks,
"in German please", CV downloads, and the topic buttons. The topics therefore
keep working while the model machine is off; other questions then get a short
apology and a retry button.

Changing a fact or the page data behind it fails `catalog.test.ts` until the
snapshot is updated (`pnpm vitest run catalog -u`). Review the wording of the
affected facts in both languages first, then rebuild the site **and** the
gateway: they must carry the same catalogue.

## Limits

| What                          | Limit                      |
| ----------------------------- | -------------------------- |
| Question                      | 500 characters             |
| Questions per visitor         | 15 a minute                |
| Questions from everyone       | 60 a minute                |
| Model calls                   | 600 an hour                |
| Waiting for the model         | 3 questions, 3 s each      |
| Answer, waiting included      | 8 s (nginx and browser 10) |
| Pause after 2 failures in row | 15 s                       |

Questions are not logged. `ASK_TIMINGS=on` logs the time and token numbers of
each model call, never its text.

## Run it on your computer

Use Node 24 and the pinned pnpm. Start a model first (see below), then:

```sh
ASK_WORK=local pnpm build
ASK_LLAMA_URL=http://127.0.0.1:8091 ASK_LLAMA_API_KEY_FILE=/path/to/key \
  ASK_WARMUP=on node services/ask/server.ts
ASK_WORK=local LOCALE=en pnpm preview --ignore-lock
```

Open <http://127.0.0.1:4511/>. For German, run the preview with `LOCALE=de` and
open <http://127.0.0.1:4512/>. In PowerShell, set the variables with
`$env:NAME = 'value'` first.

## The model

Read once at startup; an invalid or missing value stops the gateway. There is
no fallback from one runtime to the other.

| Variable                  | Meaning                                                                 |
| ------------------------- | ----------------------------------------------------------------------- |
| `ASK_MODEL_RUNTIME`       | `llama-server` (default) or `ollama`                                    |
| `ASK_WARMUP`              | `on`: read both catalogues into the model's cache at startup            |
| `ASK_LLAMA_URL`           | llama-server's base URL (required)                                      |
| `ASK_LLAMA_API_KEY_FILE`  | File with its API key (required); the key is never a variable or logged |
| `ASK_LLAMA_MODEL_ALIAS`   | The model id it must report; default: the reviewed Gemma 4 E4B          |
| `ASK_OLLAMA_URL`          | Ollama's base URL; default `http://127.0.0.1:11435`                     |
| `ASK_OLLAMA_MODEL`        | Default `qwen3:1.7b`                                                    |
| `ASK_OLLAMA_MODEL_DIGEST` | Digest from `/api/tags`; required for any other model                   |
| `ASK_OLLAMA_THREADS`      | CPU threads, default 4                                                  |
| `ASK_KEEP_MODEL_WARM`     | `on`: Ollama keeps the model loaded for 10 minutes instead of 2         |

The catalogue takes about 3,800 tokens in English and 4,500 in German. A
request needs a context of 8,192 tokens (`CONTEXT_TOKENS` in `model.ts`), and
the model must keep one slot per language: then both catalogues stay in its
prompt cache and only the question is read for each answer. Without that, every
change of language reads the whole catalogue again.

### llama-server

`deploy/llama/start-llama-server.ps1 -Profile gemma4-e4b` starts it from
`deploy/llama/profiles/gemma4-e4b.json`, which holds every launch setting. The
script checks the SHA-256 of the model file and the chat template, and only then
starts the server under the alias `<name>@sha256-<digest>`. That alias is the
pin: the gateway requires `/v1/models` to list exactly this id before each call.
The script always uses port 8091, reuses a running server only if it started
that server itself with the current profile, and otherwise refuses with a
reason in its log. An AMD card needs a llama.cpp build with Vulkan; the usual
CUDA build only uses NVIDIA cards.

`gemma4-plain.jinja` ends the prompt without a thought channel, so the model
answers directly; the template inside the model file would let it think first.

### Ollama

The packaged Docker stack brings its own Ollama with `qwen3:1.7b`. That small
model has **not** been evaluated with this prompt. Run the evaluation before you
use it for visitors.

## Check the answers

```sh
ASK_LLAMA_URL=… ASK_LLAMA_API_KEY_FILE=… node tests/ask/evaluate.ts
```

It asks the configured model the questions in `tests/ask/questions/` and
compares the chosen facts. The exit code is 0 only when every set has at least
90% right, at most 5% wrong, and 95% of the answers within 2 seconds (`LIMITS`
in `tests/ask/score.ts`). A correct answer with an unneeded fact beside it
counts as not right. So does the reply “The site doesn’t say exactly that” when a
fact does say it.

- `visitor`: what a recruiter, colleague or curious visitor would ask
- `development`: harder and trickier questions, used while writing the prompt
- `regression`: questions from earlier versions
- `broad`: an earlier independent set, now used for practice
- `final`: an independent check, not run by default. Run it once for a model or
  prompt you intend to ship. Never tune the prompt or facts against it.

`--report file.json` saves every answer. `--part 1/2` and `--part 2/2` split a
slow run over two processes.

Results with the default Gemma 4 E4B model, measured without a graphics card:

| Set                       | Right     | Extra fact | Wrong facts | Missed |
| ------------------------- | --------- | ---------- | ----------- | ------ |
| `final` (one run, unseen) | 152 / 160 | 2          | 2 (1%)      | 4      |
| `visitor`                 | 57 / 58   | 0          | 1 (2%)      | 0      |
| `development`             | 113 / 120 | 0          | 6 (5%)      | 1      |
| `regression`              | 84 / 88   | 1          | 2 (2%)      | 1      |
| `broad`                   | 224 / 240 | 3          | 10 (4%)     | 3      |

The `timeline` fact was extended after these runs; only questions about dates
were asked again, with no clear change.

Accuracy passes. Speed does not on that machine (95% within 8 to 11 seconds)
and still has to be measured on a graphics card. `final` has now been read, so
a new prompt or changed facts need new unseen questions for an independent
check.

## Switch it on

1. Start the model on its machine and run the evaluation there. Both the
   accuracy and the speed line must say `pass`.
2. Allow only the gateway to reach the model's port (next section).
3. Copy `deploy/docker-compose.ask-public.example.yml`, replace its
   placeholders, and start the three layers named in its header. The gateway
   logs `Ask chat ready` after its warm-up.
4. Check the running site with
   `node services/ask/smoke.ts https://your-site.example`.

To switch it off, build and start the ordinary image again. It contains neither
the panel nor the `/api/ask` route.

`GET /api/ask/health` on the gateway (not public) reports the build, the model
and the catalogue version.

### Network to the model machine

The remote layer puts the gateway on a second network that can reach the LAN.
Docker cannot limit that network to one address, so do it on the Docker host.
Replace `REMOTE_IP` and the project name, and insert the rules after
`docker compose … create` and before `up`:

```sh
SUBNET=$(docker network inspect ask-remote_remote-model -f '{{(index .IPAM.Config 0).Subnet}}')
iptables -I DOCKER-USER -s "$SUBNET" -j DROP
iptables -I DOCKER-USER -s "$SUBNET" -d REMOTE_IP -p tcp --dport 8091 -j ACCEPT
iptables -I DOCKER-USER -d "$SUBNET" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
```

```sh
export ASK_LLAMA_URL=http://REMOTE_IP:8091 ASK_LLAMA_API_KEY_FILE_HOST=/etc/ask/llama-key
docker compose -p ask-remote -f deploy/docker-compose.ask.yml -f deploy/docker-compose.ask-remote.yml up --build -d
```

For a remote Ollama, set `ASK_MODEL_RUNTIME=ollama` and `ASK_OLLAMA_URL`, and
open its port (11434) instead. The model machine's own firewall should also
allow only the Docker host.

### Visitors behind your own TLS proxy

nginx tells the gateway each visitor's address for the per-visitor limit.
Behind another proxy, that would be the proxy's address, and all visitors would
share one limit. Copy `deploy/ask-real-ip.example.conf` to
`deploy/ask-real-ip.conf`, enter your proxy's address, and mount it as the public
example does. nginx then believes `X-Forwarded-For` only from that proxy.
Confirm it with two real visitors on the running stack.

## Local Docker smoke test

```sh
docker compose -p ask -f deploy/docker-compose.ask.yml --profile setup run --rm model-setup
docker compose -p ask -f deploy/docker-compose.ask.yml up --build -d
node services/ask/smoke.ts
```

The site is on <http://127.0.0.1:18093>. `smoke.ts --no-model` expects a running
gateway without a model (as in CI), and `--gateway-offline` a stopped one.
