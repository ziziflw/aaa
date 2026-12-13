/**
 * Centralised copy for add-on descriptions and feature lists.
 * Every UI surface (banners, modals, onboarding, emails) should
 * import from here so the wording stays consistent.
 */

/**
 * Shelf QR codes (creating, printing and scanning them) are free on every
 * plan. Only non-Shelf codes are gated, so every string here says what is
 * included before what the add-on adds.
 */
const BARCODE_ADDON_DESCRIPTION =
  "可使用 Shelf 二维码以外的条码：Code128、Code39、EAN-13、DataMatrix，或设备上已有的其他系统二维码。Shelf 二维码包含在所有方案中。";

export const BARCODE_ADDON = {
  label: "备用条码",

  /** One-liner used in cards, banners, and onboarding toggles */
  description: BARCODE_ADDON_DESCRIPTION,

  /** Shorter subtitle for modal headers */
  subtitle:
    "Shelf 二维码、标签打印和扫描包含在所有方案中。此插件用于其他条码格式，或设备上已有的条码。",

  /** Non-owner banner - tells the user to contact the owner */
  nonOwnerDescription: `${BARCODE_ADDON_DESCRIPTION} 请联系工作空间所有者启用此插件。`,

  /** Bullet-point features for modals and emails */
  features: [
    "为设备和套件添加 Code128、Code39、EAN-13 和 DataMatrix 条码",
    "保留设备上已有的条码，包括其他系统的二维码",
    "打印这些条码的标签",
    "扫描这些条码以查找设备",
  ],
} as const;

export const AUDIT_ADDON = {
  label: "盘点",

  /** One-liner used in cards, banners, and onboarding toggles */
  description:
    "创建盘点、分配盘点人、扫描二维码，并实时跟踪设备核对进度。",

  /** Shorter subtitle for modal/page headers */
  subtitle: "为工作空间增加完整的盘点能力。",

  /** Non-owner message on the unlock page */
  nonOwnerDescription:
    "请联系工作空间所有者，为组织启用盘点插件。",

  /** Bullet-point features for modals, unlock page, and emails */
  features: [
    "创建盘点并分配盘点人核对设备",
    "设置截止日期并实时跟踪进度",
    "使用二维码扫描快速核对设备",
    "生成详细的盘点报告",
  ],
} as const;
