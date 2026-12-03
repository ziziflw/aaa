/**
 * Import mapping: the Shelf fields a spreadsheet column can map to.
 *
 * Client-safe on purpose: the mapping review dropdown renders this list, so it
 * cannot import `ASSET_CSV_HEADERS` from the server-only asset utils. The two
 * lists must name the same headers (minus `id`, which the create importer
 * accepts but never reads); `fields.test.ts` fails when they drift.
 *
 * @see {@link file://./../asset/utils.server.ts} `ASSET_CSV_HEADERS`
 * @see {@link file://./heuristics.ts} the rule-based matcher
 */

/** One importable Shelf field, as the mapping review shows it. */
export type ImportField = {
  /** The exact CSV header the importer reads. */
  name: string;
  /** Plain-language name shown in the dropdown. */
  label: string;
  /** One-line hint about the values the importer accepts. */
  hint: string;
  /** Barcode columns need the barcode add-on. */
  requiresBarcodes?: boolean;
};

/**
 * Every header the create importer reads, in dropdown order.
 * `name` values must match `ASSET_CSV_HEADERS` exactly (case-sensitive).
 */
export const IMPORT_FIELDS = [
  { name: "title", label: "标题", hint: "设备名称" },
  { name: "description", label: "描述", hint: "自由文本" },
  {
    name: "category",
    label: "分类",
    hint: "分类名称，不存在时自动创建",
  },
  {
    name: "location",
    label: "位置",
    hint: "位置名称，不存在时自动创建",
  },
  {
    name: "custodian",
    label: "保管人",
    hint: "设备保管人，不存在时自动创建",
  },
  {
    name: "tags",
    label: "标签",
    hint: "逗号分隔的标签名，不存在时自动创建",
  },
  { name: "kit", label: "套件", hint: "套件名称，不存在时自动创建" },
  {
    name: "valuation",
    label: "价值",
    hint: "不带货币符号的数值",
  },
  {
    name: "bookable",
    label: "可预约",
    hint: "no 表示关闭预约，其他值保持开启",
  },
  {
    name: "imageUrl",
    label: "图片 URL",
    hint: "可公开访问的图片链接",
  },
  {
    name: "assetModel",
    label: "设备型号",
    hint: "型号名称，不存在时自动创建",
  },
  {
    name: "qrId",
    label: "Shelf 二维码 ID",
    hint: "已存在且未关联的 Shelf 二维码",
  },
  {
    name: "type",
    label: "设备类型",
    hint: "INDIVIDUAL 或 QUANTITY_TRACKED",
  },
  {
    name: "quantity",
    label: "数量",
    hint: "整数；大于 1 时类型必须为 QUANTITY_TRACKED",
  },
  {
    name: "minQuantity",
    label: "低库存提醒阈值",
    hint: "整数，仅用于按数量跟踪的设备",
  },
  {
    name: "unitOfMeasure",
    label: "计量单位",
    hint: "例如箱、升、千克",
  },
  {
    name: "consumptionType",
    label: "消耗类型",
    hint: "ONE_WAY 或 TWO_WAY，仅用于按数量跟踪的设备",
  },
  {
    name: "barcode_Code128",
    label: "条码（Code 128）",
    hint: "4 到 40 个字符",
    requiresBarcodes: true,
  },
  {
    name: "barcode_Code39",
    label: "条码（Code 39）",
    hint: "4 到 43 个字母或数字",
    requiresBarcodes: true,
  },
  {
    name: "barcode_DataMatrix",
    label: "条码（DataMatrix）",
    hint: "4 到 100 个字母或数字",
    requiresBarcodes: true,
  },
  {
    name: "barcode_ExternalQR",
    label: "条码（外部二维码）",
    hint: "现有二维码标签中的任意文本或 URL",
    requiresBarcodes: true,
  },
  {
    name: "barcode_EAN13",
    label: "条码（EAN-13）",
    hint: "13 位数字",
    requiresBarcodes: true,
  },
] as const satisfies readonly ImportField[];

/** A header the create importer reads, as a type. */
export type AssetCsvHeader = (typeof IMPORT_FIELDS)[number]["name"];

/** All importable header names, for Zod enums and membership checks. */
export const IMPORT_FIELD_NAMES = IMPORT_FIELDS.map((field) => field.name) as [
  AssetCsvHeader,
  ...AssetCsvHeader[],
];

const IMPORT_FIELD_NAME_SET = new Set<string>(IMPORT_FIELD_NAMES);

/**
 * Narrows a string to a header the create importer reads.
 *
 * @param name - Candidate header, compared case-sensitively
 * @returns Whether `name` is an importable Shelf field
 */
export function isAssetCsvHeader(name: string): name is AssetCsvHeader {
  return IMPORT_FIELD_NAME_SET.has(name);
}

/**
 * Looks up the dropdown entry for a header.
 *
 * @param name - An importable header
 * @returns The field's label and hint
 */
export function getImportField(name: AssetCsvHeader): ImportField {
  return IMPORT_FIELDS.find((field) => field.name === name) as ImportField;
}
