#!/usr/bin/env bash
# Smoke-tests a running website container: the nginx behaviour the unit tests
# cannot see (language negotiation, redirects, the headers on every kind of
# response, the page-level CSP, the health check baked into the image). CI
# runs it against the freshly built image before the multi-arch publish.
# Locally:
#
#   docker build -t timo-website:smoke .
#   docker run -d --rm --name smoke --health-interval=2s -p 127.0.0.1:18093:80 timo-website:smoke
#   bash deploy/smoke-test.sh http://127.0.0.1:18093 smoke
#
# The container name is optional; with it the script also waits for Docker to
# report the container healthy, which proves the image's HEALTHCHECK works,
# and reads the container log.
set -euo pipefail

base="${1:?usage: smoke-test.sh <base-url> [container-name]}"
container="${2:-}"

# Must match deploy/security-headers.conf and deploy/nginx.conf.
HSTS='max-age=31536000; includeSubDomains'
HEADER_CSP="frame-ancestors 'none'"
HEALTHZ_EN='ok — served from the living room'
HEALTHZ_DE='ok — ausgeliefert aus dem Wohnzimmer'
IMMUTABLE='public, max-age=31536000, immutable'

CONNECT_TIMEOUT_SECONDS=2
REQUEST_TIMEOUT_SECONDS=5
READY_ATTEMPTS=20
READY_PAUSE_SECONDS=0.5
READY_REQUEST_TIMEOUT_SECONDS=1
HEALTHY_ATTEMPTS=30
HEALTHY_PAUSE_SECONDS=1

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

status=''
# request <path> [curl options...]: sets $status; headers and body land in $tmp.
request() {
  local path="$1" code
  shift
  # run() evaluates checks inside an if, where set -e is inactive. Stop
  # explicitly before a partial status, header or body can pass a check.
  # Do not use --fail: a completely received 404 is expected on some routes.
  status="$(curl --disable -sS \
    --connect-timeout "$CONNECT_TIMEOUT_SECONDS" --max-time "$REQUEST_TIMEOUT_SECONDS" \
    -o "$tmp/body" -D "$tmp/headers" -w '%{http_code}' "$@" "$base$path")" || {
    code=$?
    printf 'FAIL  request %s: curl exited %s\n' "$path" "$code" >&2
    exit "$code"
  }
}

# header <name>: the first value of that response header, CR stripped.
header() {
  grep -i "^$1:" "$tmp/headers" | head -n 1 | sed 's/^[^:]*: *//' | tr -d '\r'
}

expect_status() {
  [[ "$status" == "$1" ]] || {
    echo "    expected status $1, got $status"
    return 1
  }
}

expect_header() {
  local actual
  actual="$(header "$1")"
  [[ "$actual" == "$2" ]] || {
    echo "    expected $1: '$2', got '$actual'"
    return 1
  }
}

expect_body() {
  grep -qF -- "$1" "$tmp/body" || {
    echo "    body lacks: $1"
    return 1
  }
}

# The set every response must carry — including the ones produced by
# locations that add headers of their own, where nginx drops inherited ones.
expect_shared_headers() {
  expect_header Strict-Transport-Security "$HSTS" &&
    expect_header X-Content-Type-Options nosniff &&
    expect_header X-Frame-Options DENY &&
    expect_header Referrer-Policy strict-origin-when-cross-origin &&
    expect_header Content-Security-Policy "$HEADER_CSP"
}

check_home_is_english_by_default() {
  request /
  expect_status 200 && expect_body '<html lang="en"' && expect_shared_headers &&
    expect_header Cache-Control no-cache && expect_header Vary 'Cookie, Accept-Language'
}

check_accept_language_picks_german() {
  request / -H 'Accept-Language: de-CH,de;q=0.9,en;q=0.8'
  expect_status 200 && expect_body '<html lang="de"'
}

check_weighted_language_preferences() {
  local expected preferences
  while IFS='|' read -r expected preferences; do
    request / -H "Accept-Language: $preferences"
    expect_status 200 && expect_body "<html lang=\"$expected\"" || return 1
  done <<'CASES'
de|fr-CH,fr;q=0.9,de;q=0.8,en;q=0.7
en|de;q=0,en;q=1
de|en;q=0.2,de;q=0.9
en|de;q=0.2,en;q=0.9
de|DE-at;q=0.8,en;q=0.7
de|en;q=0,*;q=1
en|de;q=0,*;q=1
en|de;q=bogus,en;q=0.5
de|de,en
en|en,de
CASES
}

