# Database + uploaded files backup into .\backups (SHA-256 checksums alongside).
$ErrorActionPreference = 'Stop'; Set-Location (Resolve-Path "$PSScriptRoot\..\..")
New-Item -ItemType Directory -Force backups | Out-Null
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$db = "backups\tura-$stamp.dump"; $files = "backups\tura-files-$stamp.tar"
docker compose exec -T db pg_dump -U tura -d tura --format=custom --compress=9 --no-owner --no-privileges -f /tmp/b.dump; if ($LASTEXITCODE -ne 0) { exit 1 }
docker compose cp db:/tmp/b.dump $db; docker compose exec -T db rm -f /tmp/b.dump
docker compose exec -T app tar -cf /tmp/files.tar -C /data storage; docker compose cp app:/tmp/files.tar $files; docker compose exec -T app rm -f /tmp/files.tar
foreach ($f in @($db, $files)) { (Get-FileHash $f -Algorithm SHA256).Hash.ToLower() + "  " + (Split-Path $f -Leaf) | Set-Content -Encoding ascii "$f.sha256" }
Get-ChildItem backups\tura-*.dump | Sort-Object LastWriteTime -Descending | Select-Object -Skip 14 | ForEach-Object { Remove-Item $_.FullName, "$($_.FullName).sha256" -ErrorAction SilentlyContinue }
Write-Host "Резервная копия: $db, $files" -ForegroundColor Green
