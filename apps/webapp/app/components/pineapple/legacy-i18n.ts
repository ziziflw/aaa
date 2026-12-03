/**
 * 旧业务组件显示层中文化。
 *
 * Shelf 的预约/扫码/团队等组件内部仍是英文文案。这里只替换 DOM 文本与
 * placeholder/title/aria-label，不修改组件逻辑、数据库枚举或接口字段；
 * 新页面（已是中文）不命中字典，不受影响。
 */
import { useEffect } from "react";

const DICT: Record<string, string> = {
  // 导航 / 通用
  Home: "总览",
  Dashboard: "总览",
  Assets: "设备",
  Asset: "设备",
  Bookings: "预约",
  Booking: "预约",
  Team: "团队",
  Categories: "分类",
  Locations: "位置",
  Reports: "报表",
  Settings: "设置",
  Calendar: "日历",
  Kits: "套件",
  Kit: "套件",
  Audits: "盘点",
  Reminders: "提醒",
  Updates: "公告",
  Tags: "标签",
  Scanner: "扫码",
  Overview: "概览",
  Activity: "动态",
  Details: "详情",
  Actions: "操作",
  Action: "操作",
  Name: "名称",
  Description: "描述",
  Status: "状态",
  Type: "类型",
  Category: "分类",
  Location: "位置",
  Quantity: "数量",
  Qty: "数量",
  Price: "价格",
  Value: "价值",
  "Created at": "创建时间",
  "Updated at": "更新时间",
  "Created by": "创建人",
  "Start Date": "开始日期",
  "End Date": "结束日期",
  From: "开始",
  To: "结束",
  Save: "保存",
  "Save draft": "保存草稿",
  "Save changes": "保存修改",
  Cancel: "取消",
  Delete: "删除",
  Edit: "编辑",
  Archive: "归档",
  Add: "添加",
  Remove: "移除",
  Search: "搜索",
  Filter: "筛选",
  Filters: "筛选",
  Clear: "清空",
  Apply: "应用",
  Close: "关闭",
  Confirm: "确认",
  Back: "返回",
  Next: "下一步",
  Previous: "上一步",
  Page: "页",
  of: "共",
  "per page": "条/页",
  "No data": "暂无数据",
  Loading: "加载中",
  Email: "邮箱",
  "Email address": "邮箱",
  Password: "密码",
  "Log in": "登录",
  Login: "登录",
  Logout: "退出登录",
  "Log out": "退出登录",
  "Sign up": "注册",
  "Forgot password?": "忘记密码？",
  "Reset password": "重置密码",
  Custodian: "保管人",
  Available: "可借出",
  "In custody": "保管中",
  "Checked out": "已借出",
  Reserved: "已预约",
  Ongoing: "借用中",
  Overdue: "已超期",
  Complete: "已完成",
  Completed: "已完成",
  Draft: "草稿",
  Archived: "已归档",
  Cancelled: "已取消",
  Pending: "待处理",
  Approve: "通过",
  Decline: "拒绝",
  "Check out": "借出",
  "Check in": "归还",
  Reserve: "预约",
  Return: "归还",
  "Partial check-in": "部分归还",
  "Partial checkout": "部分借出",
  "Add assets": "添加设备",
  "Scan QR codes": "扫码",
  "View all": "查看全部",
  Export: "导出",
  Import: "导入",
  "New asset": "新增设备",
  "New booking": "新建预约",
  "New category": "新建分类",
  "New location": "新增位置",
  "Booking details": "预约信息",
  "Booking statistics": "预约统计",
  "Booking duration": "预约时长",
  "Total value": "总价值",
  "Total assets": "设备总数",
  "Total kits": "套件总数",
  "No categories": "无分类",
  "No tags": "无标签",
  "Team members": "团队成员",
  Users: "用户",
  Invites: "邀请",
  Role: "角色",
  Owner: "所有者",
  Administrator: "管理员",
  Manager: "设备管理员",
  Base: "普通用户",
  "Self service": "自助用户",
  Invite: "邀请",
  "Invite a user": "邀请成员",
  "Send invite": "发送邀请",
  Workspace: "工作空间",
  Personal: "个人",
  General: "常规",
  Emails: "邮件",
  "Custom fields": "自定义字段",
  "Asset models": "设备型号",
  "Transfer ownership": "转移所有权",
  "Import users": "导入用户",
  Permissions: "权限",
  Unassigned: "未分配",
  "Assets & Kits": "设备与套件",
  "Add to calendar": "添加到日历",
  "Open from a list to step through it": "从列表中打开以逐条查看",
  "Within this period the assets in this booking will be checked out and unavailable for other bookings.":
    "该时间段内，预约中的设备将被借出，其他预约不可再用。",
  "The person that will be in custody of or responsible for the assets during the duration of the booking period.":
    "在预约期间负责保管设备的人。",
  "Select Tags": "选择标签",
  "Select a team member": "选择团队成员",
  "Add notification recipients...": "添加通知接收人…",
  "Who will be notified": "通知对象",
  "Check-in progress": "归还进度",
  "Checkout progress": "借出进度",
  Booked: "已预约",
  "Booked units": "已预约数量",
  "This creates a draft. You can reserve it from the booking page.":
    "将创建草稿，可在预约详情页提交预约。",
  "This booking holds assets already booked for that period. Remove them, or change the dates, before reserving.":
    "该预约包含在此时间段已被预订的设备，请移除或修改日期后再预约。",
  "Already booked": "已被预订",
  "Cancellation reason": "取消原因",
  "This booking holds archived assets": "该预约包含已归档设备",
  "No assets added yet": "还没有添加设备",
  "Scan to add": "扫码添加",
  Partial: "部分",
  "Fully out": "全部借出",
  Returned: "已归还",
  "Booking is completed. You cannot change the assets anymore":
    "预约已完成，不能再修改设备。",
  "Booking is cancelled": "预约已取消",
  "Create new booking": "新建预约",
  "View assets list": "查看设备列表",
  "Add a tag": "添加标签",
  "Add a description...": "添加描述…",
  "Waiting for scan...": "等待扫码…",
  "Scan with your barcode scanner, or type a code and press Enter.":
    "使用扫码枪扫描，或输入编码后按回车。",
  "Action: view asset": "操作：查看设备",
  Camera: "摄像头",
  "Only owners, administrators and managers can be added.":
    "只能添加所有者、管理员和设备管理员。",
  "These users will receive all email notifications for this booking.":
    "这些用户将收到该预约的全部邮件通知。",
  "You — creator — workspace setting": "你（创建人）— 工作空间设置",
  "+ Workspace owners, administrators and managers will be notified on reservation":
    "+ 预约时通知工作空间所有者、管理员和设备管理员",
  "Choose a name for your booking, select a start and end time and choose the custodian. Based on the selected information, asset availability will be determined.":
    "填写预约名称、起止时间并选择保管人，系统将根据这些信息计算设备可用性。",
  "Add another": "继续添加",
  "Show more": "显示更多",
  "Show less": "收起",
  "No results": "无结果",
  Today: "今天",
  Yesterday: "昨天",
  Tomorrow: "明天",
  Week: "周",
  Month: "月",
  Day: "日",
  All: "全部",
  "All assets": "全部设备",
  "All bookings": "全部预约",
  "All categories": "全部分类",
  "All locations": "全部位置",
  "Search assets": "搜索设备",
  "Search bookings": "搜索预约",
  "Search by name": "按名称搜索",
  "Booking name": "预约名称",
  "Asset name": "设备名称",
  Select: "选择",
  "Select all": "全选",
  Selected: "已选择",
  "Not found": "未找到",
  "Try again": "重试",
  "Something went wrong": "出现问题",
  "Please try again": "请重试",
  Required: "必填",
  Optional: "可选",
  Notes: "备注",
  Note: "备注",
  History: "历史",
  "Recent activity": "最近动态",
  "View details": "查看详情",
  Download: "下载",
  Print: "打印",
  Duplicate: "复制",
  Extend: "延期",
  "Cancel booking": "取消预约",
  "Delete booking": "删除预约",
  "Archive booking": "归档预约",
  "Revert to draft": "退回草稿",
  "Approve booking": "通过预约",
  "Decline booking": "拒绝预约",
  "Pending approval": "待审批",
  Approved: "已通过",
  Rejected: "已拒绝",
  "Manage assets": "管理设备",
  "Scan assets": "扫码设备",
  "Time remaining": "剩余时间",
  "From Date": "开始日期",
  "Sorted by": "排序",
  "Sorted by:": "排序：",
  "Checked out on": "借出时间",
  "Checked out by": "借出人",
  "Checked in on": "归还时间",
  "Checked in by": "归还人",
  Subscribe: "订阅",
  "Search by booking": "搜索预约",
  "Search your bookings": "搜索预约",
  "Manage your existing team and their roles.": "管理现有团队成员及其角色。",
  "Non-registered members": "未注册成员",
  "Search by name or email": "按姓名或邮箱搜索",
  Custodies: "保管数量",
  ACCEPTED: "已接受",
  Accepted: "已接受",
  Invited: "已邀请",
  "Manage general workspace settings.": "管理工作空间的常规设置。",
  "Oops, something went wrong": "出错了",
  "There was an unexpected error. Please refresh to try again. If the issues persists, please contact support.":
    "发生了意外错误，请刷新重试；如果问题持续出现，请联系管理员。",
  "Back to home": "返回首页",
  "Reload page": "重新加载",
  "Report this issue": "报告问题",
  "Page not found": "页面不存在",
  Unauthorized: "没有权限",
  "Untitled Asset": "未命名设备",
  "Basic fields": "基本信息",
  "Basic information about your asset.": "填写设备的基本信息。",
  "Tracking method": "管理方式",
  "Individually tracked": "单件管理",
  "Tracked by quantity": "按数量管理",
  "Which should I pick?": "如何选择？",
  "Asset ID": "设备编号",
  "This sequential ID will be assigned when the asset is created":
    "设备创建后会自动分配顺序编号。",
  "Accepts PNG, JPG, JPEG, or WebP (max.8 MB). Resized to 1200px wide on upload.":
    "支持 PNG、JPG、JPEG、WebP（最大 8MB），上传后会缩放到 1200px 宽。",
  "Choose file": "选择文件",
  "No file chosen": "未选择文件",
  "Asset Model": "设备型号",
  "Create asset models": "创建设备型号",
  "Select asset model": "选择设备型号",
  "Create tags": "创建标签",
  Valuation: "价值",
  "Min quantity": "最小数量",
  "Unit of measure": "计量单位",
  "Consumption type": "消耗类型",
  "Available to book": "允许预约",
  "This asset is not available to book": "该设备不可预约",
  "Choose how this asset is tracked. This cannot be changed later.":
    "选择设备的管理方式，创建后不可更改。",
  "Each item gets its own QR code, custody record, and booking entry. Best for unique or high-value items.":
    "每件设备都有独立二维码、保管记录和预约条目，适合唯一或高价值设备。",
  "A single record represents a pool of identical items. Custody and bookings are managed by numeric quantity.":
    "一条记录代表一组相同设备，保管和预约按数量管理。",
  "This is the initial object description. It will be shown on the asset's overview page. You can always change it. Maximum 5,000 characters.":
    "设备初始描述，将显示在设备详情页；随时可以修改，最多 5,000 个字符。",
  "Assign a model to group similar assets together. When an asset joins a model, the model's defaults fill its empty fields.":
    "将同类设备归入一个型号；加入型号后，空字段会使用型号默认值填充。",
  "Add a description for your asset.": "填写设备描述。",
  "Select category": "选择分类",
  "Select tags": "选择标签",
  "Select location": "选择位置",
  "Select a model": "选择型号",
  Barcodes: "条码",
  "Alternative Barcodes": "备用条码",
  "Use barcodes other than Shelf QR codes: Code128, Code39, EAN-13, DataMatrix, or QR codes from another system already on your gear. Shelf QR codes are included in every plan.":
    "可使用 Shelf 二维码之外的条码：Code128、Code39、EAN-13、DataMatrix，或设备上已有的其他系统二维码。所有方案均包含 Shelf 二维码。",
  "Learn more": "了解更多",
  "Manage custom fields": "管理自定义字段",
  "No active custom fields": "暂无启用的自定义字段",
  "Create custom fields": "创建自定义字段",
  "Manage general workspace settings": "管理工作空间常规设置",
  "Main image": "主图",
  Currency: "货币",
  "Preferred display code": "首选显示编码",
  "Email Notification Recipients": "邮件通知接收人",
  "Notify booking creator": "通知预约创建人",
  "Always notify these users": "始终通知这些用户",
  "Save notification settings": "保存通知设置",
  "Booking approval": "预约审批",
  "Base users request bookings": "普通用户预约需审批",
  "Export selection": "导出所选",
  "Bookings per page": "每页预约数",
  "Assets per page": "每页设备数",
  Language: "语言",
  Theme: "主题",
  Profile: "个人资料",
  Account: "账户",
  "Account settings": "账户设置",
  "Sign out": "退出登录",
};

function translateValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hit =
    DICT[trimmed] ??
    DICT[trimmed.toLowerCase()] ??
    DICT[trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase()];
  if (hit) return raw.replace(trimmed, hit);

  // 运行时生成的时长/数量文本
  const duration = trimmed.match(
    /^(\d+(?:\.\d+)?)\s*(hours?|days?|minutes?|weeks?)$/i
  );
  if (duration) {
    const unit = /hour/i.test(duration[2])
      ? "小时"
      : /day/i.test(duration[2])
      ? "天"
      : /week/i.test(duration[2])
      ? "周"
      : "分钟";
    return raw.replace(trimmed, `${duration[1]} ${unit}`);
  }
  const assets = trimmed.match(/^(\d+)\s+assets?$/i);
  if (assets) return raw.replace(trimmed, `${assets[1]} 台设备`);
  const kits = trimmed.match(/^(\d+)\s+kits?$/i);
  if (kits) return raw.replace(trimmed, `${kits[1]} 个套件`);
  if (trimmed.startsWith("Sorted by: ")) {
    return raw.replace(trimmed, `排序：${trimmed.slice(11)}`);
  }
  return null;
}

function shouldSkip(el: Element | null) {
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return (
    tag === "script" ||
    tag === "style" ||
    tag === "textarea" ||
    tag === "code" ||
    tag === "pre" ||
    el.closest("[data-no-pineapple-i18n]") !== null
  );
}

function translateNode(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    const parent = root.parentElement;
    if (shouldSkip(parent)) return;
    const next = translateValue(root.nodeValue ?? "");
    if (next !== null) root.nodeValue = next;
    return;
  }
  if (!(root instanceof Element)) return;
  if (shouldSkip(root)) return;
  for (const attr of ["placeholder", "title", "aria-label"]) {
    const value = root.getAttribute(attr);
    if (value) {
      const next = translateValue(value);
      if (next !== null) root.setAttribute(attr, next);
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (shouldSkip(parent)) continue;
    const next = translateValue(node.nodeValue ?? "");
    if (next !== null) node.nodeValue = next;
  }
}

/** 监听 DOM 变化，持续把旧组件的英文可见文案替换为中文。 */
export function useLegacyI18n(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    let scheduled = false;
    const run = () => {
      scheduled = false;
      translateNode(document.body);
    };
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      window.setTimeout(run, 120);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["placeholder", "title", "aria-label"],
    });
    return () => observer.disconnect();
  }, [enabled]);
}
