# TURA OS test stand — one-command install on Windows 10/11 (Docker Desktop with WSL2 required).
# Usage (PowerShell, from repo root):  powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
# Synthetic demo data only. The stand listens on 127.0.0.1 — not reachable from the network or the Internet.
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path "$PSScriptRoot\..\..")
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Write-Host 'Docker Desktop не найден. Установите: https://www.docker.com/products/docker-desktop/ (WSL2), перезапустите ПК и повторите.' -ForegroundColor Red; exit 1 }
docker info *> $null; if ($LASTEXITCODE -ne 0) { Write-Host 'Docker Desktop не запущен. Запустите его и повторите.' -ForegroundColor Red; exit 1 }
if (-not (Test-Path .env)) {
  $bytes = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secret = -join ($bytes | ForEach-Object { $_.ToString('x2') })
  $dbb = New-Object byte[] 18; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($dbb)
  $dbpw = -join ($dbb | ForEach-Object { $_.ToString('x2') })
  @("TURA_SECRET_KEY=$secret", "TURA_DB_PASSWORD=$dbpw", 'TURA_PORT=8080', 'TURA_DEMO_SEED=true', 'PUBLIC_BASE_URL=http://127.0.0.1:8080', 'COOKIE_SECURE=false', 'LOGIN_RATE_LIMIT=10') | Set-Content -Encoding ascii .env
  Write-Host 'Создан .env со случайными ключами (не передавайте его никому).'
}
docker compose up -d --build; if ($LASTEXITCODE -ne 0) { exit 1 }
& "$PSScriptRoot\status.ps1" -Wait
Write-Host ''
Write-Host 'Готово: http://127.0.0.1:8080' -ForegroundColor Green
Write-Host 'Демо-доступ (пароль tura-demo-2026): owner@tura.test, doctor@tura.test, manager@tura.test, finance@tura.test, instructor1@tura.test, family@tura.test (после demo-сценария), neurologist@partner.test'
