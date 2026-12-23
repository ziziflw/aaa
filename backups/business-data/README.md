# Shelf 业务数据快照

本目录保存一份可随仓库带到另一台电脑恢复的业务数据快照。

## 快照

- 文件：`backups/business-data/shelf-business-data.sql`
- 快照日期：2026-12-23
- 范围：`public` schema 下的业务数据及结构
- 包含：74 张表（73 张业务表 + `_prisma_migrations`）、8 个按组织创建的序列、函数、触发器、RLS 策略和索引
- 不包含：`auth` schema、登录账号/密码、`storage` schema 及 Storage 文件、`extensions` schema

> 注意：恢复会 **删除并重建目标数据库的 `public` schema**。请先停止 Web 服务，并只在待恢复数据库或可丢弃的本地数据库上执行。

## 另一台电脑恢复

前置条件：

1. 已克隆本仓库并安装依赖（`pnpm install`）。
2. 本机 PostgreSQL/Supabase 已启动，`.env` 的 `DATABASE_URL` 指向待恢复数据库（本地默认端口 54322）。
3. 目标可以是空数据库，不需要先执行 Prisma migrations；快照中已包含表结构及迁移记录。

### 方式一：自动脚本（Windows / PowerShell）

在仓库根目录执行：

```powershell
pwsh ./scripts/restore-business-data.ps1
```

脚本会自动查找映射 `54322->5432` 的 Docker 数据库容器，并通过容器内 `psql` 执行恢复。确认恢复需要输入 `RESTORE`；无人值守时可加 `-Force`。

如果容器名或数据库名不同：

```powershell
pwsh ./scripts/restore-business-data.ps1 -Container <数据库容器名> -Database <数据库名> -Force
```

如果本机没有 Docker/匹配的容器，但 `psql` 在 PATH 中，脚本会使用 `.env` 或环境变量 `DATABASE_URL` 连接本机数据库。

### 方式二：手动 psql

```powershell
psql "$env:DATABASE_URL" -v ON_ERROR_STOP=1 -f backups/business-data/shelf-business-data.sql
```

或在容器内执行（需要先把 SQL 文件复制进容器）。

恢复完成后启动项目：

```powershell
pnpm webapp:start
```

## 已验证

已在干净的本地临时数据库中验证恢复：

- 74 张表的行数与源库一致
- 8 个组织序列、16 个触发器、73 张启用 RLS 的表均恢复
- `prisma migrate status` 显示 `Database schema is up to date!`（316 migrations）

关键行数：

| 表                   | 行数 |
| -------------------- | ---: |
| `Organization`       |    6 |
| `User`               |   68 |
| `TeamMember`         |   82 |
| `Asset`              |  485 |
| `AssetLocation`      |  485 |
| `Location`           |   24 |
| `Booking`            |  552 |
| `AuditSession`       |   24 |
| `ActivityEvent`      | 4409 |
| `Scan`               |  921 |
| `_prisma_migrations` |  316 |

## 登录说明

本次按“业务数据”范围导出，**没有包含 Supabase Auth 的 `auth.users` 及登录密码**。  
恢复后业务数据（组织、设备、位置、预约等）可见，但另一台电脑要使用原账号登录，需要另外创建/迁移 Supabase Auth 用户，或之后单独做完整 Auth 迁移。
