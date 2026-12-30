/**
 * Adjust Model Reservation Dialog
 *
 * Changes how many units of one `AssetModel` a booking reserves. Submits to
 * `/api/bookings/:bookingId/model-requests` via a fetcher, the same endpoint
 * the Models tab's inline editor posts to.
 *
 * The reason this exists beside that tab is timing: the moment an operator
 * learns a reserved unit is damaged, lost, or was never collected is usually
 * while the booking is out, standing at the shelf — and the reservation keeps
 * holding those units against every overlapping booking until it comes down.
 * So the control belongs on the reservation row itself, wherever it is shown.
 *
 * Floor: units already assigned to the booking cannot be reserved away, so the
 * lowest the quantity can go is `fulfilledQuantity`. Setting exactly that
 * releases everything still unassigned and closes the reservation out.
 *
 * No ceiling is offered here. This surface carries no per-model availability
 * (the booking overview does not load it), and a guessed cap is worse than
 * none: the server owns the pool and answers with the real headroom, which is
 * surfaced inline.
 *
 * @see {@link file://./model-request-row-actions-dropdown.tsx} — the row menu
 * @see {@link file://./adjust-booking-asset-quantity-dialog.tsx} — sibling for
 *   concrete quantity-tracked assets
 * @see {@link file://../../routes/api+/bookings.$bookingId.model-requests.ts}
 */

import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import Input from "~/components/forms/input";
import { Button } from "~/components/shared/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "~/components/shared/modal";
import { useAutoFocus } from "~/hooks/use-auto-focus";
import { useDisabled } from "~/hooks/use-disabled";
import { isFormProcessing } from "~/utils/form";

/** Props for {@link AdjustModelReservationDialog}. */
export interface AdjustModelReservationDialogProps {
  /** The booking being edited — builds the API endpoint URL. */
  bookingId: string;
  /** The reserved model. */
  assetModelId: string;
  /** The model's name, shown for context. */
  modelName: string;
  /** Units currently reserved (pre-fills the input). */
  quantity: number;
  /** Units already assigned to a concrete asset — the floor. */
  fulfilledQuantity: number;
  /** Trigger element. Omit when driving the dialog with `open`. */
  trigger?: ReactNode;
  /** Controlled open state. */
  open?: boolean;
  /** Controlled open-change callback. */
  onOpenChange?: (open: boolean) => void;
}

/**
 * Dialog for changing a booking's reserved quantity of one asset model.
 *
 * @param props - See {@link AdjustModelReservationDialogProps}.
 * @returns The dialog, wrapped around `trigger` when one is supplied.
 */
