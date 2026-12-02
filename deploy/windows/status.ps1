param([switch]$Wait)
Set-Location (Resolve-Path "$PSScriptRoot\..\..")
$port = (Get-Content .env -ErrorAction SilentlyContinue | Where-Object { $_ -match '^TURA_PORT=' }) -replace 'TURA_PORT=', ''; if (-not $port) { $port = 8080 }
for ($i = 0; $i -lt ($(if ($Wait) { 60 } else { 1 })); $i++) {
  try { $r = Invoke-RestMethod "http://127.0.0.1:$port/api/health" -TimeoutSec 3; Write-Host "TURA OS $($r.version): работает" -ForegroundColor Green; docker compose ps; exit 0 } catch { Start-Sleep 3 }
}
Write-Host 'Сервис не отвечает. Логи: docker compose logs app --tail 100' -ForegroundColor Yellow; docker compose ps; exit 1
