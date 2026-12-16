/**
 * Archive Messages
 *
 * The success messages for archiving and reinstating assets, single and bulk.
 * Pure, so both routes word the same outcome the same way and the wording is
 * tested without a request.
 *
 * @see {@link file://./../../routes/_layout+/assets.$assetId.tsx} single archive
 * @see {@link file://./../../routes/api+/assets.bulk-archive.ts} bulk archive
 */

/** A draft booking that still holds an archived asset. */
type DraftBooking = { id: string; name: string };

/** How many draft bookings a message names before summarising the rest. */
const NAMED_DRAFTS = 2;

/**
 * The sentence that tells the archiver a draft still holds what they archived.
 * The draft can't be reserved until the asset is removed or reinstated, and
 * its owner would otherwise find out only at Reserve.
 *
 * @param drafts - Draft bookings holding the archived assets
 * @param count - How many assets were archived, for "it" or "they"
 * @returns A leading-space sentence, or "" when no draft holds them
 */
export function draftBookingsNote(drafts: DraftBooking[], count = 1): string {
  if (drafts.length === 0) return "";

  const named = drafts.slice(0, NAMED_DRAFTS).map((d) => `"${d.name}"`);
  const rest = drafts.length - named.length;
  const list =
    rest > 0 ? `${named.join(", ")} and ${rest} more` : named.join(" and ");

  return drafts.length === 1
    ? ` 有 ${count} 台设备仍在草稿预约 ${list} 中，移除前该借用无法提交预留。`
    : ` 有 ${count} 台设备仍在 ${drafts.length} 个草稿预约（${list}）中，移除前这些借用无法提交预留。`;
}

/**
 * Title, message and tone for a bulk archive or reinstate.
 *
 * A run that changed nothing is not a success, so it does not get the green
 * "archived" toast: it says nothing changed and why rows are skipped.
 *
 * @param args.action - "archive" or "reinstate"
 * @param args.changed - Assets archived or reinstated by this run
 * @param args.skipped - Selected assets left as they were
 * @param args.draftBookings - Drafts holding the archived assets (archive only)
 */
export function bulkArchiveResultMessage({
  action,
  changed,
  skipped,
  draftBookings = [],
}: {
  action: "archive" | "reinstate";
  changed: number;
  skipped: number;
  draftBookings?: DraftBooking[];
}): { title: string; message: string; success: boolean } {
  const verb = action === "archive" ? "归档" : "恢复";
  const skipReason =
    action === "archive"
      ? "已借出、处于保管中、在已预留或已借出的借用中、按数量跟踪，或已归档"
      : "未归档，或所在套装处于保管/借出状态";

  if (changed === 0) {
    return {
      title: action === "archive" ? "未归档任何设备" : "未恢复任何设备",
      message: `所选 ${skipped} 台设备都无法${verb}（${skipReason}）。`,
      success: false,
    };
  }

  const counts =
    skipped > 0
      ? `${changed} 台已${verb}，${skipped} 台跳过（${skipReason}）。`
      : `${changed} 台设备已${verb}。`;

  return {
    title: action === "archive" ? "设备已归档" : "设备已恢复",
    message: `${counts}${
      action === "archive" ? draftBookingsNote(draftBookings, changed) : ""
    }`,
    success: true,
  };
}
