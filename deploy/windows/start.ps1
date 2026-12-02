$ErrorActionPreference = 'Stop'; Set-Location (Resolve-Path "$PSScriptRoot\..\..")
docker compose up -d; & "$PSScriptRoot\status.ps1" -Wait; Write-Host 'http://127.0.0.1:8080'
