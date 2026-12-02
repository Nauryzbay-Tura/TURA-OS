# Fills the running stand with an extended SYNTHETIC demo story (patients, reports, finance, partners). Run once after install.
$ErrorActionPreference = 'Stop'; Set-Location (Resolve-Path "$PSScriptRoot\..\..")
docker compose cp scripts/demo-scenario.ts app:/tmp/demo.ts
docker compose exec -T -e BASE=http://127.0.0.1:8080 app node --experimental-strip-types /tmp/demo.ts
