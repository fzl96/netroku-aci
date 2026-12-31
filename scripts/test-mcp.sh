#!/bin/sh
set -eu
cid=$(docker run --rm -d -e POSTGRES_PASSWORD=fixture -p 127.0.0.1::5432 postgres:17)
trap 'docker stop "$cid" >/dev/null' EXIT
port=$(docker port "$cid" 5432 | cut -d: -f2)
export DATABASE_URL="postgresql://postgres:fixture@127.0.0.1:$port/postgres"
for i in $(seq 1 30); do
  docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null && break
  sleep 1
done
bunx prisma migrate deploy
bun scripts/check-mcp.ts
