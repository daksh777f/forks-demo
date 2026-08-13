git checkout fork/postgres-lock
npm test

git checkout fork/redis-setnx
npm test

git checkout fork/inprocess-mutex
npm test

git checkout final/reconciled
npm test