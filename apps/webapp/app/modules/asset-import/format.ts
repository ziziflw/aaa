/**
 * Asset import number formatting
 *
 * Shared by the import screens, the floating progress card and the assets
 * list notice so every count reads the same way ("1 asset", "5,000 assets").
 * Client-safe: no server imports.
 */

/**
 * Formats a count with thousands separators.
 *
 * @param count - Any non-negative integer
 * @returns The count as "5,000"
 */
export function formatCount(count: number): string {
  return count.toLocaleString("en-US");
}

/**
 * Formats a count followed by "台设备".
 *
 * @param count - Number of assets
 * @returns "1 台设备" or "5,000 台设备"
 */
export function formatAssetCount(count: number): string {
  return `${formatCount(count)} 台设备`;
}

/**
 * Formats a count followed by "行".
 *
 * @param count - Number of rows
 * @returns "1 行" or "12 行"
 */
export function formatRowCount(count: number): string {
  return `${formatCount(count)} 行`;
}
