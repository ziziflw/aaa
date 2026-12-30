import type { useLoaderData } from "react-router";
import DynamicSelect from "~/components/dynamic-select/dynamic-select";
import FormRow from "~/components/forms/form-row";
import type { ModelFilterItem } from "~/hooks/use-model-filters";
import type { NewBookingLoaderReturnType } from "~/routes/_layout+/bookings.new";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";
import { resolveTeamMemberName } from "~/utils/user";
import { translateValidationMessage } from "~/utils/translate-validation-message";

// Extract the team member type from the loader return type
export type TeamMemberType = ReturnType<
  typeof useLoaderData<NewBookingLoaderReturnType>
>["teamMembers"][number];

export function CustodianField({
  defaultTeamMember,
  disabled,
  userCanSeeCustodian,
  isNewBooking,
  error,
}: {
  defaultTeamMember: TeamMemberType | undefined;
  disabled: boolean;
  userCanSeeCustodian: boolean;
  isNewBooking?: boolean;
  error?: string;
}) {
  return (
    <FormRow rowLabel="保管人" className="mobile-styling-only border-b-0 p-0">
      <label
        className="mb-2.5 block font-medium text-gray-700"
        htmlFor="custodian"
      >
        <span className="required-input-label">保管人</span>
      </label>
      <DynamicSelect
        defaultValue={
          defaultTeamMember
            ? JSON.stringify({
                id: defaultTeamMember?.id,
                name: resolveTeamMemberName(defaultTeamMember),
                userId: defaultTeamMember?.userId,
              })
            : undefined
        }
        disabled={disabled}
        model={{
          name: "teamMember",
          queryKey: "name",
          deletedAt: null,
          // Who this BOOKING may be assigned to — not asset custody. BASE holds
          // `booking:create`, so it must be able to name itself here even
          // though it may never take custody of an asset. Without this the
          // endpoint would apply its stricter default and return nothing,
          // disagreeing with the `getTeamMemberForForm` seed.
          custodyPurpose: "booking-custodian",
        }}
        fieldName="custodian"
        contentLabel="团队成员"
        initialDataKey="teamMembersForForm"
        countKey="totalTeamMembers"
        placeholder="选择团队成员"
        allowClear
        closeOnSelect
        transformItem={(item: ModelFilterItem & { userId?: string }) => ({
          ...item,
          id: JSON.stringify({
            id: item.id,
            //If there is a user, we use its name, otherwise we use the name of the team member
            name: resolveTeamMemberName(item),
            userId: item?.userId,
          }),
        })}
        renderItem={(item) =>
          userCanSeeCustodian || isNewBooking
            ? resolveTeamMemberName(item, true)
            : "保密"
        }
      />

      {error ? (
        <div className="text-sm text-error-500">
          {translateValidationMessage(error)}
        </div>
      ) : null}
      {SHOW_DESCRIPTIVE_TEXT ? (
        <p className="mt-2 text-[14px] text-gray-600">
          在预约期间负责保管设备的人。
        </p>
      ) : null}
    </FormRow>
  );
}
