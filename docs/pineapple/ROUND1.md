# 菠萝 第一轮前端实施记录

## 任务编号

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| P0-01 | 基线核验、开发分支 `feat/pineapple-admin` | 完成 |
| P1-01 | 中文后台外壳（侧边栏、顶栏、面包屑、工作空间/用户菜单） | 完成 |
| P1-02 | 中文总览仪表盘（真实 KPI/预约/状态分布） | 完成 |
| P1-03 | 角色菜单分级（Owner/Admin/Manager/Base） | 完成（菜单层，服务端权限仍为准） |
| P2-01 | 设备列表（真实 loader、搜索、状态筛选、分页） | 完成 |
| P2-02 | 设备分类（列表、搜索、分页、编辑入口） | 完成 |
| P2-03 | 存放位置（列表、搜索、分页、编辑入口） | 完成 |
| P3-01 | 预约列表（真实 loader、状态筛选、搜索、分页） | 完成 |
| P3-02 | 预约详情/审核/取消/日历 | 未重建，沿用 Shelf 原页面（在新外壳内） |
| P4-01 | 扫码借出/归还/部分借还 | 沿用 Shelf 原页面（在新外壳内） |
| P5-01 | 团队成员/角色管理 | 沿用 Shelf 原页面（在新外壳内，标题已中文化） |
| P6-01 | 生产构建与运行（Windows） | 完成（cross-env 修复） |
| P6-02 | 生产模式页面验证（总览/设备/分类/位置/预约） | 完成 |

## 本轮实际改动

- 新增 `apps/webapp/app/components/ui/*`：从 shadcn-admin v1.1.0 移植的 21 个 Tailwind 3 兼容原子组件。
- 新增 `apps/webapp/app/components/pineapple/*`：角色模型、导航、外壳、页面通用组件。
- 重写 `_layout+/_layout.tsx` 外壳挂载（loader/action 未改）。
- 重写 `_layout+/home.tsx` 的默认组件（loader 未改）。
- 重写 `assets._index.tsx`、`categories.tsx`、`locations._index.tsx`、`bookings._index.tsx` 的默认组件（loader/action 未改）。
- `layout/header/index.tsx` 增加旧页面标题中文映射。
- `tailwind.config.ts` / `global.css` 增加 shadcn 语义色 token（Tailwind 3 桥接）。
- `apps/webapp/package.json`：新增 8 个 UI 依赖；build/start 改用已安装的 `cross-env`，修复 Windows 下 POSIX 环境变量语法失败。

## 未完成事项（第二轮输入）

1. 预约详情、预约新建、审核、取消、日历仍为 Shelf 英文原页面（功能可用，视觉未统一）。
2. 扫码借出/归还、部分借还仍为英文原页面。
3. 团队成员列表、邀请弹窗仍为英文原页面。
4. 设备新增/编辑、图片管理、二维码页面仍为英文原页面。
5. 统计报表、操作历史未重建。
6. 四种角色的实际登录测试仅覆盖 Owner 与 Base；Admin/Manager 仅验证菜单过滤函数。
7. 登录/注册页仍为英文。
8. 全量 `tsc -b` 受 TS 6.0.3 + Prisma 生成类型 “Excessive stack depth” 影响（多处，非本次改动引入）；`react-router build` 可正常产出。
