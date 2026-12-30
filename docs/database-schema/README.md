# Shelf 核心业务表结构：真实字段、类型与外键

> 数据来源：本地 Supabase PostgreSQL（`postgres` 数据库，`public` schema）
> 核对日期：2026-12-24（Asia/Shanghai）
> 截图来源：pgAdmin 4 中直接打开对应表的 `Properties → Columns` 页面

## 1. 说明

- 本文只展开 10 张与核心业务关系最紧密的表，字段、类型、可空性、默认值、外键、唯一索引都直接取自当前 PostgreSQL 系统目录和实际约束，而不是按 Prisma 模型推测。
- 类型名称按 PostgreSQL 原始类型显示：例如 `timestamp(3) with time zone`、`double precision`，以及枚举类型 `AssetStatus`、`BookingStatus` 等。
- 截图是在 pgAdmin 4 的 **Shelf Local → Databases → postgres → Schemas → public → Tables → <表> → 属性 → 列** 中直接截取的。字段较多的表按页面从上到下滚动截成连续的几张。
- pgAdmin 的“数据类型”列宽有限，截图里长类型如 `timestamp with time zone` 会被截断为 `timestamp with...`；**完整且精确的类型以各表下方的文字字段表为准**。

## 2. 核心表总览

| # | 表 | 当前行数 | 字段数 | 外键数 | 业务定位 |
|---|---|---:|---:|---:|---|
| 1 | [`Organization`](#1-organization) | 6 | 27 | 3 | 工作空间（租户）根实体；所有核心业务记录通过 `organizationId` 归属到这里。 |
| 2 | [`User`](#2-user) | 68 | 26 | 2 | `public` schema 的用户资料表；业务表通过 `userId`、`creatorId`、`custodianUserId` 等字段引用它。 |
| 3 | [`TeamMember`](#3-teammember) | 82 | 7 | 2 | 工作空间内的团队成员/保管人档案，可绑定到一个登录 `User`；`Booking.custodianTeamMemberId` 指向本表。 |
| 4 | [`Asset`](#4-asset) | 485 | 25 | 5 | 设备/库存主表，支持单件设备（`INDIVIDUAL`）和数量型库存（`QUANTITY_TRACKED`）。 |
| 5 | [`Location`](#5-location) | 24 | 14 | 4 | 存放位置；通过 `AssetLocation` 与设备关联，通过自身 `parentId` 可形成父子层级。 |
| 6 | [`AssetLocation`](#6-assetlocation) | 485 | 8 | 4 | 设备与位置的关联表，也是“某设备在某位置的库存数量”的落点。 |
| 7 | [`Kit`](#7-kit) | 20 | 12 | 4 | 套件主表；套件成员通过 `AssetKit` 关联。 |
| 8 | [`AssetKit`](#8-assetkit) | 79 | 7 | 3 | 套件与设备的成员（关联）表，记录套件内设备及数量。 |
| 9 | [`Booking`](#9-booking) | 552 | 20 | 5 | 预约/借还单头表，记录时间范围、状态、创建人、保管人和审批人；设备行在 `BookingAsset`。 |
| 10 | [`BookingAsset`](#10-bookingasset) | 1371 | 13 | 6 | 预约行（Booking–Asset 的关联表），数量、借出/归还状态、操作人都记录在这张表。 |

### 关系结构速览

```text
User 1 ─── N Organization                  (Organization.userId = 创建者/所有者)
User 1 ─── 0..N TeamMember                 (TeamMember.userId 可选，SET NULL)
Organization 1 ─── N TeamMember / Asset / Location / Kit / Booking
Location 1 ─── 0..N Location               (Location.parentId 自关联层级)
Asset 1 ─── N AssetLocation N ─── 1 Location
Asset 1 ─── N AssetKit N ─── 1 Kit
Kit 0..1 ─── N Location                    (Kit.locationId 可选)
Booking 1 ─── N BookingAsset N ─── 1 Asset
Organization 1 ─── N Booking
User 1 ─── N Booking                       (creatorId)
TeamMember 1 ─── 0..N Booking             (custodianTeamMemberId)
User 0..1 ─── N Booking                    (custodianUserId，可与上一项同时存在)
User 0..1 ─── N Booking                    (approvedById)
BookingAsset ── 可选 → AssetKit / sourceKit / sourceLocation / BookingModelRequest
```

需要特别注意的是：

- **`Asset` 没有 `locationId` 字段**，设备位置只能通过 `AssetLocation` 查询：`Asset → AssetLocation → Location`。
- **`Booking` 没有 `assetId` 字段**，预约与设备的真实关联在 `BookingAsset`：`Booking → BookingAsset → Asset`。
- **`AssetKit` 是套件与设备的多对多成员表**，不是设备表也不是套件表；数量在成员表的 `quantity` 上。
- 只有 3 张是显式的“中间表”：`AssetLocation`、`AssetKit`、`BookingAsset`。其余核心关系主要靠各实体表上的外键。

### 外键总则

- 这 10 张表共 **38 条数据库外键**，全部为 `ON UPDATE CASCADE`。
- `ON DELETE` 分布：`CASCADE` 20 条、`SET NULL` 16 条、`RESTRICT` 2 条。
- `BookingAsset.checkedOutById`、`checkedInById` 只有 `text` 列，**没有数据库外键**；应用层把它当日志用户 ID 使用。类似地，`User.customerId` 是外部客户编号，不指向当前库中的表。
- 本文表集之外被外键引用的表包括：`Category`、`AssetModel`、`Barcode`、`Image`、`Tier`、`SsoDetails`、`BookingModelRequest`。

## 1. Organization

**当前行数：6　字段数：27　外键数：3**

**业务定位**：工作空间（租户）根实体；所有核心业务记录通过 `organizationId` 归属到这里。

**关键关系与字段语义**：

- `userId → User.id` 是创建者/所有者字段，不是“成员关系”；工作空间成员与角色另有 `UserOrganization` 维护（不在本文 10 张表范围内）。
- `User.lastSelectedOrganizationId` 反向指向本表，只表示用户最后选择/当前选中的工作空间，不决定数据归属。
- `type` 是 `OrganizationType` 枚举；当前数据为 `PERSONAL` 2 个、`TEAM` 4 个。
- `currency`、`qrIdDisplayPreference` 等为设置型枚举字段；默认值取自数据库列默认值。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `name` | `text` | 否 | `'Personal'` | — |
| 3 | `type` | `OrganizationType` | 否 | `'PERSONAL'` | — |
| 4 | `userId` | `text` | 否 | — | FK |
| 5 | `createdAt` | `timestamp(3) without time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 6 | `updatedAt` | `timestamp(3) without time zone` | 否 | — | — |
| 7 | `imageId` | `text` | 是 | — | FK |
| 8 | `currency` | `Currency` | 否 | `'USD'` | — |
| 9 | `enabledSso` | `boolean` | 否 | `false` | — |
| 10 | `ssoDetailsId` | `text` | 是 | — | FK |
| 11 | `workspaceDisabled` | `boolean` | 否 | `false` | — |
| 12 | `baseUserCanSeeBookings` | `boolean` | 否 | `false` | — |
| 13 | `baseUserCanSeeCustody` | `boolean` | 否 | `false` | — |
| 14 | `selfServiceCanSeeBookings` | `boolean` | 否 | `false` | — |
| 15 | `selfServiceCanSeeCustody` | `boolean` | 否 | `false` | — |
| 16 | `barcodesEnabled` | `boolean` | 否 | `false` | — |
| 17 | `barcodesEnabledAt` | `timestamp(3) without time zone` | 是 | — | — |
| 18 | `hasSequentialIdsMigrated` | `boolean` | 否 | `false` | — |
| 19 | `qrIdDisplayPreference` | `QrIdDisplayPreference` | 否 | `'QR_ID'` | — |
| 20 | `showShelfBranding` | `boolean` | 否 | `true` | — |
| 21 | `auditsEnabled` | `boolean` | 否 | `false` | — |
| 22 | `auditsEnabledAt` | `timestamp(3) without time zone` | 是 | — | — |
| 23 | `usedAuditTrial` | `boolean` | 否 | `false` | — |
| 24 | `customEmailFooter` | `character varying(500)` | 是 | — | — |
| 25 | `usedBarcodeTrial` | `boolean` | 否 | `false` | — |
| 26 | `showQrCodesOnPdfs` | `boolean` | 否 | `true` | — |
| 27 | `managersCanEditAssets` | `boolean` | 否 | `false` | — |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `imageId` | `Image.id` | SET NULL | CASCADE | `Organization_imageId_fkey` |
| `ssoDetailsId` | `SsoDetails.id` | SET NULL | CASCADE | `Organization_ssoDetailsId_fkey` |
| `userId` | `User.id` | CASCADE | CASCADE | `Organization_userId_fkey` |

### 唯一索引（不含主键）

- `Organization_imageId_key`：`(imageId)`

> `User` 与 `Organization` 的成员/角色关系不由这里的 `Organization.userId` 表示；`Organization.userId` 只是创建者/所有者。

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → Organization → 属性 → 列`

![Organization Columns 1](images/01-organization-1.png)
*Organization 字段截图（1/3）*

![Organization Columns 2](images/01-organization-2.png)
*Organization 字段截图（2/3）*

![Organization Columns 3](images/01-organization-3.png)
*Organization 字段截图（3/3）*

## 2. User

**当前行数：68　字段数：26　外键数：2**

**业务定位**：`public` schema 的用户资料表；业务表通过 `userId`、`creatorId`、`custodianUserId` 等字段引用它。

**关键关系与字段语义**：

- 这里只列 `public.User` 的数据库外键；Supabase Auth 的 `auth.users`、密码和 refresh token 不在这个范围内。
- `tierId → Tier.id` 为 `ON DELETE RESTRICT`；`lastSelectedOrganizationId → Organization.id` 可选，删除组织时置空。
- `email`、`username`、`customerId` 为单列唯一；另有 `(email, username)` 组合唯一索引。
- **没有 `organizationId` 字段**；账号与工作空间的成员关系不在本表。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `email` | `text` | 否 | — | — |
| 3 | `createdAt` | `timestamp(3) without time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 4 | `updatedAt` | `timestamp(3) without time zone` | 否 | — | — |
| 5 | `profilePicture` | `text` | 是 | — | — |
| 6 | `firstName` | `text` | 是 | — | — |
| 7 | `lastName` | `text` | 是 | — | — |
| 8 | `username` | `text` | 否 | — | — |
| 9 | `onboarded` | `boolean` | 否 | `false` | — |
| 10 | `customerId` | `text` | 是 | — | — |
| 11 | `tierId` | `TierId` | 否 | `'free'` | FK |
| 12 | `usedFreeTrial` | `boolean` | 否 | `false` | — |
| 13 | `sso` | `boolean` | 否 | `false` | — |
| 14 | `createdWithInvite` | `boolean` | 否 | `false` | — |
| 15 | `deletedAt` | `timestamp(3) without time zone` | 是 | — | — |
| 16 | `referralSource` | `text` | 是 | — | — |
| 17 | `skipSubscriptionCheck` | `boolean` | 否 | `false` | — |
| 18 | `hasUnpaidInvoice` | `boolean` | 否 | `false` | — |
| 19 | `warnForNoPaymentMethod` | `boolean` | 否 | `false` | — |
| 20 | `lastSelectedOrganizationId` | `text` | 是 | — | FK |
| 21 | `displayName` | `text` | 是 | — | — |
| 22 | `lastMobileActiveAt` | `timestamp(3) without time zone` | 是 | — | — |
| 23 | `dateFormat` | `DateFormatPreference` | 是 | — | — |
| 24 | `timeFormat` | `TimeFormatPreference` | 是 | — | — |
| 25 | `weekStart` | `WeekStartPreference` | 是 | — | — |
| 26 | `timeZone` | `text` | 是 | — | — |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `lastSelectedOrganizationId` | `Organization.id` | SET NULL | CASCADE | `User_lastSelectedOrganizationId_fkey` |
| `tierId` | `Tier.id` | RESTRICT | CASCADE | `User_tierId_fkey` |

### 唯一索引（不含主键）

- `User_customerId_key`：`(customerId)`
- `User_email_key`：`(email)`
- `User_email_username_key`：`(email, username)`
- `User_username_key`：`(username)`

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → User → 属性 → 列`

![User Columns 1](images/02-user-1.png)
*User 字段截图（1/3）*

![User Columns 2](images/02-user-2.png)
*User 字段截图（2/3）*

![User Columns 3](images/02-user-3.png)
*User 字段截图（3/3）*

## 3. TeamMember

**当前行数：82　字段数：7　外键数：2**

**业务定位**：工作空间内的团队成员/保管人档案，可绑定到一个登录 `User`；`Booking.custodianTeamMemberId` 指向本表。

**关键关系与字段语义**：

- `userId → User.id` 允许 NULL（`ON DELETE SET NULL`）；当前 82 行全部都有 `userId`。
- `organizationId → Organization.id` 必填，删除组织时 CASCADE。
- `deletedAt` 为软删除时间；`name` 是此成员档案的显示名。
- TeamMember 不等同于权限成员关系；权限/角色仍走 `UserOrganization`。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `name` | `text` | 否 | — | — |
| 3 | `createdAt` | `timestamp(3) without time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 4 | `updatedAt` | `timestamp(3) without time zone` | 否 | — | — |
| 5 | `userId` | `text` | 是 | — | FK |
| 6 | `deletedAt` | `timestamp(3) without time zone` | 是 | — | — |
| 7 | `organizationId` | `text` | 否 | — | FK |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `organizationId` | `Organization.id` | CASCADE | CASCADE | `TeamMember_organizationId_fkey` |
| `userId` | `User.id` | SET NULL | CASCADE | `TeamMember_userId_fkey` |

### 唯一索引（不含主键）

- 无额外唯一索引（仅主键）。

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → TeamMember → 属性 → 列`

![TeamMember Columns 1](images/03-team-member.png)
*TeamMember 字段截图*

## 4. Asset

**当前行数：485　字段数：25　外键数：5**

**业务定位**：设备/库存主表，支持单件设备（`INDIVIDUAL`）和数量型库存（`QUANTITY_TRACKED`）。

**关键关系与字段语义**：

- **没有 `locationId` 字段**
- 位置关系完全通过 `AssetLocation` 中转；套件关系通过 `AssetKit`，预约关系通过 `BookingAsset`。
- `organizationId`、`userId` 为必填外键；`categoryId`、`assetModelId`、`preferredBarcodeId` 为可选外键，删除目标时 SET NULL。
- `quantity`、`minQuantity`、`unitOfMeasure`、`consumptionType` 与数量型库存相关；`type` 当前数据：INDIVIDUAL 401 条、QUANTITY_TRACKED 84 条。
- 唯一约束：`(organizationId, sequentialId)`、`preferredBarcodeId`。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `title` | `text` | 否 | — | — |
| 3 | `description` | `text` | 是 | — | — |
| 4 | `createdAt` | `timestamp(3) without time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 5 | `updatedAt` | `timestamp(3) without time zone` | 否 | — | — |
| 6 | `userId` | `text` | 否 | — | FK |
| 7 | `mainImage` | `text` | 是 | — | — |
| 8 | `mainImageExpiration` | `timestamp(3) without time zone` | 是 | — | — |
| 9 | `categoryId` | `text` | 是 | — | FK |
| 10 | `organizationId` | `text` | 否 | — | FK |
| 11 | `status` | `AssetStatus` | 否 | `'AVAILABLE'` | — |
| 12 | `value` | `double precision` | 是 | — | — |
| 13 | `availableToBook` | `boolean` | 否 | `true` | — |
| 14 | `thumbnailImage` | `text` | 是 | — | — |
| 15 | `sequentialId` | `text` | 是 | — | — |
| 16 | `assetModelId` | `text` | 是 | — | FK |
| 17 | `consumptionType` | `ConsumptionType` | 是 | — | — |
| 18 | `minQuantity` | `integer` | 是 | — | — |
| 19 | `quantity` | `integer` | 是 | — | — |
| 20 | `type` | `AssetType` | 否 | `'INDIVIDUAL'` | — |
| 21 | `unitOfMeasure` | `text` | 是 | — | — |
| 22 | `preferredBarcodeId` | `text` | 是 | — | FK |
| 23 | `archivedAt` | `timestamp(3) with time zone` | 是 | — | — |
| 24 | `lowStockNotifiedAt` | `timestamp(3) without time zone` | 是 | — | — |
| 25 | `stockLedgerStartedAt` | `timestamp(3) without time zone` | 是 | — | — |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `assetModelId` | `AssetModel.id` | SET NULL | CASCADE | `Asset_assetModelId_fkey` |
| `categoryId` | `Category.id` | SET NULL | CASCADE | `Asset_categoryId_fkey` |
| `organizationId` | `Organization.id` | CASCADE | CASCADE | `Asset_organizationId_fkey` |
| `preferredBarcodeId` | `Barcode.id` | SET NULL | CASCADE | `Asset_preferredBarcodeId_fkey` |
| `userId` | `User.id` | CASCADE | CASCADE | `Asset_userId_fkey` |

### 唯一索引（不含主键）

- `Asset_organizationId_sequentialId_key`：`(organizationId, sequentialId)`
- `Asset_preferredBarcodeId_key`：`(preferredBarcodeId)`

> `Asset.categoryId`、`Asset.assetModelId`、`Asset.preferredBarcodeId` 分别引用本文表集之外的 `Category`、`AssetModel`、`Barcode`。

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → Asset → 属性 → 列`

![Asset Columns 1](images/04-asset-1.png)
*Asset 字段截图（1/3）*

![Asset Columns 2](images/04-asset-2.png)
*Asset 字段截图（2/3）*

![Asset Columns 3](images/04-asset-3.png)
*Asset 字段截图（3/3）*

## 5. Location

**当前行数：24　字段数：14　外键数：4**

**业务定位**：存放位置；通过 `AssetLocation` 与设备关联，通过自身 `parentId` 可形成父子层级。

**关键关系与字段语义**：

- `parentId → Location.id` 是自关联，可选，`ON DELETE SET NULL`。
- `organizationId`、`userId` 必填（CASCADE）；`imageId → Image.id` 可选（SET NULL）。
- 唯一索引 `(lower(name), organizationId)` 限制同一组织下位置名（忽略大小写）不重复；`imageId` 也唯一。
- 当前 24 行。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `name` | `text` | 否 | — | — |
| 3 | `description` | `text` | 是 | — | — |
| 4 | `address` | `text` | 是 | — | — |
| 5 | `createdAt` | `timestamp(3) without time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 6 | `updatedAt` | `timestamp(3) without time zone` | 否 | — | — |
| 7 | `userId` | `text` | 否 | — | FK |
| 8 | `imageId` | `text` | 是 | — | FK |
| 9 | `organizationId` | `text` | 否 | — | FK |
| 10 | `imageUrl` | `text` | 是 | — | — |
| 11 | `thumbnailUrl` | `text` | 是 | — | — |
| 12 | `latitude` | `double precision` | 是 | — | — |
| 13 | `longitude` | `double precision` | 是 | — | — |
| 14 | `parentId` | `text` | 是 | — | FK |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `imageId` | `Image.id` | SET NULL | CASCADE | `Location_imageId_fkey` |
| `organizationId` | `Organization.id` | CASCADE | CASCADE | `Location_organizationId_fkey` |
| `parentId` | `Location.id` | SET NULL | CASCADE | `Location_parentId_fkey` |
| `userId` | `User.id` | CASCADE | CASCADE | `Location_userId_fkey` |

### 唯一索引（不含主键）

- `Location_imageId_key`：`(imageId)`
- `Location_name_organizationId_key`：`(lower(name), organizationId)`

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → Location → 属性 → 列`

![Location Columns 1](images/05-location-1.png)
*Location 字段截图（1/2）*

![Location Columns 2](images/05-location-2.png)
*Location 字段截图（2/2）*

## 6. AssetLocation

**当前行数：485　字段数：8　外键数：4**

**业务定位**：设备与位置的关联表，也是“某设备在某位置的库存数量”的落点。

**关键关系与字段语义**：

- `assetId → Asset.id`、`locationId → Location.id`、`organizationId → Organization.id` 均必填并 CASCADE；`assetKitId → AssetKit.id` 可选，套件驱动行的来源标识。
- 条件唯一约束：`assetKitId IS NULL` 时唯一 `(assetId, locationId)`；`assetKitId IS NOT NULL` 时唯一 `(assetKitId)`。即手动摆放按设备+位置聚合数量，套件成员单独成行。
- 当前 485 行全部 `assetKitId IS NULL`，且 485 台设备每个正好 1 条；`quantity > 1` 的 84 条对应 84 台数量型设备。
- `organizationId` 为冗余反范式字段，数据库不会自动验证它与 Asset/Location 的组织相同，需应用层保持一致。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `assetId` | `text` | 否 | — | FK |
| 3 | `locationId` | `text` | 否 | — | FK |
| 4 | `organizationId` | `text` | 否 | — | FK |
| 5 | `quantity` | `integer` | 否 | `1` | — |
| 6 | `createdAt` | `timestamp(3) without time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 7 | `updatedAt` | `timestamp(3) without time zone` | 否 | — | — |
| 8 | `assetKitId` | `text` | 是 | — | FK |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `assetId` | `Asset.id` | CASCADE | CASCADE | `AssetLocation_assetId_fkey` |
| `assetKitId` | `AssetKit.id` | CASCADE | CASCADE | `AssetLocation_assetKitId_fkey` |
| `locationId` | `Location.id` | CASCADE | CASCADE | `AssetLocation_locationId_fkey` |
| `organizationId` | `Organization.id` | CASCADE | CASCADE | `AssetLocation_organizationId_fkey` |

### 唯一索引（不含主键）

- `AssetLocation_kit_unique`：`(assetKitId) WHERE (assetKitId IS NOT NULL)`
- `AssetLocation_manual_unique`：`(assetId, locationId) WHERE (assetKitId IS NULL)`

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → AssetLocation → 属性 → 列`

![AssetLocation Columns 1](images/06-asset-location.png)
*AssetLocation 字段截图*

## 7. Kit

**当前行数：20　字段数：12　外键数：4**

**业务定位**：套件主表；套件成员通过 `AssetKit` 关联。

**关键关系与字段语义**：

- `organizationId → Organization.id` 必填 CASCADE；`createdById → User.id` 必填 RESTRICT（有/曾有套件时创建人不能被直接删）。
- `locationId → Location.id`、`categoryId → Category.id` 可选，删除目标时 SET NULL；`locationId` 是套件自身的位置，当前 20 行全部非空。
- `status` 为 `KitStatus` 枚举。套件包含哪些设备不在此表，而在 `AssetKit`。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `name` | `text` | 否 | — | — |
| 3 | `description` | `text` | 是 | — | — |
| 4 | `status` | `KitStatus` | 否 | `'AVAILABLE'` | — |
| 5 | `image` | `text` | 是 | — | — |
| 6 | `imageExpiration` | `timestamp(3) without time zone` | 是 | — | — |
| 7 | `organizationId` | `text` | 否 | — | FK |
| 8 | `createdById` | `text` | 否 | — | FK |
| 9 | `createdAt` | `timestamp(3) without time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 10 | `updatedAt` | `timestamp(3) without time zone` | 否 | — | — |
| 11 | `categoryId` | `text` | 是 | — | FK |
| 12 | `locationId` | `text` | 是 | — | FK |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `categoryId` | `Category.id` | SET NULL | CASCADE | `Kit_categoryId_fkey` |
| `createdById` | `User.id` | RESTRICT | CASCADE | `Kit_createdById_fkey` |
| `locationId` | `Location.id` | SET NULL | CASCADE | `Kit_locationId_fkey` |
| `organizationId` | `Organization.id` | CASCADE | CASCADE | `Kit_organizationId_fkey` |

### 唯一索引（不含主键）

- 无额外唯一索引（仅主键）。

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → Kit → 属性 → 列`

![Kit Columns 1](images/07-kit-1.png)
*Kit 字段截图（1/2）*

![Kit Columns 2](images/07-kit-2.png)
*Kit 字段截图（2/2）*

## 8. AssetKit

**当前行数：79　字段数：7　外键数：3**

**业务定位**：套件与设备的成员（关联）表，记录套件内设备及数量。

**关键关系与字段语义**：

- `assetId → Asset.id`、`kitId → Kit.id`、`organizationId → Organization.id` 均必填并 CASCADE。
- 唯一约束 `(assetId, kitId)`：同一设备在同一套件中只一条成员记录，数量在 `quantity` 中。
- 当前 79 行、20 个套件，当前 `quantity` 全为 1。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `assetId` | `text` | 否 | — | FK |
| 3 | `kitId` | `text` | 否 | — | FK |
| 4 | `organizationId` | `text` | 否 | — | FK |
| 5 | `quantity` | `integer` | 否 | `1` | — |
| 6 | `createdAt` | `timestamp(3) without time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 7 | `updatedAt` | `timestamp(3) without time zone` | 否 | — | — |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `assetId` | `Asset.id` | CASCADE | CASCADE | `AssetKit_assetId_fkey` |
| `kitId` | `Kit.id` | CASCADE | CASCADE | `AssetKit_kitId_fkey` |
| `organizationId` | `Organization.id` | CASCADE | CASCADE | `AssetKit_organizationId_fkey` |

### 唯一索引（不含主键）

- `AssetKit_assetId_kitId_key`：`(assetId, kitId)`

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → AssetKit → 属性 → 列`

![AssetKit Columns 1](images/08-asset-kit.png)
*AssetKit 字段截图*

## 9. Booking

**当前行数：552　字段数：20　外键数：5**

**业务定位**：预约/借还单头表，记录时间范围、状态、创建人、保管人和审批人；设备行在 `BookingAsset`。

**关键关系与字段语义**：

- `organizationId → Organization.id`、`creatorId → User.id` 必填；`custodianTeamMemberId → TeamMember.id`、`custodianUserId → User.id` 均可选；`approvedById → User.id` 可选。
- **两个 custodian 字段不是互斥选择**：当前 552 行全部有 `custodianTeamMemberId`，其中 101 行同时有 `custodianUserId`；不要只按其中一个字段判定保管人。
- 当前 552 行中 536 行 `approvedById` 非空。`approvedById` 删除时 SET NULL；`creatorId`、`custodian*Id` 删除时 CASCADE。
- `from`、`to`、`approvedAt` 等为带时区的 time(3) 时间戳；`status` 默认 DRAFT。Booking 不直接持有设备外键。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `id` | `text` | 否 | — | PK |
| 2 | `name` | `text` | 否 | — | — |
| 3 | `status` | `BookingStatus` | 否 | `'DRAFT'` | — |
| 4 | `creatorId` | `text` | 否 | — | FK |
| 5 | `organizationId` | `text` | 否 | — | FK |
| 6 | `createdAt` | `timestamp(3) with time zone` | 否 | `CURRENT_TIMESTAMP` | — |
| 7 | `updatedAt` | `timestamp(3) with time zone` | 否 | — | — |
| 8 | `from` | `timestamp(3) with time zone` | 否 | — | — |
| 9 | `to` | `timestamp(3) with time zone` | 否 | — | — |
| 10 | `custodianTeamMemberId` | `text` | 是 | — | FK |
| 11 | `custodianUserId` | `text` | 是 | — | FK |
| 12 | `activeSchedulerReference` | `text` | 是 | — | — |
| 13 | `description` | `text` | 是 | `''` | — |
| 14 | `originalFrom` | `timestamp(3) with time zone` | 是 | — | — |
| 15 | `originalTo` | `timestamp(3) with time zone` | 是 | — | — |
| 16 | `cancellationReason` | `text` | 是 | — | — |
| 17 | `autoArchivedAt` | `timestamp(3) with time zone` | 是 | — | — |
| 18 | `archivedWithoutCheckin` | `boolean` | 否 | `false` | — |
| 19 | `approvedAt` | `timestamp(3) with time zone` | 是 | — | — |
| 20 | `approvedById` | `text` | 是 | — | FK |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `approvedById` | `User.id` | SET NULL | CASCADE | `Booking_approvedById_fkey` |
| `creatorId` | `User.id` | CASCADE | CASCADE | `Booking_creatorId_fkey` |
| `custodianTeamMemberId` | `TeamMember.id` | CASCADE | CASCADE | `Booking_custodianTeamMemberId_fkey` |
| `custodianUserId` | `User.id` | CASCADE | CASCADE | `Booking_custodianUserId_fkey` |
| `organizationId` | `Organization.id` | CASCADE | CASCADE | `Booking_organizationId_fkey` |

### 唯一索引（不含主键）

- 无额外唯一索引（仅主键）。

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → Booking → 属性 → 列`

![Booking Columns 1](images/09-booking-1.png)
*Booking 字段截图（1/3）*

![Booking Columns 2](images/09-booking-2.png)
*Booking 字段截图（2/3）*

![Booking Columns 3](images/09-booking-3.png)
*Booking 字段截图（3/3）*

## 10. BookingAsset

**当前行数：1371　字段数：13　外键数：6**

**业务定位**：预约行（Booking–Asset 的关联表），数量、借出/归还状态、操作人都记录在这张表。

**关键关系与字段语义**：

- `bookingId → Booking.id`、`assetId → Asset.id` 必填 CASCADE；`assetKitId → AssetKit.id`、`sourceKitId → Kit.id`、`sourceLocationId → Location.id`、`bookingModelRequestId → BookingModelRequest.id` 可选 SET NULL。
- `checkedOutById` 和 `checkedInById` 只是 text 字段，**数据库中没有外键**；它们是逻辑上的 User ID，应用层写入。
- 条件唯一：`assetKitId IS NULL` 时唯一 `(bookingId, assetId)`；`assetKitId IS NOT NULL` 时唯一 `(bookingId, assetKitId)`。
- 当前 1371 行；`assetKitId`、`sourceKitId`、`sourceLocationId` 全部为 NULL（目前全是手动直接加入预约的行）；`quantity > 1` 的 261 行；`checkedOutAt` 非空 1177 行。
- 表内没有 `organizationId`，组织要从 `Booking` 或 `Asset` 推导。

### 字段

| 列序 | 字段名 | 数据类型 | 可空 | 默认值 | 键 |
|---:|---|---|:---:|---|---|
| 1 | `assetId` | `text` | 否 | — | FK |
| 2 | `bookingId` | `text` | 否 | — | FK |
| 3 | `quantity` | `integer` | 否 | `1` | — |
| 4 | `id` | `text` | 否 | — | — |
| 5 | `assetKitId` | `text` | 是 | — | FK |
| 6 | `sourceKitId` | `text` | 是 | — | FK |
| 7 | `bookingModelRequestId` | `text` | 是 | — | FK |
| 8 | `checkedOutAt` | `timestamp(3) with time zone` | 是 | — | — |
| 9 | `checkedOutById` | `text` | 是 | — | — |
| 10 | `checkedInAt` | `timestamp(3) with time zone` | 是 | — | — |
| 11 | `checkedInById` | `text` | 是 | — | — |
| 12 | `checkedOutQuantity` | `integer` | 否 | `0` | — |
| 13 | `sourceLocationId` | `text` | 是 | — | FK |

### 外键（数据库真实约束）

| 源字段 | 目标字段 | ON DELETE | ON UPDATE | 约束名 |
|---|---|---|---|---|
| `assetId` | `Asset.id` | CASCADE | CASCADE | `BookingAsset_assetId_fkey` |
| `assetKitId` | `AssetKit.id` | SET NULL | CASCADE | `BookingAsset_assetKitId_fkey` |
| `bookingId` | `Booking.id` | CASCADE | CASCADE | `BookingAsset_bookingId_fkey` |
| `bookingModelRequestId` | `BookingModelRequest.id` | SET NULL | CASCADE | `BookingAsset_bookingModelRequestId_fkey` |
| `sourceKitId` | `Kit.id` | SET NULL | CASCADE | `BookingAsset_sourceKitId_fkey` |
| `sourceLocationId` | `Location.id` | SET NULL | CASCADE | `BookingAsset_sourceLocationId_fkey` |

### 唯一索引（不含主键）

- `BookingAsset_kit_unique`：`(bookingId, assetKitId) WHERE (assetKitId IS NOT NULL)`
- `BookingAsset_manual_unique`：`(bookingId, assetId) WHERE (assetKitId IS NULL)`

> `checkedOutById`、`checkedInById` 均**不是外键**，只是可选 `text` 列。

### pgAdmin 字段截图

路径：`pgAdmin 4 → Shelf Local → Databases → postgres → Schemas → public → Tables → BookingAsset → 属性 → 列`

![BookingAsset Columns 1](images/10-booking-asset-1.png)
*BookingAsset 字段截图（1/2）*

![BookingAsset Columns 2](images/10-booking-asset-2.png)
*BookingAsset 字段截图（2/2）*

## 4. 当前数据快照里的实际用法

以下是当前数据库中真实数据如何落在外键上的观察（2026-12-24）：

- **Organization**：共 6 行，其中 TEAM 4 个、PERSONAL 2 个。
- **TeamMember**：共 82 行，`userId` 非空 82 行（名义上可空，当前全部已绑定 User）。
- **Asset**：INDIVIDUAL 401 行、QUANTITY_TRACKED 84 行；有 `assetModelId` 484 行、有 `categoryId` 484 行；有位置关联的设备 485 台。
- **AssetLocation**：共 485 行，当前 `assetKitId` 非空 0 行（全部是手动位置），每台设备的位置行数范围 1–1，`quantity > 1` 84 行。
- **Kit**：共 20 行，`locationId` 非空 20 行。
- **AssetKit**：共 79 行，`quantity > 1` 0 行（当前成员数量全为 1）。
- **Booking**：共 552 行；`custodianTeamMemberId` 非空 552 行，`custodianUserId` 非空 101 行，`approvedById` 非空 536 行。两个 custodian 字段会同时出现。
- **BookingAsset**：共 1371 行；`assetKitId` 非空 0 行、`sourceKitId` 非空 0 行、`sourceLocationId` 非空 0 行（当前全部为手动直加的行）；`quantity > 1` 261 行；`checkedOutAt` 非空 1177 行。

## 5. 复现查询

字段、类型、约束可以从下面的 PostgreSQL catalog 查询核对：

```sql
-- 字段和精确类型
SELECT attname, format_type(atttypid, atttypmod) AS type, NOT attnotnull AS nullable,
       pg_get_expr(adbin, adrelid) AS default_expr
FROM pg_attribute
WHERE attrelid = 'public."Asset"'::regclass AND attnum > 0 AND NOT attisdropped;

-- 外键
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public."Asset"'::regclass AND contype = 'f';
```

完整截图清单见 `docs/database-schema/images/`，字段表与本文件中的数据库元数据一一对应。
