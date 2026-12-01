# Self-hosting Langfuse

pi-langfuse supports a local Langfuse Server v3 stack managed by Docker Compose. Node.js 22 or newer is required for the extension.

## Local setup

Run this command inside Pi:

```text
/langfuse-init --yes --local
```

The command creates `$PI_CODING_AGENT_DIR/langfuse/` with:

- `docker-compose.yml` for Langfuse web, worker, Postgres, ClickHouse, Redis, and MinIO;
- `clickhouse-system-logs.xml`, a ClickHouse config file that bounds its own system logs (see [ClickHouse system logs](#clickhouse-system-logs));
- `.env` with generated database, storage, and Langfuse initialization secrets;
- `pi-langfuse.json` with the generated project keys and local host.

The generated services bind their published ports to localhost. `--host` must be an `http://` URL on `localhost` or `127.0.0.1` (IPv4 loopback; the stack publishes `127.0.0.1` only, so `[::1]` is refused); its port becomes the published Langfuse web port (default `3100`). If the initial Docker Compose start fails, the generated login password is not displayed; recover it from the generated `.env` file (`LANGFUSE_INIT_USER_PASSWORD`). The generated `.env` and `pi-langfuse.json` files use mode `0600`, and a newly created init directory uses mode `0700`. Treat `pi-langfuse.json` as a secret-bearing configuration file as well.

Init refuses a non-empty directory and does not overwrite existing files.

Use `--no-start` to create files without running Docker Compose:

```text
/langfuse-init --yes --local --no-start
```

Start the stack later from the generated directory:

```bash
docker compose up -d
```

## Autostart

Local init enables autostart in `pi-langfuse.json`. On the first prompt of each Pi process, the extension checks the configured health endpoint in the background and runs `docker compose up -d --no-recreate` if the stack does not answer within `localAutostartTimeoutMs` (default 2,000 ms). The prompt does not wait for this check.

Autostart only starts stopped containers. It never recreates running ones, and it passes Docker Compose only the variables the Docker client needs (`PATH`, `HOME`, `TMPDIR`, `DOCKER_*`, `SSH_AUTH_SOCK`, and proxy settings). The stack's own `.env` file therefore decides every value that `docker-compose.yml` interpolates, even when Pi runs inside a project environment that sets variables such as `POSTGRES_USER` or `DATABASE_URL`. To apply a changed `docker-compose.yml` or `.env`, run `docker compose up -d` yourself.

Disable autostart for one process:

```bash
PI_LANGFUSE_AUTOSTART=0 pi
```

Set `PI_LANGFUSE_AUTOSTART=1` to force autostart when the configuration does not enable it. Docker Compose starts in detached mode; inspect `docker compose ps` or logs to confirm service readiness.

## ClickHouse system logs

ClickHouse writes its own diagnostic tables in the `system` database and, by default, keeps them forever; on a busy local stack they can outgrow the Langfuse data by many gigabytes. Local init writes `clickhouse-system-logs.xml` (mode `0644`, because ClickHouse runs as UID 101) and mounts it read-only into the ClickHouse service at `/etc/clickhouse-server/config.d/pi-langfuse-system-logs.xml`. The file:

- turns off `trace_log`, `metric_log`, `asynchronous_metric_log`, `query_metric_log`, `opentelemetry_span_log`, and `processors_profile_log`;
- keeps `text_log` (level `warning`) and `part_log` for 7 days, and `error_log` and `query_log` for 30 days.

Langfuse reads `query_log`: background migrations track their queries there, and the web app's usage report looks back up to 30 days. 30 days of it is enough.

Stacks created before this file existed can add it by hand. Run every command in the stack directory, in a quiet window: no Pi session has sent traces for several minutes and no Langfuse background migration is running (`docker compose logs langfuse-worker`). If you cannot confirm that, wait.

1. Render the file: run `/langfuse-init --yes --local --no-start --dir <empty-temp-dir>` with a new, empty, private directory, copy only `<empty-temp-dir>/clickhouse-system-logs.xml` into the stack directory with `install -m 0644`, and delete `<empty-temp-dir>`. That command also writes throwaway secrets and prints a login and a `PI_LANGFUSE_CONFIG` hint; ignore them. It starts nothing.
2. Record a baseline:
   - `cp docker-compose.yml docker-compose.yml.bak`;
   - the image: `docker inspect -f '{{.Image}}' $(docker compose ps -q clickhouse)` must equal `docker image inspect -f '{{.Id}}' <clickhouse image from docker-compose.yml>`; stop if they differ;
   - the mounts: `docker inspect -f '{{range .Mounts}}{{.Name}}:{{.Destination}} {{end}}' $(docker compose ps -q clickhouse)`;
   - the newest trace in Langfuse.
3. Add `- ./clickhouse-system-logs.xml:/etc/clickhouse-server/config.d/pi-langfuse-system-logs.xml:ro` to the `volumes` of the `clickhouse` service and run `docker compose config --quiet`.
4. Stop the worker while ClickHouse still runs: note the time, then `docker compose stop -t 120 langfuse-worker`. On SIGTERM the worker stops taking jobs and flushes its buffered ClickHouse writes. Continue only if all of these hold, and otherwise start the worker again and stop:
   - `docker compose logs --since <time> langfuse-worker` contains `ClickhouseWriter shutdown complete.` and later `Shutdown complete, exiting process...` (if these are missing, Docker killed the worker at the 120-second limit before it finished). The worker process does not exit by itself after the second line, so Docker still waits out the limit and reports exit code 137; that is expected;
   - `docker compose logs --since <time> langfuse-worker | grep -E "dropped|ClickHouse Writer failed|non-retryable|ClickhouseWriter\.(flush|flushAll|addToQueue|writeToClickhouse)"` prints nothing.
5. Recreate only ClickHouse from the local image, then start the worker: `docker compose up -d --no-deps --pull never clickhouse`, wait until `docker compose ps clickhouse` shows `healthy`, then `docker compose start langfuse-worker`.
6. Check the result:
   - the image and mounts from step 2 are unchanged, apart from the new config file;
   - `docker compose exec clickhouse grep -cE "<(trace_log|metric_log|asynchronous_metric_log|query_metric_log|opentelemetry_span_log|processors_profile_log)>" /var/lib/clickhouse/preprocessed_configs/config.xml` prints `0`: the six logs are gone from the merged config;
   - `docker compose exec clickhouse sh -c 'clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" -n -q "SYSTEM FLUSH LOGS; SHOW CREATE TABLE system.text_log; SHOW CREATE TABLE system.part_log; SHOW CREATE TABLE system.error_log; SHOW CREATE TABLE system.query_log"' | grep -o "TTL event_date + toIntervalDay([0-9]*)"` prints the days `7`, `7`, `30` and `30`, in that order;
   - `docker compose exec clickhouse sh -c 'clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" -q "SELECT count() FROM system.query_log WHERE event_time > now() - 300"'` prints more than `0`: query logging, which Langfuse reads, still works;
   - Langfuse still shows the newest trace from step 2, and a new Pi prompt arrives as a new trace;
   - the worker logs since step 5 show none of the error lines from step 4.

A disabled log keeps its old table on disk, so do not test for its absence. To roll back, restore `docker-compose.yml.bak` and repeat steps 2 (image check), 4 and 5. This restores logging, not history that a TTL has already deleted.

ClickHouse keeps the tables of disabled logs and renames a log table whose definition changed (for example to `text_log_1`), with their old rows, so the change frees no disk on an existing stack by itself. Dropping those tables is a separate decision, taken only after the checks above pass, naming each table: never `system.query_log`, and nothing in the `default` database. A `query_log_<n>` archive still holds the query history Langfuse reads, so before dropping it copy its last 30 days back: `INSERT INTO system.query_log SELECT * FROM system.query_log_<n> WHERE event_date >= today() - 30`.

## Remote instances

Use remote mode when Langfuse already runs elsewhere:

```text
/langfuse-init --yes --remote \
  --host https://cloud.langfuse.com \
  --public-key pk-lf-... \
  --secret-key sk-lf-...
```

Remote mode writes only `pi-langfuse.json`. It does not create Compose files or start Docker.

## Existing installations

Version 2.0 keeps the generated Server v3 image names, configuration fields, credentials, and volume names. It does not recreate or migrate the database. Keep the existing directory and volumes, upgrade Node.js, install the new package, and check the local health endpoint before starting a traced prompt.