check_unverified_statuses_start_unknown() {
  request /homelab/
  expect_status 200 && expect_body 'data-status-label>unknown</span>' || return 1
  ! grep -q 'data-status-label>online</span>' "$tmp/body" || return 1
  request /homelab/ -H 'Cookie: lang=de'
  expect_status 200 && expect_body 'data-status-label>unbekannt</span>'
}

check_cookie_beats_accept_language() {
  request / -H 'Accept-Language: en' -H 'Cookie: lang=de'
  expect_status 200 && expect_body '<html lang="de"'
}

check_unknown_cookie_falls_back_to_accept_language() {
  request / -H 'Accept-Language: de' -H 'Cookie: lang=fr'
  expect_status 200 && expect_body '<html lang="de"'
}

check_healthz_speaks_both_languages() {
  request /healthz
  expect_status 200 && expect_body "$HEALTHZ_EN" && expect_shared_headers &&
    expect_header Cache-Control no-store || return 1
  request /healthz -H 'Accept-Language: de'
  expect_status 200 && expect_body "$HEALTHZ_DE"
}

# nginx sees plain HTTP behind the tunnel; an absolute Location would send
# HTTPS visitors through an http:// hop.
check_directory_redirect_is_relative() {
  request /projects
  expect_status 301 && expect_header Location '/projects/' && expect_shared_headers
}

check_missing_page_is_a_localized_404() {
  request /nope -H 'Accept-Language: de'
  expect_status 404 && expect_body '<html lang="de"' &&
    expect_body '<meta name="robots" content="noindex"' && expect_shared_headers
}

check_direct_error_template_is_a_404() {
  request /404.html
  expect_status 404 && expect_body '<meta name="robots" content="noindex"' &&
    expect_shared_headers
}

check_status_json_is_404_without_the_mount() {
  request /status.json
  expect_status 404 && expect_shared_headers
}

check_default_image_keeps_ask_off() {
  local locale route
  for locale in en de; do
    request / -H "Cookie: lang=$locale"
    expect_status 200 && expect_body "<html lang=\"$locale\"" || return 1
    if grep -q 'data-ask-work' "$tmp/body"; then
      echo "    the Ask panel is present in $locale"
      return 1
    fi
    request /projects/spotify-stats-tracker/ -H "Cookie: lang=$locale"
    expect_status 200 && expect_body 'id="contribution" class="scroll-mt-24"' || return 1
    for route in /api/ask /api/ask-local-pets /ask-content.json /ask-content-en.json /ask-content-de.json /ask-facts.json /ask-pets.txt; do
      request "$route" -H "Cookie: lang=$locale"
      expect_status 404 || return 1
    done
  done
}

# Hashed assets are the same bytes in every language tree, so they carry no
# Vary: a language switch must not make browsers refetch fonts and CSS.
check_hashed_assets_are_immutable() {
  request /
  local css
  css="$(grep -o '/_astro/[^"]*\.css' "$tmp/body" | head -n 1)"
  [[ -n "$css" ]] || {
    echo '    no /_astro stylesheet linked from /'
    return 1
  }
  request "$css"
  expect_status 200 && expect_header Cache-Control "$IMMUTABLE" &&
    expect_header Vary ''
}

# server_tokens off: the LAN sees this header directly (Cloudflare replaces
# it publicly).
check_server_header_hides_the_version() {
  request /
  expect_status 200 && expect_header Server nginx
}

