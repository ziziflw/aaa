import { useRef } from "react";
import { useActionData } from "react-router";
import { useZorm } from "react-zorm";
import z from "zod";
import { Form } from "~/components/custom-form";
import FormRow from "~/components/forms/form-row";
import Input from "~/components/forms/input";
import { Button } from "~/components/shared/button";
import { Card, CardTitle } from "~/components/shared/card";
import { Spinner } from "~/components/shared/spinner";
import { useDisabled } from "~/hooks/use-disabled";
import type { BookingSettingsActionData } from "~/routes/_layout+/settings.bookings";
import { getValidationErrors } from "~/utils/http";
import { handleActivationKeyPress } from "~/utils/keyboard";
import { BOOKING_SETTINGS_ANCHORS } from "~/utils/settings-card-anchors";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";

export const TimeSettingsSchema = z.object({
  bufferStartTime: z.coerce
    .number()
    .min(0, "Buffer must be at least 0 hours")
    .max(168, "Buffer cannot exceed 168 hours (7 days)"),
  maxBookingLength: z.coerce
    .number()
    .min(1, "Maximum booking length must be at least 1 hour")
    .max(8760, "Maximum booking length cannot exceed 8760 hours (1 year)")
    .optional()
    .or(z.literal("")),
  maxBookingLengthSkipClosedDays: z
    .string()
    .transform((val) => val === "on")
    .default("false"),
});

export function TimeSettings({
  header,
  defaultBufferValue = 0,
  defaultMaxLengthValue = null,
  defaultMaxBookingLengthSkipClosedDays = false,
}: {
  header: { title: string; subHeading?: string };
  defaultBufferValue: number;
  defaultMaxLengthValue: number | null;
  defaultMaxBookingLengthSkipClosedDays: boolean;
}) {
  const disabled = useDisabled();
  const zo = useZorm("EnableWorkingHoursForm", TimeSettingsSchema);
  const maxBookingLengthSkipClosedDaysRef = useRef<HTMLInputElement>(null);

  const actionData = useActionData<BookingSettingsActionData>();
  /** This handles server side errors in case client side validation fails */
  const validationErrors = getValidationErrors<typeof TimeSettingsSchema>(
    actionData?.error
  );

  return (
    <Card id={BOOKING_SETTINGS_ANCHORS.timeRestrictions}>
      <div className="mb-4 border-b pb-4">
        <CardTitle>{header.title}</CardTitle>
        {SHOW_DESCRIPTIVE_TEXT ? (
          <p className="text-sm text-gray-600">{header.subHeading}</p>
        ) : null}
      </div>
      <div>
        <Form ref={zo.ref} method="post">
          <FormRow
            rowLabel={`最短提前通知（小时）`}
            subHeading={
              <div>
                用户必须至少提前这么多小时预约。填 0 表示允许立即预约。此限制仅适用于<strong>自助用户</strong>和<strong>普通用户</strong>。
              </div>
            }
            className="border-b-0 pb-[10px] pt-0"
            required
          >
            <Input
              label="最短提前通知（小时）"
              hideLabel
              type="number"
              name={zo.fields.bufferStartTime()}
              disabled={disabled}
              defaultValue={defaultBufferValue}
              required
              title={"最短提前通知（小时）"}
              min={0}
              max={168}
              step={1}
              inputClassName="w-24"
              error={
                validationErrors?.bufferStartTime?.message ||
                zo.errors.bufferStartTime()?.message
              }
            />
          </FormRow>

          <FormRow
            rowLabel={`最长预约时长（小时）`}
            subHeading={
              <div>
                设置单次预约的最长时长；留空表示不限制，可避免过长预约。
              </div>
            }
            className="border-b-0 pb-[10px]"
          >
            <div className="flex flex-col">
              <Input
                label="最长预约时长（小时）"
                hideLabel
                type="number"
                name={zo.fields.maxBookingLength()}
                disabled={disabled}
                defaultValue={defaultMaxLengthValue || ""}
                placeholder="不限"
                title={"最长预约时长（小时）"}
                min={1}
                max={8760}
                step={1}
                inputClassName="w-24"
                error={
                  validationErrors?.maxBookingLength?.message ||
                  zo.errors.maxBookingLength()?.message
                }
              />
              <div className="mt-2 flex items-center gap-2">
                <Input
                  id="maxBookingLengthSkipClosedDays"
                  label="跳过闭馆日"
                  hideLabel
                  type="checkbox"
                  name={zo.fields.maxBookingLengthSkipClosedDays()}
                  disabled={disabled}
                  defaultChecked={
                    defaultMaxBookingLengthSkipClosedDays || false
                  }
                  title={"跳过闭馆日"}
                  error={
                    validationErrors?.maxBookingLengthSkipClosedDays?.message ||
                    zo.errors.maxBookingLengthSkipClosedDays()?.message
                  }
                  className="inline-block w-[18px]"
                  inputClassName="px-[9px]"
                  ref={maxBookingLengthSkipClosedDaysRef}
                />
                <span
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (maxBookingLengthSkipClosedDaysRef.current) {
                      maxBookingLengthSkipClosedDaysRef.current.click();
                    }
                  }}
                  onKeyDown={handleActivationKeyPress(() => {
                    if (maxBookingLengthSkipClosedDaysRef.current) {
                      maxBookingLengthSkipClosedDaysRef.current.click();
                    }
                  })}
                  className="cursor-default"
                >
                  跳过闭馆日
                </span>
              </div>
              <p className="mt-1 text-sm text-gray-500">计算时不考虑闭馆日。</p>
            </div>
          </FormRow>

          <div className="text-right">
            <Button
              type="submit"
              disabled={disabled}
              value="updateTimeSettings"
              name="intent"
            >
              {disabled ? <Spinner /> : "保存设置"}
            </Button>
          </div>
        </Form>
      </div>
    </Card>
  );
}
