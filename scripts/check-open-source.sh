#!/bin/sh
# powerbox cloud lives in its own private repository. Fails when its files, or
# a database dump, are anywhere in this branch's history: a file removed in a
# later commit can still be read in the earlier one.
set -eu
found=$(git log --format= --name-only --diff-filter=AR -m HEAD -- \
  apps/cloud packages/cloud-edition packages/cloud-mail apps/mx-gateway \
  docs/strategy.md 'docs/wave*-plan.md' \
  '*.sql' ':(exclude)*/migrations/*.sql' ':(exclude)*/scripts/sql/*.sql' | sort -u)
if [ -n "$found" ]; then
  echo "These files don't belong in the open source repository:"
  echo "$found"
  exit 1
fi
echo "Only open source files in this branch's history."
