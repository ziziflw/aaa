import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import type { Organization, Currency } from "@prisma/client";
import { useAtom, useAtomValue } from "jotai";
import { useActionData, useNavigation } from "react-router";
import { useZorm } from "react-zorm";
import { z } from "zod";
import { updateDynamicTitleAtom } from "~/atoms/dynamic-title-atom";
import { fileErrorAtom } from "~/atoms/file";
import { useSearchParams } from "~/hooks/search-params";
import { getCurrencyName, ISO_4217_CURRENCIES } from "~/utils/currency";
import { isFormProcessing } from "~/utils/form";
import { zodFieldIsRequired } from "~/utils/zod";
import { Form } from "../custom-form";
import { WorkspaceLogoField } from "./workspace-logo-field";
import FormRow from "../forms/form-row";
import { InnerLabel } from "../forms/inner-label";
import Input from "../forms/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../forms/select";
import { Button } from "../shared/button";
import { Card } from "../shared/card";
import { Spinner } from "../shared/spinner";

export const NewWorkspaceFormSchema = z.object({
  name: z.string().min(2, "名称不能少于 2 个字符"),
  currency: z.custom<Currency>(),
});

/** Pass props of the values to be used as default for the form fields */
interface Props {
  name?: Organization["name"];
  currency?: Organization["currency"];
  children?: string | ReactNode;
}

/**
 * Form for creating a workspace: name, logo and currency.
 *
 * @param props - Default values for the fields; `children` is only used to
 * decide whether the currency row keeps its bottom border.
 */
export const WorkspaceForm = ({ name, currency, children }: Props) => {
  const actionData = useActionData<{ error?: any }>();
  const [searchParams] = useSearchParams();
  const navigation = useNavigation();
  const zo = useZorm("NewQuestionWizardScreen", NewWorkspaceFormSchema);
  const disabled = isFormProcessing(navigation.state);
  const fileError = useAtomValue(fileErrorAtom);
  const [, updateTitle] = useAtom(updateDynamicTitleAtom);
  const nameFieldRef = useRef<HTMLInputElement>(null);

  const imageError =
    (actionData?.error?.additionalData?.field === "image"
      ? actionData?.error?.message
      : undefined) ?? fileError;

  useEffect(() => {
    const team = searchParams.get("team");
    if (!team && nameFieldRef.current) {
      nameFieldRef.current.focus();
    }
  }, [searchParams]);

  return (
    <Card className="w-full md:w-min">
      <Form
        ref={zo.ref}
        method="post"
        className="flex w-full flex-col gap-2"
        encType="multipart/form-data"
      >
        <FormRow
          rowLabel={"名称"}
          subHeading={
            "输入便于团队成员识别的工作空间名称。"
          }
          className="border-b-0 pb-[10px] pt-0"
          required={zodFieldIsRequired(NewWorkspaceFormSchema.shape.name)}
        >
          <Input
            label="名称"
            hideLabel
            name={zo.fields.name()}
            disabled={disabled}
            error={zo.errors.name()?.message}
            onChange={updateTitle}
            className="w-full"
            defaultValue={name || undefined}
            placeholder=""
            required={zodFieldIsRequired(NewWorkspaceFormSchema.shape.name)}
            ref={nameFieldRef}
          />
        </FormRow>

        <FormRow
          rowLabel={"主图"}
          className="border-b-0"
          subHeading={
            "用于展示工作空间的标识或图案，建议使用正方形图片。"
          }
        >
          <WorkspaceLogoField error={imageError} />
        </FormRow>

        <div>
          <FormRow
            rowLabel={"币种"}
            className={children ? "border-b-0" : ""}
            subHeading="选择工作空间使用的币种，支持所有 ISO 4217 货币。"
          >
            <InnerLabel hideLg>币种</InnerLabel>

            <Select
              defaultValue={currency || "CNY"}
              disabled={disabled}
              name={zo.fields.currency()}
            >
              <SelectTrigger className="px-3.5 py-3">
                <SelectValue placeholder="选择币种" />
              </SelectTrigger>
              <SelectContent
                position="popper"
                className="w-full min-w-[300px]"
                align="start"
              >
                <div className=" max-h-[320px] overflow-auto">
                  {ISO_4217_CURRENCIES.map((c) => (
                    <SelectItem value={c.code} key={c.code}>
                      <span className="mr-4 text-[14px] text-gray-700">
                        <span className="font-medium">{c.code}</span>
                        <span className="ml-2 text-gray-500">{getCurrencyName(c.code)}</span>
                      </span>
                    </SelectItem>
                  ))}
                </div>
              </SelectContent>
            </Select>
          </FormRow>
        </div>
        <div className="text-right">
          <Button type="submit" disabled={disabled}>
            {disabled ? <Spinner /> : "保存"}
          </Button>
        </div>
      </Form>
    </Card>
  );
};
