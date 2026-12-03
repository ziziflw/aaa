import FormRow from "~/components/forms/form-row";
import Input from "~/components/forms/input";

export function DescriptionField({
  description,
  fieldName,
  disabled,
  error,
}: {
  description: string | undefined;
  fieldName: string;
  disabled: boolean;
  error?: string;
}) {
  return (
    <FormRow
      rowLabel="Description"
      className="mobile-styling-only h-full border-b-0 p-0"
    >
      <Input
        label="描述"
        inputType="textarea"
        hideLabel
        name={fieldName}
        disabled={disabled}
        error={error}
        className="mobile-styling-only w-full p-0"
        defaultValue={description || undefined}
        placeholder="添加描述…"
      />
    </FormRow>
  );
}