# Astro's CSP is a <meta>: every inline script on the page must be listed
# by hash, or browsers refuse to run it — and the theme would flash.
check_inline_scripts_are_hashed() {
  request /
  local csp
  csp="$(perl -0ne 'print $1 if /<meta http-equiv="[Cc]ontent-[Ss]ecurity-[Pp]olicy" content="([^"]*)"/' "$tmp/body")"
  [[ -n "$csp" ]] || {
    echo '    no Content-Security-Policy meta on /'
    return 1
  }
  [[ "$csp" != *unsafe-inline* ]] || {
    echo '    the page policy still allows unsafe-inline'
    return 1
  }
  local hashes
  hashes="$(perl -0 -MDigest::SHA=sha256_base64 -ne 'while (/<script(?![^>]*\bsrc=)(?![^>]*ld\+json)[^>]*>(.*?)<\/script>/gs) { my $h = sha256_base64($1); $h .= "=" while length($h) % 4; print "$h\n"; }' "$tmp/body")"
  [[ -n "$hashes" ]] || {
    echo '    no inline scripts found on /'
    return 1
  }
  local hash
  while read -r hash; do
    [[ "$csp" == *"sha256-$hash"* ]] || {
      echo "    inline script not in the page policy: sha256-$hash"
      return 1
    }
  done <<<"$hashes"
}

# The policy only applies to markup after the <meta>; a script before it
# would run unpoliced.
check_policy_precedes_every_inline_script() {
  request /
  perl -0ne 'my $meta = /<meta http-equiv="[Cc]ontent-[Ss]ecurity-[Pp]olicy"/ ? $-[0] : -1; my $script = /<script(?![^>]*\bsrc=)(?![^>]*ld\+json)/ ? $-[0] : 1e9; exit(($meta >= 0 && $meta < $script) ? 0 : 1)' "$tmp/body" || {
    echo '    an inline script comes before the Content-Security-Policy meta'
    return 1
  }
}

# access_log off on /healthz: the readiness loop, the checks above and the
# health check have all hit it by now, while / was fetched several times.
check_health_probes_are_not_logged() {
  local logs
  logs="$(docker logs "$container" 2>&1)"
  grep -q '"GET / HTTP' <<<"$logs" || {
    echo '    expected page requests in the access log'
    return 1
  }
  ! grep -q '/healthz HTTP' <<<"$logs" || {
    echo '    /healthz requests appear in the access log'
    return 1
  }
}

check_container_reports_healthy() {
  local i state=''
  for ((i = 0; i < HEALTHY_ATTEMPTS; i++)); do
    state="$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)"
    [[ -n "$state" ]] || {
      echo "    $container has no health check configured"
      return 1
    }
    [[ "$state" == healthy ]] && return 0
    sleep "$HEALTHY_PAUSE_SECONDS"
  done
  echo "    $container is '$state' after $HEALTHY_ATTEMPTS attempts"
  return 1
}

failures=0
run() {
  local name="$1"
  shift
  if "$@"; then
    echo "ok    $name"
  else
    echo "FAIL  $name"
    failures=$((failures + 1))
  fi
}

wait_for_ready() {
  local i ready_status
  # Cap each attempt and pause only between attempts: at most 29.5 s of
  # configured request and sleep time. A partial transfer isn't readiness.
  for ((i = 1; i <= READY_ATTEMPTS; i++)); do
    if ready_status="$(curl --disable -s \
      --connect-timeout "$READY_REQUEST_TIMEOUT_SECONDS" --max-time "$READY_REQUEST_TIMEOUT_SECONDS" \
      -o /dev/null -w '%{http_code}' "$base/healthz")" && [[ "$ready_status" == 200 ]]; then
      return 0
    fi
    if ((i < READY_ATTEMPTS)); then
      sleep "$READY_PAUSE_SECONDS"
    fi
  done
  printf 'FAIL  /healthz did not return a complete HTTP 200 after %d attempts\n' "$READY_ATTEMPTS" >&2
  return 1
}

echo "smoke-testing $base"
wait_for_ready || exit 1

run 'home page is English by default and carries every header' check_home_is_english_by_default
run 'Accept-Language picks German' check_accept_language_picks_german
run 'Accept-Language respects weights, exclusions, wildcards and ordering' check_weighted_language_preferences
run 'unverified service statuses start unknown in both languages' check_unverified_statuses_start_unknown
run 'lang cookie beats Accept-Language' check_cookie_beats_accept_language
run 'unknown lang cookie falls back to Accept-Language' check_unknown_cookie_falls_back_to_accept_language
run '/healthz speaks both languages with the shared headers' check_healthz_speaks_both_languages
run 'directory redirect is relative' check_directory_redirect_is_relative
run 'missing page is a localized 404 with the shared headers' check_missing_page_is_a_localized_404
run 'direct error template returns 404 and noindex' check_direct_error_template_is_a_404
run '/status.json is a 404 without the mount' check_status_json_is_404_without_the_mount
run 'Ask is off (no panel, gateway, pet endpoint, fact bundle, pet text or indexes) in both languages' check_default_image_keeps_ask_off
run 'hashed assets are immutable and carry no Vary' check_hashed_assets_are_immutable
run 'Server header hides the nginx version' check_server_header_hides_the_version
run 'every inline script is hashed in the page policy' check_inline_scripts_are_hashed
run 'the page policy precedes every inline script' check_policy_precedes_every_inline_script
if [[ -n "$container" ]]; then
  run "docker reports $container healthy" check_container_reports_healthy
  run 'health probes are not logged' check_health_probes_are_not_logged
fi

if ((failures > 0)); then
  echo "$failures check(s) failed"
  exit 1
fi
echo 'all checks passed'
