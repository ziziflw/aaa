# 菠萝（Shelf）团队账号与角色说明

> 本文件由系统根据当前本地数据库生成，适用于本地演示和质量验收。

- 登录地址：<http://127.0.0.1:3000/login>
- 默认工作空间：星海影像工作室
- 生成时间：2026-12-17
- 当前团队数：4
- 每个团队成员数：20（全部为注册成员）

## 一、角色体系

| 角色代码 | 角色名称 | 说明 |
|---|---|---|
| `OWNER` | 工作空间所有者 | 拥有管理员的全部权限，另外负责账单、插件和工作空间所有权。 |
| `ADMIN` | 工作空间管理员 | 管理整个工作空间：设备、预约、保管、盘点、设置和团队。 |
| `MANAGER` | 设备管理员 | 管理所有人的预约、保管和盘点；仅在工作空间所有者允许时添加/编辑设备和套件；不能删除设备或套件，不能修改工作空间设置或注册团队成员。 |
| `SELF_SERVICE` | 自助用户 | 自行预约、借出和归还设备；默认只看到自己的预约与保管。 |
| `BASE` | 普通用户 | 通过预约申请设备，由管理员或设备管理员借出；默认只看到自己的预约。 |

> 角色代码使用系统 `OrganizationRoles` 枚举值（大写）；界面显示中文角色名。
> 当前 4 个团队的 `managersCanEditAssets` 已开启，因此设备管理员可以添加/编辑设备和套件、更新位置和关联编码；仍不能删除设备/套件，也不能修改设置或注册团队成员。

## 二、核心登录账号（四个团队共有）

以下 4 个账号同时属于全部 4 个团队，角色在每个团队中保持一致：

| 姓名 | 邮箱 | 密码 | 角色代码 |
|---|---|---|---|
| 吴 六 | `owner.1795660961096@shelf.local` | `ShelfTest123!` | `OWNER` |
| 陈 志远 | `admin.pineapple@shelf.local` | `AdminTest123!` | `ADMIN` |
| 李 娜 | `manager.pineapple@shelf.local` | `ManagerTest123!` | `MANAGER` |
| 王 强 | `member.1795662350891@shelf.local` | `MemberTest123!` | `BASE` |

## 三、各团队成员账号

以下表格包含每个团队的全部 20 名注册成员。“核心账号”是上面的 4 个账号；“团队账号”是为该团队单独创建的 16 个账号。

### 星海影像工作室（20 人）

角色分布：OWNER 1 / ADMIN 3 / MANAGER 4 / SELF_SERVICE 3 / BASE 9

| 姓名 | 邮箱 | 角色代码 | 账号类型 | 密码 |
|---|---|---|---|---|
| 吴 六 | `owner.1795660961096@shelf.local` | `OWNER` | 核心账号 | `ShelfTest123!` |
| 陈 志远 | `admin.pineapple@shelf.local` | `ADMIN` | 核心账号 | `AdminTest123!` |
| 赵 磊 | `xh.member01@shelf.local` | `ADMIN` | 团队账号 | `MemberTest123!` |
| 陈 静 | `xh.member02@shelf.local` | `ADMIN` | 团队账号 | `MemberTest123!` |
| 李 娜 | `manager.pineapple@shelf.local` | `MANAGER` | 核心账号 | `ManagerTest123!` |
| 何 平 | `xh.member03@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 黄 敏 | `xh.member04@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 吴 婷 | `xh.member05@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 杨 帆 | `xh.member06@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 孙 丽 | `xh.member07@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 冯 雪 | `xh.member08@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 王 强 | `member.1795662350891@shelf.local` | `BASE` | 核心账号 | `MemberTest123!` |
| 刘 洋 | `xh.member09@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 郑 爽 | `xh.member10@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 朱 琳 | `xh.member11@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 马 超 | `xh.member12@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 周 杰 | `xh.member13@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 徐 强 | `xh.member14@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 高 翔 | `xh.member15@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 罗 刚 | `xh.member16@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |

### 青禾教育科技（20 人）

角色分布：OWNER 1 / ADMIN 3 / MANAGER 4 / SELF_SERVICE 3 / BASE 9

| 姓名 | 邮箱 | 角色代码 | 账号类型 | 密码 |
|---|---|---|---|---|
| 吴 六 | `owner.1795660961096@shelf.local` | `OWNER` | 核心账号 | `ShelfTest123!` |
| 陈 志远 | `admin.pineapple@shelf.local` | `ADMIN` | 核心账号 | `AdminTest123!` |
| 赵 磊 | `qh.member01@shelf.local` | `ADMIN` | 团队账号 | `MemberTest123!` |
| 谢 娜 | `qh.member02@shelf.local` | `ADMIN` | 团队账号 | `MemberTest123!` |
| 李 娜 | `manager.pineapple@shelf.local` | `MANAGER` | 核心账号 | `ManagerTest123!` |
| 陈 静 | `qh.member03@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 马 超 | `qh.member04@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 林 梅 | `qh.member05@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 吴 婷 | `qh.member06@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 唐 磊 | `qh.member07@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 郑 爽 | `qh.member08@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 王 强 | `member.1795662350891@shelf.local` | `BASE` | 核心账号 | `MemberTest123!` |
| 刘 洋 | `qh.member09@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 高 翔 | `qh.member10@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 梁 宇 | `qh.member11@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 张 伟 | `qh.member12@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 黄 敏 | `qh.member13@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 罗 刚 | `qh.member14@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 郭 燕 | `qh.member15@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 朱 琳 | `qh.member16@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |

