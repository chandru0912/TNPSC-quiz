<#
.SYNOPSIS
  Safe Local PostgreSQL -> Neon PostgreSQL Migration & Verification Helper.
.DESCRIPTION
  Reads local connection from backend/.env and Neon direct connection from backend/.env.production.local.
  Never prints passwords or full connection strings. Requires -ExecuteRestore explicitly before touching Neon.
#>
param(
  [switch]$BackupOnly,
  [switch]$VerifyOnly,
  [switch]$ExecuteRestore
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$BackendDir = Join-Path $RepoRoot 'backend'
$LocalEnvPath = Join-Path $BackendDir '.env'
$ProdEnvPath = Join-Path $BackendDir '.env.production.local'
$BackupDir = Join-Path $BackendDir 'backups'

function Find-PgBinary([string]$Name) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
  if ($cmd) { return $cmd }
  $pgRoots = Get-ChildItem 'C:\Program Files\PostgreSQL' -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
  foreach ($r in $pgRoots) {
    $candidate = Join-Path $r.FullName "bin\$Name.exe"
    if (Test-Path $candidate) { return $candidate }
  }
  throw "Required PostgreSQL binary '$Name' was not found on PATH or in C:\Program Files\PostgreSQL\*\bin."
}

function Parse-DotEnv([string]$Path) {
  if (-not (Test-Path $Path)) { throw "Missing env file: $Path" }
  $map = @{}
  foreach ($line in Get-Content $Path) {
    if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') {
      $map[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
    }
  }
  return $map
}

$PgDump = Find-PgBinary 'pg_dump'
$PgRestore = Find-PgBinary 'pg_restore'

$localEnv = Parse-DotEnv $LocalEnvPath
$localUrl = $localEnv['DATABASE_URL']
if (-not $localUrl) { throw "Missing DATABASE_URL in $LocalEnvPath" }
$localUri = [System.Uri]$localUrl
if ($localUri.Host -notin @('localhost', '127.0.0.1')) {
  throw "Safety guard: backend/.env DATABASE_URL must target localhost/127.0.0.1, got '$($localUri.Host)'."
}

New-Item -ItemType Directory -Force $BackupDir | Out-Null

if ($VerifyOnly) {
  Push-Location $BackendDir
  try {
    & npx tsx src/scripts/verifyNeonSync.ts
    exit $LASTEXITCODE
  } finally {
    Pop-Location
  }
}

$timestamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$dumpFile = Join-Path $BackupDir "tnpsc_study_hub_backup_$timestamp.dump"

Write-Output "Step 1: Creating verified custom-format pg_dump of local database '$($localUri.AbsolutePath.TrimStart('/'))'..."
& $PgDump --format=custom --no-owner --no-acl --file=$dumpFile --dbname=$localUrl
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $dumpFile)) {
  throw "pg_dump failed with exit code $LASTEXITCODE"
}

$tocLines = & $PgRestore --list $dumpFile
if ($LASTEXITCODE -ne 0) { throw "pg_restore --list verification failed" }
$tocCount = ($tocLines | Where-Object { $_ -notmatch '^\s*;' -and $_ -match '\S' }).Count
$fileSize = (Get-Item $dumpFile).Length
Write-Output "Backup verified: $dumpFile ($fileSize bytes, $tocCount TOC entries)"

if ($BackupOnly -or -not $ExecuteRestore) {
  Write-Output "Dry-run / backup complete. Re-run with -ExecuteRestore to restore into Neon (direct URL) and verify row counts."
  exit 0
}

$prodEnv = Parse-DotEnv $ProdEnvPath
$neonDirectUrl = $prodEnv['DIRECT_URL']
if (-not $neonDirectUrl) { $neonDirectUrl = $prodEnv['DATABASE_URL'] }
if (-not $neonDirectUrl) {
  if ($prodEnv['PGHOST'] -and $prodEnv['PGUSER'] -and $prodEnv['PGPASSWORD'] -and $prodEnv['PGDATABASE']) {
    $u = [System.Uri]::EscapeDataString($prodEnv['PGUSER'])
    $p = [System.Uri]::EscapeDataString($prodEnv['PGPASSWORD'])
    $port = if ($prodEnv['PGPORT']) { $prodEnv['PGPORT'] } else { '5432' }
    $neonDirectUrl = "postgresql://${u}:${p}@$($prodEnv['PGHOST']):${port}/$($prodEnv['PGDATABASE'])?sslmode=require"
  }
}
if (-not $neonDirectUrl) {
  throw "Missing DIRECT_URL / DATABASE_URL / PG* credentials in $ProdEnvPath"
}

$neonUri = [System.Uri]$neonDirectUrl
if ($neonUri.Host -in @('localhost', '127.0.0.1')) {
  throw "Safety guard: Refusing to restore into localhost."
}
if ($neonUri.Host -match '-pooler\.') {
  throw "Safety guard: pg_restore requires Neon's direct (non-pooler) endpoint in DIRECT_URL, got '$($neonUri.Host)'."
}

Write-Output "Step 2: Restoring backup to Neon direct host '***$($neonUri.Host.Substring([Math]::Max(0, $neonUri.Host.IndexOf('.'))))'..."
& $PgRestore --clean --if-exists --no-owner --no-acl --single-transaction --dbname=$neonDirectUrl $dumpFile
if ($LASTEXITCODE -ne 0) {
  Write-Warning "pg_restore exited with $LASTEXITCODE (inspect warnings above before trusting counts)."
}

Write-Output "Step 3: Verifying extensions, tables, and exact row counts..."
Push-Location $BackendDir
try {
  & npx tsx src/scripts/verifyNeonSync.ts
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
