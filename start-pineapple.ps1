#requires -Version 5.1
<#
.SYNOPSIS
    一键启动菠萝（Shelf）Web 服务。

.DESCRIPTION
    1. 加载本机环境变量（如果存在 _tools\env-app.ps1）。
    2. 启动 Docker / 本地 Supabase 并等待数据库健康。
    3. 需要时执行生产构建。
    4. 在后台启动 Web 服务并等待 3000 端口就绪。
    5. 自动打开登录页。

.PARAMETER Build
    强制重新构建 Web 后再启动。

.PARAMETER Restart
    如果 Web 已在运行，先停止再重新启动。

.PARAMETER Dev
    使用开发模式启动（pnpm webapp:dev），需要手动刷新页面。

.PARAMETER NoOpen
    启动后不自动打开浏览器。

.PARAMETER SkipDocker
    跳过 Docker / Supabase 检查，适用于数据库在别处的场景。

.EXAMPLE
    .\start-pineapple.ps1

.EXAMPLE
    .\start-pineapple.ps1 -Restart

.EXAMPLE
    .\start-pineapple.ps1 -Build
#>
[CmdletBinding()]
param(
    [switch]$Build,
    [switch]$Restart,
    [switch]$Dev,
    [switch]$NoOpen,
    [switch]$SkipDocker
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$url = "http://127.0.0.1:3000/login"
$dockerContainer = "supabase_db_shelf-supabase-local"

function Write-Step {
    param([string]$Message)
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Write-Info {
    param([string]$Message)
    Write-Host "    $Message"
}

function Test-Port {
    param([int]$Port)
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $async = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne(800, $false)) {
            $client.Close()
            return $false
        }
        $client.EndConnect($async)
        $client.Close()
        return $true
    } catch {
        return $false
    }
}

function Test-Http {
    try {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
        return ($response.StatusCode -eq 200)
    } catch {
        return $false
    }
}

