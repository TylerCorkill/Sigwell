#!/usr/bin/env bash
# Check a downloaded archive Parquet file with the DuckDB CLI (T16).
#   wrangler r2 object get pulse-events-preview/archive/project_id=<id>/dt=<day>/events.parquet --file /tmp/events.parquet
#   scripts/verify-archive.sh /tmp/events.parquet
set -euo pipefail

file="${1:-}"
if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "usage: $0 <file.parquet>" >&2
  exit 2
fi
if ! command -v duckdb >/dev/null 2>&1; then
  echo "duckdb CLI not found (https://duckdb.org/docs/installation)" >&2
  exit 2
fi
case "$file" in *"'"*) echo "file name must not contain a quote" >&2; exit 2 ;; esac

duckdb -markdown -c "
DESCRIBE SELECT * FROM '$file';
SELECT count(*) AS events, count(DISTINCT messageId) AS distinct_message_ids FROM '$file';
SELECT decode(key) AS key, decode(value) AS value FROM parquet_kv_metadata('$file');
SELECT DISTINCT compression FROM parquet_metadata('$file');
SELECT event, \"timestamp\", properties->>'path' AS path FROM '$file' LIMIT 3;
"

# Sorted by (event, timestamp)? Prints a non-zero count if not.
duckdb -noheader -list -c "
SELECT 'out_of_order_rows=' || count(*) FROM (
  SELECT event, \"timestamp\",
         lag(event) OVER w AS pe, lag(\"timestamp\") OVER w AS pt
  FROM read_parquet('$file', file_row_number = true)
  WINDOW w AS (ORDER BY file_row_number)
) WHERE pe IS NOT NULL AND (event < pe OR (event = pe AND \"timestamp\" < pt));
"
