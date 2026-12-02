# Restores a dump into the stand. DESTRUCTIVE for the stand's current data: requires typing the confirmation phrase.
# Usage: deploy\windows\restore.ps1 -File backups\tura-YYYYMMDDTHHMMSSZ.dump [-Files backups\tura-files-....tar]
param([Parameter(Mandatory = $true)][string]$File, [string]$Files)
$ErrorActionPreference = 'Stop'; Set-Location (Resolve-Path "$PSScriptRoot\..\..")
$expected = (Get-Content "$File.sha256").Split(' ')[0]; $actual = (Get-FileHash $File -Algorithm SHA256).Hash.ToLower()
if ($expected -ne $actual) { Write-Host 'Контрольная сумма не совпадает — восстановление остановлено.' -ForegroundColor Red; exit 1 }
$c = Read-Host 'Текущие данные стенда будут заменены. Введите ВОССТАНОВИТЬ для продолжения'
if ($c -ne 'ВОССТАНОВИТЬ') { Write-Host 'Отменено.'; exit 1 }
& "$PSScriptRoot\backup.ps1"   # safety copy of the current state first
docker compose stop app
docker compose cp $File db:/tmp/r.dump
docker compose exec -T db psql -U tura -d postgres -c "drop database if exists tura_restore_tmp" -c "create database tura_restore_tmp"
docker compose exec -T db pg_restore -U tura -d tura_restore_tmp --no-owner --no-privileges --exit-on-error /tmp/r.dump; if ($LASTEXITCODE -ne 0) { Write-Host 'Ошибка восстановления; текущая база не тронута.' -ForegroundColor Red; docker compose start app; exit 1 }
docker compose exec -T db psql -U tura -d postgres -c "drop database tura" -c "alter database tura_restore_tmp rename to tura"
if ($Files) { docker compose cp $Files app:/tmp/files.tar; docker compose start app; docker compose exec -T app sh -c "rm -rf /data/storage/* && tar -xf /tmp/files.tar -C /data && rm /tmp/files.tar" } else { docker compose start app }
& "$PSScriptRoot\status.ps1" -Wait
