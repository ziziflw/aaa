import { useActionData } from "react-router";
import { useZorm } from "react-zorm";
import z from "zod";
import { useDisabled } from "~/hooks/use-disabled";
import type { getUserWithContact } from "~/modules/user/service.server";
import type { UserPageActionData } from "~/routes/_layout+/account-details.general";
import { getValidationErrors } from "~/utils/http";
import { zodFieldIsRequired } from "~/utils/zod";
import { Form } from "../custom-form";
import FormRow from "../forms/form-row";
import Input from "../forms/input";
import { Button } from "../shared/button";
import { Card } from "../shared/card";

export const UserContactDetailsFormSchema = z.object({
  phone: z.string().optional(),
  street: z.string().optional(),
  city: z.string().optional(),
  stateProvince: z.string().optional(),
  zipPostalCode: z.string().optional(),
  countryRegion: z.string().optional(),
});
export function UserContactDetailsForm({
  user,
}: {
  user: ReturnType<typeof getUserWithContact>;
}) {
  const zo = useZorm("UserContactDetailsForm", UserContactDetailsFormSchema);
  const actionData = useActionData<UserPageActionData>();
  const disabled = useDisabled();
  const isDisabled =
    disabled ||
    (user.sso && {
      reason: "You cannot edit your details when using SSO.",
    });
  const validationErrors = getValidationErrors<
    typeof UserContactDetailsFormSchema
  >(actionData?.error);

  return (
    <Card className="my-0">
      <div className="mb-6">
        <h3 className="text-text-lg font-semibold">联系信息</h3>
        <p className="text-sm text-gray-600">
          在这里更新联系方式和地址。工作空间内的其他成员可以看到这些信息，用于沟通联系。
        </p>
      </div>
      <Form method="post" ref={zo.ref} className="" replace>
        <FormRow
          rowLabel="电话"
          className="border-t"
          required={zodFieldIsRequired(
            UserContactDetailsFormSchema.shape.phone
          )}
        >
          <Input
            label="电话"
            type="tel"
            autoComplete="tel"
            hideLabel
            name={zo.fields.phone()}
            defaultValue={user?.contact?.phone || undefined}
            error={
              validationErrors?.phone?.message || zo.errors.phone()?.message
            }
            placeholder="+1 (555) 123-4567"
            required={zodFieldIsRequired(
              UserContactDetailsFormSchema.shape.phone
            )}
            disabled={isDisabled}
          />
        </FormRow>

        <FormRow
          rowLabel="街道地址"
          required={zodFieldIsRequired(
            UserContactDetailsFormSchema.shape.street
          )}
        >
          <Input
            label="街道"
            type="text"
            autoComplete="street-address"
            name={zo.fields.street()}
            defaultValue={user?.contact?.street || undefined}
            error={
              validationErrors?.street?.message || zo.errors.street()?.message
            }
            hideLabel
            placeholder="123 Main Street"
            required={zodFieldIsRequired(
              UserContactDetailsFormSchema.shape.street
            )}
            disabled={isDisabled}
          />
        </FormRow>

        <FormRow
          rowLabel="城市"
          required={zodFieldIsRequired(UserContactDetailsFormSchema.shape.city)}
        >
          <Input
            label="城市"
            type="text"
            hideLabel
            autoComplete="city"
            name={zo.fields.city()}
            defaultValue={user?.contact?.city || undefined}
            error={validationErrors?.city?.message || zo.errors.city()?.message}
            placeholder="San Francisco"
            required={zodFieldIsRequired(
              UserContactDetailsFormSchema.shape.city
            )}
            disabled={isDisabled}
          />
        </FormRow>

        <FormRow
          rowLabel="省/州及邮编"
          required={zodFieldIsRequired(
            UserContactDetailsFormSchema.shape.stateProvince
          )}
        >
          <div className="flex gap-6">
            <Input
              label="省/州"
              hideLabel
              autoComplete="state"
              type="text"
              name={zo.fields.stateProvince()}
              defaultValue={user?.contact?.stateProvince || undefined}
              error={
                validationErrors?.stateProvince?.message ||
                zo.errors.stateProvince()?.message
              }
              placeholder="California"
              required={zodFieldIsRequired(
                UserContactDetailsFormSchema.shape.stateProvince
              )}
              disabled={isDisabled}
            />
            <Input
              label="邮编"
              type="text"
              hideLabel
              autoComplete="postal-code"
              name={zo.fields.zipPostalCode()}
              defaultValue={user?.contact?.zipPostalCode || undefined}
              error={
                validationErrors?.zipPostalCode?.message ||
                zo.errors.zipPostalCode()?.message
              }
              placeholder="94102"
              required={zodFieldIsRequired(
                UserContactDetailsFormSchema.shape.zipPostalCode
              )}
              disabled={isDisabled}
            />
          </div>
        </FormRow>

        <FormRow
          rowLabel="国家/地区"
          className="border-b-0 pb-0"
          required={zodFieldIsRequired(
            UserContactDetailsFormSchema.shape.countryRegion
          )}
        >
          <Input
            label="国家/地区"
            type="text"
            hideLabel
            autoComplete="country"
            name={zo.fields.countryRegion()}
            defaultValue={user?.contact?.countryRegion || undefined}
            error={
              validationErrors?.countryRegion?.message ||
              zo.errors.countryRegion()?.message
            }
            placeholder="United States"
            required={zodFieldIsRequired(
              UserContactDetailsFormSchema.shape.countryRegion
            )}
            disabled={isDisabled}
          />
        </FormRow>

        <div className="text-right">
          <input type="hidden" name="type" value="updateUserContact" />
          <Button
            disabled={isDisabled}
            type="submit"
            name="intent"
            value="updateUserContact"
          >
            保存
          </Button>
        </div>
      </Form>
    </Card>
  );
}
