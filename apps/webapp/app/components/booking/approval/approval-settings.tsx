/**
 * Booking approval settings card.
 *
 * Two switches, one per requesting role: `requireApprovalForBase` and
 * `requireApprovalForSelfService`, both off by default (approval is opt-in per
 * workspace). Posts intent
 * `updateBookingApproval` on change, so there is no save button. Reservations
 * made while a switch is off are approved at write time, so turning one on
 * only affects new requests.
 *
 * @see {@link file://./../../../routes/_layout+/settings.bookings.tsx}
 */
import { useFetcher } from "react-router";
import { useZorm } from "react-zorm";
import z from "zod";
import FormRow from "~/components/forms/form-row";
import { Switch } from "~/components/forms/switch";
import { Card } from "~/components/shared/card";
import { useDisabled } from "~/hooks/use-disabled";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";

/**
 * Parses the switches' submission.
 *
 * An unchecked switch posts no field at all and a checked one posts the string
 * `"on"`, so each value is transformed to a boolean and defaults to false.
 */
const onOff = z
  .string()
  .transform((val) => val === "on")
  .default("false");

export const ApprovalSettingsSchema = z.object({
  requireApprovalForBase: onOff,
  requireApprovalForSelfService: onOff,
});

/**
 * Renders the two approval switches inside a settings card.
 *
 * @param props.header - Card title and optional sub-heading.
 * @param props.defaultValues - The workspace's current switches.
 * @returns The settings card element.
 */
export function ApprovalSettings({
  header,
  defaultValues,
}: {
  header: { title: string; subHeading?: string };
  defaultValues: {
    requireApprovalForBase: boolean;
    requireApprovalForSelfService: boolean;
  };
}) {
  const fetcher = useFetcher();
  const disabled = useDisabled(fetcher);

  const zo = useZorm("ApprovalSettingsForm", ApprovalSettingsSchema);

  // Bind each visually hidden label to its Switch through one shared id, so
  // the control has a programmatically associated accessible name.
  const baseField = zo.fields.requireApprovalForBase();
  const baseFieldId = `requireApprovalForBase-${baseField}`;
  const selfServiceField = zo.fields.requireApprovalForSelfService();
  const selfServiceFieldId = `requireApprovalForSelfService-${selfServiceField}`;

  return (
    <Card>
      <div className="mb-4 border-b pb-4">
        <h3 className="text-text-lg font-semibold">{header.title}</h3>
        {SHOW_DESCRIPTIVE_TEXT ? (
          <p className="text-sm text-gray-600">{header.subHeading}</p>
        ) : null}
      </div>
      <div>
        <fetcher.Form
          ref={zo.ref}
          method="post"
          onChange={(e) => void fetcher.submit(e.currentTarget)}
        >
          <FormRow
            rowLabel="普通用户提交预约申请"
            subHeading={
              <div>
                普通用户不能自行借出设备，需由管理员或设备管理员交付。关闭时预约立即生效；开启后预约变为“待审批”，管理员批准后才能借出，申请期间设备会保留。
              </div>
            }
            className="pt-0"
          >
            <div className="flex flex-col items-center gap-2">
              <Switch
                id={baseFieldId}
                name={baseField}
                disabled={disabled}
                defaultChecked={defaultValues.requireApprovalForBase}
                title="普通用户提交预约申请"
              />
              <label htmlFor={baseFieldId} className="sr-only text-gray-500">
                普通用户提交预约申请
              </label>
            </div>
          </FormRow>
          <FormRow
            rowLabel="自助用户提交预约申请"
            subHeading={
              <div>
                自助用户可自行借出和归还设备。关闭时预约立即生效；开启后需管理员或设备管理员先批准，之后仍由用户自行借出。
              </div>
            }
            className="border-b-0 pb-[10px]"
          >
            <div className="flex flex-col items-center gap-2">
              <Switch
                id={selfServiceFieldId}
                name={selfServiceField}
                disabled={disabled}
                defaultChecked={defaultValues.requireApprovalForSelfService}
                title="自助用户提交预约申请"
              />
              <label
                htmlFor={selfServiceFieldId}
                className="sr-only text-gray-500"
              >
                自助用户提交预约申请
              </label>
            </div>
          </FormRow>
          <input type="hidden" value="updateBookingApproval" name="intent" />
        </fetcher.Form>
      </div>
    </Card>
  );
}
