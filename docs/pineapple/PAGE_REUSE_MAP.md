# 菠萝前端页面与开源源码映射

## 固定来源

| 项目                  | 版本            | Commit                                     | 本地参考                        |
| --------------------- | --------------- | ------------------------------------------ | ------------------------------- |
| satnaing/shadcn-admin | v1.1.0          | `fd9b76167268fe9d81c139c765d8ec99f48b7dac` | `D:\AAA\_templates\satnaing`    |
| shadcn/ui             | Tailwind 3 兼容 | 以工程已有 21 个原语为准                   | `apps/webapp/app/components/ui` |

模板核验：`package.json` 为 1.1.0，Tailwind 3.4.16，React Router / TanStack Router 示例，未直接升级当前技术栈。

## 页面映射

| 菠萝页面      | 来源源码                                                               | 移植方式                                         | 当前状态                 |
| ------------- | ---------------------------------------------------------------------- | ------------------------------------------------ | ------------------------ |
| 后台布局      | `src/components/layout/*`、`src/components/ui/sidebar.tsx`             | 已移植 Sidebar 及布局结构                        | 部分完成                 |
| 设备列表      | `src/features/tasks/index.tsx` + `components/data-table*`              | 计划移植完整表格/工具栏/分页结构，列改为设备字段 | 未开始                   |
| 新增/编辑设备 | `src/features/tasks/components/tasks-mutate-drawer.tsx` + 设置表单结构 | 结构复用，接入 Shelf action                      | 未开始                   |
| 设备详情      | 模板详情/设置卡片结构 + Shelf 专业组件                                 | 页面结构移植，保留资产数据组件                   | 未开始                   |
| 团队成员      | `src/features/users/index.tsx` + `components/*`                        | 完整列表/操作结构移植                            | 未开始                   |
| 个人信息      | `src/features/settings/account/*` + `profile/*`                        | 卡片/表单结构移植                                | 未开始                   |
| 邀请成员      | `src/features/users/components/*` + Dialog                             | 复用 Dialog/表单结构                             | 未开始                   |
| 登录/注册     | `src/features/auth/*`                                                  | 认证外壳已移植，内部表单待统一                   | 部分完成                 |
| 403/404/500   | 模板错误页 + 现有 ErrorContent                                         | 结构复用                                         | 404 已做，403/500 待统一 |
| 预约列表      | tasks 表格结构                                                         | 列/操作替换为预约                                | 未开始                   |
| 预约详情      | 设置详情/卡片结构 + Shelf 业务组件                                     | 结构复用，保留状态机与操作                       | 未开始                   |
| 预约日历      | FullCalendar（Shelf 专业组件）                                         | 保留，移除旧外壳                                 | 部分完成                 |
| 报表          | 模板 Dashboard 卡片/图表 + Shelf 查询                                  | 卡片/表格结构复用                                | 部分完成                 |
| 设置页        | `src/features/settings/*`                                              | 结构复用                                         | 部分中文                 |

## 试点验收顺序

1. 设备列表
2. 新增/编辑设备
3. 设备详情
4. 团队成员
5. 个人信息

每个试点必须记录：来源路径、目标路径、保留结构、删除示例、业务适配、首次渲染中文验证。

## 当前阻碍

- 运行时 `legacy-i18n.ts` 仍在，需随页面迁移逐页移除。
- 完整表格页依赖 `@tanstack/react-table`，需先核验与 Tailwind 3 / React 19 的兼容性并固定版本。
- 二维码入口尚未统一隐藏。