### 远山户外探险俱乐部（20 人）

角色分布：OWNER 1 / ADMIN 3 / MANAGER 4 / SELF_SERVICE 3 / BASE 9

| 姓名 | 邮箱 | 角色代码 | 账号类型 | 密码 |
|---|---|---|---|---|
| 吴 六 | `owner.1795660961096@shelf.local` | `OWNER` | 核心账号 | `ShelfTest123!` |
| 陈 志远 | `admin.pineapple@shelf.local` | `ADMIN` | 核心账号 | `AdminTest123!` |
| 郭 燕 | `ys.member01@shelf.local` | `ADMIN` | 团队账号 | `MemberTest123!` |
| 黄 敏 | `ys.member02@shelf.local` | `ADMIN` | 团队账号 | `MemberTest123!` |
| 李 娜 | `manager.pineapple@shelf.local` | `MANAGER` | 核心账号 | `ManagerTest123!` |
| 唐 磊 | `ys.member03@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 孙 丽 | `ys.member04@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 冯 雪 | `ys.member05@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 刘 洋 | `ys.member06@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 梁 宇 | `ys.member07@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 吴 婷 | `ys.member08@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 王 强 | `member.1795662350891@shelf.local` | `BASE` | 核心账号 | `MemberTest123!` |
| 马 超 | `ys.member09@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 杨 帆 | `ys.member10@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 何 平 | `ys.member11@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 周 杰 | `ys.member12@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 张 伟 | `ys.member13@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 胡 军 | `ys.member14@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 朱 琳 | `ys.member15@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 高 翔 | `ys.member16@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |

### 云帆建筑事务所（20 人）

角色分布：OWNER 1 / ADMIN 3 / MANAGER 4 / SELF_SERVICE 3 / BASE 9

| 姓名 | 邮箱 | 角色代码 | 账号类型 | 密码 |
|---|---|---|---|---|
| 吴 六 | `owner.1795660961096@shelf.local` | `OWNER` | 核心账号 | `ShelfTest123!` |
| 陈 志远 | `admin.pineapple@shelf.local` | `ADMIN` | 核心账号 | `AdminTest123!` |
| 刘 洋 | `yf.member01@shelf.local` | `ADMIN` | 团队账号 | `MemberTest123!` |
| 徐 强 | `yf.member02@shelf.local` | `ADMIN` | 团队账号 | `MemberTest123!` |
| 李 娜 | `manager.pineapple@shelf.local` | `MANAGER` | 核心账号 | `ManagerTest123!` |
| 杨 帆 | `yf.member03@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 唐 磊 | `yf.member04@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 黄 敏 | `yf.member05@shelf.local` | `MANAGER` | 团队账号 | `MemberTest123!` |
| 郑 爽 | `yf.member06@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 陈 静 | `yf.member07@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 谢 娜 | `yf.member08@shelf.local` | `SELF_SERVICE` | 团队账号 | `MemberTest123!` |
| 王 强 | `member.1795662350891@shelf.local` | `BASE` | 核心账号 | `MemberTest123!` |
| 何 平 | `yf.member09@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 林 梅 | `yf.member10@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 赵 磊 | `yf.member11@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 罗 刚 | `yf.member12@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 梁 宇 | `yf.member13@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 周 杰 | `yf.member14@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 高 翔 | `yf.member15@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |
| 郭 燕 | `yf.member16@shelf.local` | `BASE` | 团队账号 | `MemberTest123!` |

## 四、团队账号规则

- 星海影像工作室：`xh.member01@shelf.local` ～ `xh.member16@shelf.local`
- 青禾教育科技：`qh.member01@shelf.local` ～ `qh.member16@shelf.local`
- 远山户外探险俱乐部：`ys.member01@shelf.local` ～ `ys.member16@shelf.local`
- 云帆建筑事务所：`yf.member01@shelf.local` ～ `yf.member16@shelf.local`
- 64 个团队账号统一密码：`MemberTest123!`
- 原有 4 个核心账号保留各自密码，未修改。
- 所有账号均已创建 Supabase Auth 账号、完成邮箱确认，并关联到团队注册成员。

## 五、角色能力速查

| 能力 | 所有者 | 管理员 | 设备管理员 | 自助用户 | 普通用户 |
|---|---|---|---|---|---|
| 管理设备、预约、保管、盘点 | 是 | 是 | 是 | 仅本人/受限 | 仅本人/受限 |
| 管理团队成员和角色 | 是 | 是 | 否 | 否 | 否 |
| 修改工作空间设置 | 是 | 是 | 否 | 否 | 否 |
| 转移工作空间所有权 | 是 | 否 | 否 | 否 | 否 |
| 自行借出/归还 | 是 | 是 | 是 | 是 | 否（需管理员借出） |

## 六、使用提示

- 登录后点击左上角工作空间名称，可以在“吴六的个人空间 / 王强的个人空间”和 4 个团队之间切换。
- 如果新账号没有进入所属团队，点击左上角切换到对应团队即可。
- 这些账号仅用于本地演示环境，请勿复用为生产环境密码。
