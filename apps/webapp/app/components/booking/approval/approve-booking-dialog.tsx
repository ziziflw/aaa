import { useReducer, type ReactNode } from "react";
import { BookingStatus, type Booking } from "@prisma/client";
import { z } from "zod";
import { useDisabled } from "~/hooks/use-disabled";
import { Dialog, DialogPortal } from "../../layout/dialog";
import { Button } from "../../shared/button";

export const ApproveBookingSchema = z.object({
  reviewedVersion: z.string().min(1).optional(),
});

type ApproveBookingDialogProps = {
  booking: Pick<Booking, "name" | "status"> & {
    requestVersion?: string | null;
  };
  trigger?: (openDialog: () => void) => ReactNode;
};

type DialogState = {
  isDialogOpen: boolean;
  isSubmitting: boolean;
};

type DialogAction =
  | { type: "open" }
  | { type: "submit" }
  | { type: "close"; isBusy: boolean };

const CLOSED: DialogState = { isDialogOpen: false, isSubmitting: false };

function dialogReducer(state: DialogState, action: DialogAction): DialogState {
  switch (action.type) {
    case "open":
      return { isDialogOpen: true, isSubmitting: false };
    case "submit":
      return { ...state, isSubmitting: true };
    case "close":
      return {
        isDialogOpen: false,
        isSubmitting: action.isBusy ? state.isSubmitting : false,
      };
  }
}

export default function ApproveBookingDialog({
  booking,
  trigger,
}: ApproveBookingDialogProps) {
  const [{ isDialogOpen, isSubmitting }, dispatch] = useReducer(
    dialogReducer,
    CLOSED
  );
  const isBusy = useDisabled();
  const disabled = isBusy || isSubmitting;

  function handleOpenDialog() {
    dispatch({ type: "open" });
  }

  function handleCloseDialog() {
    dispatch({ type: "close", isBusy });
  }

  return (
    <>
      {trigger ? (
        trigger(handleOpenDialog)
      ) : (
        <Button
          type="button"
          onClick={handleOpenDialog}
          disabled={
            booking.status !== BookingStatus.RESERVED || !booking.requestVersion
          }
          size="sm"
          className="grow"
        >
          通过
        </Button>
      )}
      <DialogPortal>
        <Dialog
          className="md:max-w-sm"
          open={isDialogOpen}
          onClose={handleCloseDialog}
          title={
            <div>
              <h3>通过预约申请</h3>
            </div>
          }
        >
          <div className="px-6 pb-4">
            <p className="mb-4">
              确定通过预约「
              <span className="font-bold">{booking.name}</span>
              」吗？保管人会收到邮件通知，随后该预约可以办理借出。
            </p>

            <form
              method="post"
              className="flex w-full items-center gap-4"
              onSubmit={() => dispatch({ type: "submit" })}
            >
              <input type="hidden" name="intent" value="approve-booking" />
              {booking.requestVersion ? (
                <input
                  type="hidden"
                  name="reviewedVersion"
                  value={booking.requestVersion}
                />
              ) : null}
              <Button
                variant="secondary"
                className="flex-1"
                type="button"
                onClick={handleCloseDialog}
              >
                取消
              </Button>
              <Button className="flex-1" type="submit" disabled={disabled}>
                通过
              </Button>
            </form>
          </div>
        </Dialog>
      </DialogPortal>
    </>
  );
}
