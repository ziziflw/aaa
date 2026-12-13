# 菠萝前端交接说明（换机用）

快照时间：2026-12-13  
GitHub：https://github.com/ziziflw/aaa  
分支：`refactor/pineapple-frontend`  
功能提交：`5357116`  
工作区状态：前端中文化与修复改动已提交并推送

## 从 GitHub 恢复（推荐）

```powershell
git clone git@github.com:ziziflw/aaa.git
cd aaa
git checkout refactor/pineapple-frontend
```

如果新机器没有配置 SSH key，使用 HTTPS：

```powershell
git clone https://github.com/ziziflw/aaa.git
cd aaa
git checkout refactor/pineapple-frontend
```

代码拉取后，仍需按下方步骤准备 `.env`、启动 Supabase、恢复数据库。

## 包内内容

- `shelf/`：完整工作区源码（含 `.git`、`.env`，不含 `node_modules`、`build`、`.turbo`）
- `shelf-database.dump`：本地 Supabase PostgreSQL 自定义格式备份
- `README.md`：本说明

> 这个包包含本地环境变量和数据库数据，只用于你自己的换机迁移，不要上传到公开仓库或发给他人。

## 新机器准备

需要：

- Windows PowerShell
- Node.js 24
- pnpm
- Docker Desktop
- 本地 Supabase 容器（与当前机器相同的 `shelf-supabase-local` 配置）

如果新机器没有现成的本地 Supabase 项目，先按原仓库的本地开发文档启动 Supabase，并确保：

```text
数据库容器：supabase_db_shelf-supabase-local
API 端口：54321
数据库端口：54322
```

## 恢复步骤

### 1. 解压源码

把 `shelf/` 放到新机器的工作目录，例如：

```text
D:\AAA\shelf
```

### 2. 恢复环境变量

确认仓库根目录存在 `.env`。包内已带一份，路径：

```text
shelf/.env
```

如新机器路径或 Supabase 端口不同，修改：

```env
DATABASE_URL=
DIRECT_URL=
SUPABASE_URL=
SUPABASE_ANON_PUBLIC=
SESSION_SECRET=
VITE_ENABLE_QR="true"
```

### 3. 启动 Docker 与 Supabase

启动 Docker Desktop，等待本地 Supabase 容器全部健康：

```powershell
$env:DOCKER_HOST='tcp://127.0.0.1:2375'
docker ps --format "{{.Names}} {{.Status}}"
```

确认 `supabase_db_shelf-supabase-local` 为 `healthy`。

### 4. 恢复数据库

把备份复制进数据库容器再恢复：

```powershell
docker cp D:\AAA\pineapple-handoff\shelf-database.dump supabase_db_shelf-supabase-local:/tmp/shelf.database.dump
docker exec supabase_db_shelf-supabase-local pg_restore -U postgres -d postgres --clean --if-exists --no-owner --no-acl /tmp/shelf.database.dump
```

如果数据库是全新的空库，可以去掉 `--clean --if-exists`。

### 5. 安装依赖并构建

```powershell
cd D:\AAA\shelf
Invoke-Expression (Get-Content D:\AAA\_tools\env-app.ps1 -Raw)
pnpm install
pnpm db:generate
pnpm turbo build --filter=@shelf/webapp --force
```

### 6. 启动

```powershell
pnpm webapp:start
```

访问：

```text
http://127.0.0.1:3000/login
```

## 测试账号

| 角色 | 邮箱 | 密码 |
|---|---|---|
| Owner | `owner.1795660961096@shelf.local` | `ShelfTest123!` |
| Admin | `admin.pineapple@shelf.local` | `AdminTest123!` |
| Manager | `manager.pineapple@shelf.local` | `ManagerTest123!` |
| Base | `member.1795662350891@shelf.local` | `MemberTest123!` |

登录后选择最后一个 **Shared Equipment Lab** 团队工作空间。

## 当前验证状态

已完成：

- TypeScript：`tsc -b --force` 通过
- 生产构建：`pnpm turbo build --filter=@shelf/webapp --force` 通过
- 四角色冒烟：Owner / Admin / Manager / Base 登录及主要页面通过
- 扫码借还：`/scanner`、二维码跳转、扫码借出/归还流程通过
- 数量跟踪表单、未保存提示、批量删除、SCIM、权限文案已完成中文化
- 完整 Vitest：`15402 passed / 29 failed / 65 skipped`

剩余 29 项失败集中在：

- 旧英文断言（邮件、报表导出）
- 部分边缘测试的文案/夹具
- 推送超时等非 UI 边缘用例

它们不影响当前登录、设备、预约、扫码借还、盘点、设置等主流程。后续如要求全绿，需要继续逐项更新这些旧测试断言。

## 常用命令

```powershell
# 开发模式
pnpm webapp:dev

# 生产构建
pnpm turbo build --filter=@shelf/webapp --force

# 生产启动
pnpm webapp:start

# 只跑扫码/预约相关测试
pnpm --filter @shelf/webapp exec vitest run app/components/scanner app/components/booking
```

## 备注

- 二维码开关：根目录 `.env` 中 `VITE_ENABLE_QR="true"`
- 修改 `.env` 后必须重新构建
- 代码已在 GitHub 分支 `refactor/pineapple-frontend`；换机时优先 clone，不要用旧压缩包覆盖新提交
- 本地数据库快照包含测试工作空间、设备、预约、账号与角色数据
