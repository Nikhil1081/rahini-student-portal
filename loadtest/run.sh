#!/usr/bin/env bash
# Progressive load test in a STAGING environment with synthetic data.
#   STAGING_DATABASE_URL=postgres://... ./loadtest/run.sh
# Needs: k6 on PATH, PostgreSQL, Node 20+. Writes results to loadtest/results/.
set -euo pipefail
cd "$(dirname "$0")"
: "${STAGING_DATABASE_URL:?Set STAGING_DATABASE_URL to an empty staging database}"
K6=${K6:-k6}
PORT=${PORT:-4600}
LEVELS=${LEVELS:-"50 100 250 500 1000"}
HOLD=${HOLD:-90s}
mkdir -p results

export NODE_ENV=production DATABASE_URL="$STAGING_DATABASE_URL" PORT
export JWT_SECRET=${JWT_SECRET:-$(openssl rand -hex 32)}
export DATA_ENCRYPTION_KEY=${DATA_ENCRYPTION_KEY:-$(openssl rand -base64 32)}
export BLIND_INDEX_KEY=${BLIND_INDEX_KEY:-$(openssl rand -base64 32)}
export ADMIN_PASSWORD=${ADMIN_PASSWORD:-Staging-Admin-Pass-1}
export SMTP_HOST=127.0.0.1 SMTP_PORT=2525 SMTP_SECURE=false MAIL_FROM='Staging <noreply@staging.invalid>' MAIL_DAILY_QUOTA=1000000
export ACCESS_TOKEN_MINUTES=180 API_PUBLIC_URL="http://localhost:$PORT"
# Load comes from one machine (one IP): scale per-IP limits so the test measures capacity.
# Rate limiting itself is covered by the automated tests.
export RATE_LIMIT_MULTIPLIER=1000

node smtp-sink.mjs > results/smtp-sink.log 2>&1 & SINK=$!
node seed.mjs "${SEED_USERS:-5000}"
node ../backend/src/server.js > results/server.log 2>&1 & API=$!
trap 'kill $API $SINK 2>/dev/null || true' EXIT
for i in $(seq 1 30); do curl -sf "http://localhost:$PORT/api/health" >/dev/null && break; sleep 1; done

ticks() { # total CPU ticks (user+system) of the given PIDs
  local t=0; for p in "$@"; do [ -r "/proc/$p/stat" ] && t=$((t + $(awk '{print $14+$15}' "/proc/$p/stat"))); done; echo $t
}
sample() { # pid, out: CPU is measured over each 2-second interval (percent of one core)
  local HZ; HZ=$(getconf CLK_TCK)
  echo "ts,api_cpu,api_rss_mb,pg_cpu,pg_rss_mb,db_connections,jobs_queued,oldest_job_s" > "$2"
  local a0 p0; a0=$(ticks "$API"); p0=$(ticks $(pgrep -x postgres))
  while kill -0 "$1" 2>/dev/null; do
    sleep 2
    local a1 p1 arss prss; a1=$(ticks "$API"); p1=$(ticks $(pgrep -x postgres))
    arss=$(ps -p "$API" -o rss= | awk '{print int($1/1024)}'); prss=$(ps -C postgres -o rss= | awk '{r+=$1} END {print int(r/1024)}')
    read -r conns queued oldest < <(psql "$STAGING_DATABASE_URL" -tA -F' ' -c "select set_config('app.ctx','system',false)" \
      -c "select (select count(*) from pg_stat_activity where datname = current_database()), (select count(*) from jobs where status='queued'), coalesce((select extract(epoch from now()-min(run_at))::int from jobs where status='queued' and run_at<=now()),0)" 2>/dev/null | grep -E '^[0-9]+ ' | head -1)
    echo "$(date +%s),$(( (a1 - a0) * 100 / HZ / 2 )),$arss,$(( (p1 - p0) * 100 / HZ / 2 )),$prss,${conns:-},${queued:-},${oldest:-}" >> "$2"
    a0=$a1; p0=$p1
  done
}

for V in $LEVELS recovery; do
  VU=$V; [ "$V" = recovery ] && VU=50
  echo "=== $V virtual users ==="
  $K6 run --quiet -e BASE="http://localhost:$PORT" -e VUS="$VU" -e HOLD="$HOLD" --summary-export "results/k6-$V.json" k6-script.js > "results/k6-$V.txt" 2>&1 & K6PID=$!
  sample $K6PID "results/resources-$V.csv" &
  wait $K6PID || true
  sleep 3
  psql "$STAGING_DATABASE_URL" -tA -F'|' -f integrity.sql | grep '|' > "results/integrity-$V.txt"
  cat "results/integrity-$V.txt"
  psql "$STAGING_DATABASE_URL" -tA -c "select set_config('app.ctx','system',false)" -c "select count(*) from users where email like 'lt-%@loadtest.invalid'" | tail -1 > "results/db-registrations-after-$V.txt"
  psql "$STAGING_DATABASE_URL" -tA -c "select set_config('app.ctx','system',false)" -c "select count(*) from referrals where friend_name = 'Load Friend'" | tail -1 > "results/db-leads-after-$V.txt"
done
$K6 run --quiet -e BASE="http://localhost:$PORT" -e BURST="${BURST:-300}" -e RUN="$(date +%s)" --summary-export results/k6-burst.json k6-burst.js > results/k6-burst.txt 2>&1 || true
psql "$STAGING_DATABASE_URL" -tA -F'|' -f integrity.sql | grep '|' > results/integrity-burst.txt
psql "$STAGING_DATABASE_URL" -tA -F'|' -c "select set_config('app.ctx','system',false)" -c "select to_char(ts,'HH24:MI'), requests, round(p95_ms::numeric), round(p99_ms::numeric), active_users, max_inflight, round(cpu_pct::numeric), round(rss_mb::numeric), pool_total, pool_waiting from metrics_minute order by ts" | grep '|' > results/server-metrics.txt
python3 summarize.py