function Stop-WebApp {
    $connections = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
    if (-not $connections) {
        return
    }
    $connections | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {
        Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 2
}

function Test-Docker {
    cmd.exe /c "docker info >nul 2>&1" | Out-Null
    return ($LASTEXITCODE -eq 0)
}

function Start-DockerIfNeeded {
    if (Test-Docker) {
        return $true
    }

    $dockerDesktop = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
    if (Test-Path $dockerDesktop) {
        Write-Info "正在启动 Docker Desktop..."
        Start-Process $dockerDesktop
    } else {
        Write-Host "    未找到 Docker Desktop，跳过自动启动。" -ForegroundColor Yellow
        return $false
    }

    for ($i = 0; $i -lt 60; $i++) {
        if (Test-Port 2375) {
            $env:DOCKER_HOST = "tcp://127.0.0.1:2375"
        }
        if (Test-Docker) {
            return $true
        }
        Start-Sleep -Seconds 3
    }

    Write-Host "    Docker 启动超时。" -ForegroundColor Yellow
    return $false
}

function Start-SupabaseIfNeeded {
    $ErrorActionPreference = "Continue"
    $containers = @(docker ps -a --format "{{.Names}}" 2>$null | Where-Object { $_ -like "*shelf-supabase-local*" })
    if ($containers.Count -eq 0) {
        Write-Host "    未找到本地 Supabase 容器，跳过自动启动。" -ForegroundColor Yellow
        Write-Host "    如果登录失败，请先按交接文档启动 Supabase。" -ForegroundColor Yellow
        return $false
    }

    $running = @(docker ps --format "{{.Names}}" 2>$null)
    $stopped = @($containers | Where-Object { $running -notcontains $_ })
    if ($stopped.Count -gt 0) {
        Write-Info "正在启动本地 Supabase 容器..."
        docker start $stopped *> $null
    }

    for ($i = 0; $i -lt 60; $i++) {
        $health = docker inspect --format "{{.State.Health.Status}}" $dockerContainer 2>$null
        if ($health -eq "healthy") {
            return $true
        }
        Start-Sleep -Seconds 2
    }

    Write-Host "    本地数据库未在预期时间内就绪，Web 仍会启动，但登录可能失败。" -ForegroundColor Yellow
    return $false
}

try {
    Set-Location $root
    Write-Host "菠萝共享设备预约与借还 - 快捷启动" -ForegroundColor Green
    Write-Host "项目目录: $root"

    # 本机可选环境脚本；换机后没有该文件时回退到系统 PATH。
    $helper = Join-Path (Split-Path $root -Parent) "_tools\env-app.ps1"
    if (Test-Path $helper) {
        Write-Step "加载运行环境"
        . $helper
    } elseif (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
        Write-Host "未找到 pnpm。请先安装 Node.js 24 与 pnpm。" -ForegroundColor Red
        exit 1
    }

    if (-not (Test-Path (Join-Path $root ".env"))) {
        Write-Host "缺少根目录 .env。请先从交接包恢复环境变量。" -ForegroundColor Red
        exit 1
    }

    if (-not $SkipDocker) {
        Write-Step "检查 Docker 与本地数据库"
        if (Test-Port 2375) {
            $env:DOCKER_HOST = "tcp://127.0.0.1:2375"
        }
        if (Start-DockerIfNeeded) {
            Start-SupabaseIfNeeded | Out-Null
        } else {
            Write-Host "    Docker 不可用，继续启动 Web（可能需要远程数据库）。" -ForegroundColor Yellow
        }
    }

    $isRunning = Test-Port 3000
    if ($isRunning -and -not ($Build -or $Restart)) {
        Write-Step "服务已在运行"
        Write-Host "    $url" -ForegroundColor Green
        if (-not $NoOpen) {
            Start-Process $url
        }
        exit 0
    }

    if ($isRunning) {
        Write-Step "停止现有服务"
        Stop-WebApp
    }

    $buildEntry = Join-Path $root "apps\webapp\build\server\index.js"
    $needsBuild = (-not $Dev) -and ($Build -or -not (Test-Path $buildEntry))
    if ($needsBuild) {
        Write-Step "构建最新版本"
        & pnpm turbo build --filter=@shelf/webapp --force
        if ($LASTEXITCODE -ne 0) {
            Write-Host "构建失败，请查看上方输出。" -ForegroundColor Red
            exit 1
        }
    }

    Write-Step "启动 Web 服务"
    $log = Join-Path ([System.IO.Path]::GetTempPath()) "pineapple-webapp.log"
    $command = if ($Dev) { "pnpm webapp:dev" } else { "pnpm webapp:start" }
    $escapedRoot = $root.Replace("'", "''")
    $escapedLog = $log.Replace("'", "''")
    $shellCommand = "Set-Location '$escapedRoot'; $command *> '$escapedLog'"

    Start-Process -FilePath "powershell.exe" `
        -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", $shellCommand) `
        -WindowStyle Hidden

    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        if (Test-Http) {
            $ready = $true
            break
        }
        Start-Sleep -Seconds 2
    }

    if (-not $ready) {
        Write-Host "Web 服务没有在预期时间内就绪。" -ForegroundColor Red
        Write-Host "日志: $log"
        if (Test-Path $log) {
            Write-Host "--- 最近的日志 ---" -ForegroundColor Yellow
            Get-Content $log -Tail 20
        }
        exit 1
    }

    Write-Host ""
    Write-Host "启动成功" -ForegroundColor Green
    Write-Host "  登录地址: $url"
    Write-Host "  环境: $(if ($Dev) { '开发模式' } else { '生产构建' })"
    Write-Host "  日志文件: $log"
    Write-Host ""

    if (-not $NoOpen) {
        Start-Process $url
    }
    exit 0
} catch {
    Write-Host ""
    Write-Host "启动失败: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