export function AdjustModelReservationDialog({
  bookingId,
  assetModelId,
  modelName,
  quantity,
  fulfilledQuantity,
  trigger,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}: AdjustModelReservationDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (isControlled) {
        controlledOnOpenChange?.(next);
      } else {
        setInternalOpen(next);
      }
    },
    [isControlled, controlledOnOpenChange]
  );

  const fetcher = useFetcher({
    key: `booking-model-request-update-${assetModelId}`,
  });
  const disabled = useDisabled(fetcher);
  const isSubmitting = isFormProcessing(fetcher.state);
  // Replaces `autoFocus` (jsx-a11y/no-autofocus) while keeping the intentional
  // modal-open focus. The hook defers past the Radix portal mount and
  // re-focuses on every closed → open flip.
  const quantityInputRef = useAutoFocus<HTMLInputElement>({ when: open });

  /**
   * The lowest quantity the server will accept. A reservation always holds at
   * least one unit, so a request nothing has been assigned to floors at 1 —
   * releasing that one is a cancellation, which the row's Remove item does.
   */
  const floor = Math.max(1, fulfilledQuantity);
  const unassigned = Math.max(0, quantity - fulfilledQuantity);
  /**
   * Offered only once something has been assigned. With nothing assigned the
   * whole reservation is unassigned, and releasing all of it means removing
   * the row rather than reducing it.
   */
  const canReleaseUnassigned = fulfilledQuantity > 0 && unassigned > 0;

  const [value, setValue] = useState(String(quantity));
  const [clientError, setClientError] = useState<string | null>(null);
  /**
   * The last refusal this dialog actually received.
   *
   * Held in state rather than read off `fetcher.data`, because a keyed fetcher
   * hands back its final result for as long as it stays mounted: reading it
   * directly would re-show a refusal the operator already dealt with the next
   * time they open the dialog.
   */
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Each opening starts from what the booking reserves now, not from whatever
  // was typed and abandoned last time — including after a rejected submit.
  useEffect(() => {
    if (open) {
      setValue(String(quantity));
      setClientError(null);
      setSubmitError(null);
    }
  }, [open, quantity]);

  /**
   * Acts on the moment a submission FINISHES, never on the result sitting in
   * the fetcher.
   *
   * The same keyed-fetcher persistence applies to closing: a dialog that
   * closed on "there is a successful result" would slam shut the instant it
   * reopened, because the successful result from last time is still there.
   * Only the busy → idle edge means "the server has just answered me".
   */
  const wasBusyRef = useRef(false);
  useEffect(() => {
    const busy = fetcher.state !== "idle";

    if (wasBusyRef.current && !busy) {
      // A non-null VALUE, never `"error" in data`: the route's `payload()`
      // helper stamps `error: null` onto every success, so the key is always
      // present and its presence says nothing.
      const rejection = fetcher.data?.error as { message?: string } | null;

      if (rejection != null) {
        setSubmitError(
          rejection.message ?? "保存预留失败，请重试。"
        );
      } else {
        // Revalidation brings the new quantity back to the row underneath.
        setSubmitError(null);
        setOpen(false);
      }
    }

    wasBusyRef.current = busy;
  }, [fetcher.state, fetcher.data, setOpen]);

  function handleSubmit() {
    const parsed = Number(value);

    if (!Number.isInteger(parsed) || parsed < 1) {
      setClientError("请输入大于等于 1 的整数。");
      return;
    }

    if (parsed < floor) {
      setClientError(
        `${fulfilledQuantity} 台设备已分配到这个预约，因此最低只能设为 ${floor}。`
      );
      return;
    }

    setClientError(null);
    setSubmitError(null);
    void fetcher.submit(
      { assetModelId, quantity: String(parsed) },
      {
        method: "POST",
        action: `/api/bookings/${bookingId}/model-requests`,
      }
    );
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      {trigger ? (
        <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      ) : null}

      <AlertDialogContent onEscapeKeyDown={() => setOpen(false)}>
        <AlertDialogHeader>
          <AlertDialogTitle>调整预留数量</AlertDialogTitle>
          <AlertDialogDescription>
            设置本次预约为“{modelName}”预留多少台。释放的数量会回到可预约库存，供该时间段内其他预约使用。
          </AlertDialogDescription>
        </AlertDialogHeader>

        {/* Submission always runs through `handleSubmit`, so pressing Enter
            in the field is checked against the floor exactly like the Save
            button rather than posting the raw form. */}
        <fetcher.Form
          method="POST"
          action={`/api/bookings/${bookingId}/model-requests`}
          onSubmit={(event) => {
            event.preventDefault();
            handleSubmit();
          }}
        >
          <input type="hidden" name="assetModelId" value={assetModelId} />

          <div className="flex flex-col gap-4">
            <Input
              ref={quantityInputRef}
              name="quantity"
              type="number"
              label="预留数量"
              min={floor}
              step={1}
              required
              value={value}
              error={clientError || submitError || undefined}
              onChange={(event) => {
                setValue(event.currentTarget.value);
                setClientError(null);
              }}
            />

            <div className="-mt-2 flex flex-col gap-1">
              <p className="text-xs text-gray-500">
                已分配 {fulfilledQuantity} / {quantity} 台。
                {fulfilledQuantity > 0
                  ? ` 该预留不能低于 ${fulfilledQuantity}。`
                  : null}
              </p>

              {canReleaseUnassigned ? (
                <Button
                  type="button"
                  variant="link"
                  className="justify-start text-xs font-medium"
                  onClick={() => {
                    setValue(String(fulfilledQuantity));
                    setClientError(null);
                  }}
                >
                  释放尚未分配的 {unassigned} 台
                </Button>
              ) : null}
            </div>
          </div>
        </fetcher.Form>

        <AlertDialogFooter className="mt-4 gap-2">
          <AlertDialogCancel asChild>
            <Button type="button" variant="secondary" disabled={isSubmitting}>
              取消
            </Button>
          </AlertDialogCancel>

          <Button
            type="button"
            variant="primary"
            onClick={handleSubmit}
            disabled={disabled}
          >
            {isSubmitting ? "保存中…" : "保存"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
