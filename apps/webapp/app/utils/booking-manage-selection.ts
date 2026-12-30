import type { ListItemData } from "~/components/list/list-item";

/**
 * Selection staged in one of the booking picker tabs and carried to its
 * sibling tab through router state.
 *
 * The assets and kits pickers are separate routes, but they are shown as tabs
 * of the same dialog. Their selections live in the shared bulk-selection atom,
 * which is reset on every pathname change. Passing the staged selections in
 * location state lets the tabs switch without losing work or blocking the
 * switch with an "unsaved changes" prompt.
 */
export type BookingManageSelectionState = {
  /** Asset rows the operator has ticked on the devices tab. */
  assetSelection?: ListItemData[];
  /** Quantity-tracked asset quantities staged on the devices tab. */
  assetQuantities?: Record<string, number>;
  /** Kit rows the operator has ticked on the kits tab. */
  kitSelection?: ListItemData[];
};

/**
 * Reads only the known selection fields from an arbitrary router state value.
 *
 * @param state - `useLocation().state`
 * @returns The staged selection, with unknown or malformed fields omitted
 */
export function readBookingManageSelectionState(
  state: unknown
): BookingManageSelectionState {
  if (!state || typeof state !== "object") return {};

  const value = state as Partial<BookingManageSelectionState>;
  return {
    assetSelection: Array.isArray(value.assetSelection)
      ? value.assetSelection
      : undefined,
    assetQuantities:
      value.assetQuantities &&
      typeof value.assetQuantities === "object" &&
      !Array.isArray(value.assetQuantities)
        ? value.assetQuantities
        : undefined,
    kitSelection: Array.isArray(value.kitSelection)
      ? value.kitSelection
      : undefined,
  };
}
