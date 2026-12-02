# Stops containers. Data (database, uploaded files) is kept in Docker volumes.
$ErrorActionPreference = 'Stop'; Set-Location (Resolve-Path "$PSScriptRoot\..\..")
docker compose stop
