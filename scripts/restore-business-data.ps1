#requires -Version 5.1
<#
.SYNOPSIS
    恢复 Shelf 业务数据快照到本机 PostgreSQL/Supabase 数据库。

.DESCRIPTION
    业务数据快照位于 backups/business-data/shelf-business-data.sql。
    恢复会删除并重建目标数据库的 public schema，请只在待恢复/全新的数据库上执行。
    脚本会优先使用映射 54322 端口的 Supabase 数据库容器执行 psql；
    如果找不到容器，则尝试使用本机 PATH 中的 psql 和 .env 的 DATABASE_URL。

.PARAMETER Container
    指定 Docker 数据库容器名。默认自动查找映射 54322->5432 的容器。

.PARAMETER Database
    Docker 容器内的 PostgreSQL 数据库名，默认 postgres。

.PARAMETER User
    Docker 容器内的 PostgreSQL 用户名，默认 postgres。

.PARAMETER File
    要恢复的 SQL 文件，默认使用本快照。

.PARAMETER Force
    跳过输入 RESTORE 的确认提示。
#>
[CmdletBinding()]
param(
    [string]$Container,
    [string]$Database = "postgres",
    [string]$User = "postgres",
    [string]$File,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
if (-not $File) {
    $File = Join-Path $PSScriptRoot "..\backups\business-data\shelf-business-data.sql"
}
$File = [System.IO.Path]::GetFullPath($File)
if (-not (Test-Path -LiteralPath $File -PathType Leaf)) {
    throw "找不到恢复文件：$File"
}

if (-not $Force) {
    Write-Host ""
    Write-Host "警告：恢复会删除并重建目标数据库的 public schema！" -ForegroundColor Yellow
    Write-Host "目标数据库：$Database（容器：$Container 或自动查找）"
    Write-Host "恢复文件：$File"
    $answer = Read-Host "确认继续请输入 RESTORE"
    if ($answer -ne "RESTORE") {
        throw "已取消恢复。"
    }
}

$docker = Get-Command docker -ErrorAction SilentlyContinue
if (-not $Container -and $docker) {
    try {
        $rows = & docker ps --format "{{.Names}}|{{.Ports}}" 2>$null
        if ($LASTEXITCODE -eq 0) {
            $candidate = $rows | Where-Object {
                $_ -match '[:.]54322->5432/tcp'
            } | Select-Object -First 1
            if ($candidate) {
                $Container = ($candidate -split '\|', 2)[0]
            }
        }
    } catch {
        # Docker daemon may not be reachable; fall through to local psql.
    }
}

if ($Container) {
    $containerFile = "/tmp/shelf-business-data-restore.sql"
    Write-Host "正在通过 Docker 容器 $Container 恢复业务数据..."
    & docker cp -- $File "${Container}:$containerFile"
    if ($LASTEXITCODE -ne 0) {
        throw "复制恢复文件到容器失败。"
    }

    try {
        & docker exec $Container psql -X -U $User -d $Database -v ON_ERROR_STOP=1 -f $containerFile
        if ($LASTEXITCODE -ne 0) {
            throw "业务数据恢复失败，psql 退出码：$LASTEXITCODE"
        }

        $tableCount = & docker exec $Container psql -X -U $User -d $Database -Atc 'select count(*) from pg_tables where schemaname = ''public'';'
        if ($LASTEXITCODE -ne 0) {
            throw "恢复后的数据校验查询失败。"
        }
        $migrationCount = & docker exec $Container psql -X -U $User -d $Database -Atc 'select count(*) from public._prisma_migrations;'
        if ($LASTEXITCODE -ne 0) {
            throw "恢复后的迁移记录校验查询失败。"
        }
        Write-Host "恢复完成，public 表数量：$tableCount，Prisma 迁移记录：$migrationCount"
    } finally {
        & docker exec $Container rm -f $containerFile | Out-Null
    }
    exit 0
}

$psql = Get-Command psql -ErrorAction SilentlyContinue
if (-not $psql) {
    throw "找不到可用的 Docker 数据库容器，也找不到本机 psql。请确认本地 Supabase 已启动，或传入 -Container。"
}

$databaseUrl = $env:DATABASE_URL
if (-not $databaseUrl) {
    $envFile = Join-Path (Split-Path $PSScriptRoot -Parent) ".env"
    if (Test-Path -LiteralPath $envFile) {
        $databaseUrl = (Get-Content -LiteralPath $envFile | Where-Object {
            $_ -match '^\s*DATABASE_URL\s*='
        } | Select-Object -First 1)
        if ($databaseUrl) {
            $databaseUrl = ($databaseUrl -replace '^\s*DATABASE_URL\s*=\s*', '').Trim().Trim('"').Trim("'")
        }
    }
}
if (-not $databaseUrl) {
    throw "未设置 DATABASE_URL，且项目根目录 .env 中也没有 DATABASE_URL。"
}

Write-Host "正在通过本机 psql 恢复业务数据..."
& psql -X $databaseUrl -v ON_ERROR_STOP=1 -f $File
if ($LASTEXITCODE -ne 0) {
    throw "业务数据恢复失败，psql 退出码：$LASTEXITCODE"
}
Write-Host "恢复完成。"
