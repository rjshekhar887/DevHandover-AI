#!/bin/sh
set -eu

npm run db:migrate:deploy --workspace=apps/backend

if [ "${DEMO_MODE:-false}" = "true" ]; then
  npm run db:seed --workspace=apps/backend
fi

exec "$@"
