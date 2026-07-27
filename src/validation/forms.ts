import { z } from "zod";

export const accountTypes = ["checking", "savings", "credit_card", "loan", "cash", "other"] as const;
export const categoryTypes = ["income", "expense", "debt", "other"] as const;
export const transactionStatuses = ["entered", "pending", "cleared", "void"] as const;
export const commitmentFrequencies = ["once", "weekly", "biweekly", "monthly", "quarterly", "yearly"] as const;
export const commitmentKinds = ["transaction", "transfer"] as const;
export const tagColors = ["gray", "blue", "green", "teal", "purple", "pink", "red", "orange", "yellow"] as const;

const optionalText = z.string().trim().transform((value) => value || null);
const requiredText = (field: string) => z.string().trim().min(1, `${field} is required.`);
const numberFromForm = (field: string) =>
  z.coerce.number({ invalid_type_error: `${field} must be a valid number.` }).finite(`${field} must be a valid number.`);
const optionalUuid = z.preprocess(
  (value) => (value === "" || value === undefined ? null : value),
  z.string().uuid().nullable()
);
const checkboxBoolean = z.preprocess(
  (value) => value === true || value === "true" || value === "on" || value === "1",
  z.boolean()
);
const requiredDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A valid date is required.");
const validCalendarDate = (value: string) => {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

export const accountSchema = z.object({
  name: requiredText("Name"),
  type: z.enum(accountTypes),
  startingInformationBalance: numberFromForm("Starting balance").default(0),
  startingInformationDate: requiredDate.refine(validCalendarDate, "A valid starting date is required."),
  startingInformationNotes: optionalText,
  displayOrder: z.coerce.number().int().default(0),
  notes: optionalText
});

export const categorySchema = z.object({
  name: requiredText("Name"),
  type: z.enum(categoryTypes)
});

export const payeeSchema = z.object({
  name: requiredText("Payee name"),
  notes: optionalText
});

export const tagSchema = z.object({
  name: requiredText("Tag name"),
  color: z.enum(tagColors).default("gray"),
  description: optionalText
});

export const transactionSchema = z.object({
  date: requiredDate.refine(validCalendarDate, "A valid transaction date is required."),
  amount: numberFromForm("Amount").refine((value) => value !== 0, "Amount cannot be zero."),
  accountId: optionalUuid,
  payeeId: optionalUuid,
  description: optionalText,
  categoryId: optionalUuid,
  status: z.enum(transactionStatuses),
  notes: optionalText
}).refine((value) => Boolean(value.payeeId || value.description), {
  message: "Payee or Description is required.",
  path: ["description"]
});

export const savedTransactionSchema = z.object({
  name: requiredText("Name"),
  accountId: z.string().uuid("An account is required."),
  payeeId: optionalUuid,
  categoryId: optionalUuid,
  defaultAmount: z.preprocess(
    (value) => (value === "" || value === undefined ? null : value),
    numberFromForm("Default amount").refine((value) => value !== 0, "Default amount cannot be zero.").nullable()
  ),
  description: optionalText,
  notes: optionalText,
  displayOrder: z.coerce.number().int().default(0)
}).refine((value) => Boolean(value.payeeId || value.description), {
  message: "Payee or Description is required.",
  path: ["description"]
});

export const reconciliationSchema = z.object({
  statementDate: requiredDate.refine(validCalendarDate, "A valid statement date is required."),
  endingBalance: numberFromForm("Ending balance"),
  notes: optionalText,
  selectedTransactionIds: z.preprocess((value) => {
    if (value === undefined || value === "") return [];
    return Array.isArray(value) ? value : [value];
  }, z.array(z.string().uuid()))
});

export const transferSchema = z
  .object({
    date: requiredDate.refine(validCalendarDate, "A valid transfer date is required."),
    amount: numberFromForm("Amount").refine((value) => value !== 0, "Amount cannot be zero."),
    sourceAccountId: z.string().uuid("A source account is required."),
    destinationAccountId: z.string().uuid("A destination account is required."),
    status: z.enum(["entered", "pending", "cleared"]),
    notes: optionalText
  })
  .refine((value) => value.sourceAccountId !== value.destinationAccountId, {
    message: "Source and destination accounts must be different.",
    path: ["destinationAccountId"]
  });

export const accountForecastPayoffRuleSchema = z
  .object({
    active: checkboxBoolean,
    sourceAccountId: optionalUuid,
    unusedPaymentTransferAccountId: optionalUuid,
    monthlyPaymentDay: z.coerce
      .number({ invalid_type_error: "Monthly payment day must be a valid number." })
      .int("Monthly payment day must be a whole number.")
      .min(1, "Monthly payment day must be between 1 and 31.")
      .max(31, "Monthly payment day must be between 1 and 31.")
      .default(1),
    maximumPayment: z.preprocess(
      (value) => (value === "" || value === undefined ? null : value),
      numberFromForm("Maximum payment").positive("Maximum payment must be greater than zero.").nullable()
    ),
    startDate: z.preprocess(
      (value) => (value === "" || value === undefined ? null : value),
      requiredDate.refine(validCalendarDate, "A valid start date is required.").nullable()
    ),
    endDate: z.preprocess(
      (value) => (value === "" || value === undefined ? null : value),
      requiredDate.refine(validCalendarDate, "A valid end date is required.").nullable()
    )
  })
  .refine((value) => !value.active || Boolean(value.sourceAccountId), {
    message: "Paid from account is required when the payoff rule is enabled.",
    path: ["sourceAccountId"]
  })
  .refine((value) => !value.active || value.maximumPayment !== null, {
    message: "Maximum payment is required when the payoff rule is enabled.",
    path: ["maximumPayment"]
  })
  .refine((value) => !value.active || Boolean(value.startDate), {
    message: "Start date is required when the payoff rule is enabled.",
    path: ["startDate"]
  })
  .refine((value) => !value.endDate || !value.startDate || value.endDate >= value.startDate, {
    message: "End date cannot be before start date.",
    path: ["endDate"]
  });

export const futureCommitmentSchema = z
  .object({
    kind: z.enum(commitmentKinds).default("transaction"),
    name: requiredText("Name"),
    payeeId: optionalUuid,
    categoryId: optionalUuid,
    accountId: optionalUuid,
    transferFromAccountId: optionalUuid,
    transferToAccountId: optionalUuid,
    amount: numberFromForm("Amount").refine((value) => value !== 0, "Amount cannot be zero."),
    frequency: z.enum(commitmentFrequencies),
    nextDueDate: requiredDate.refine(validCalendarDate, "A valid next due date is required."),
    startDate: requiredDate.refine(validCalendarDate, "A valid start date is required."),
    endDate: z.preprocess(
      (value) => (value === "" || value === undefined ? null : value),
      requiredDate.refine(validCalendarDate, "A valid end date is required.").nullable()
    ),
    notes: optionalText,
    active: checkboxBoolean
  })
  .refine((value) => !value.endDate || value.endDate >= value.startDate, {
    message: "End date cannot be before start date.",
    path: ["endDate"]
  })
  .refine((value) => value.nextDueDate >= value.startDate, {
    message: "Next due date cannot be before start date.",
    path: ["nextDueDate"]
  })
  .refine((value) => !value.endDate || value.nextDueDate <= value.endDate, {
    message: "Next due date cannot be after end date.",
    path: ["nextDueDate"]
  })
  .refine((value) => value.kind !== "transaction" || Boolean(value.accountId), {
    message: "From account is required.",
    path: ["accountId"]
  })
  .refine((value) => value.kind !== "transfer" || Boolean(value.transferFromAccountId), {
    message: "From account is required for transfer commitments.",
    path: ["transferFromAccountId"]
  })
  .refine((value) => value.kind !== "transfer" || Boolean(value.transferToAccountId), {
    message: "To account is required for transfer commitments.",
    path: ["transferToAccountId"]
  })
  .refine((value) => value.kind !== "transfer" || value.transferFromAccountId !== value.transferToAccountId, {
    message: "From and To accounts must be different.",
    path: ["transferToAccountId"]
  });

export const commitmentEntrySchema = z.object({
  accountId: optionalUuid,
  date: requiredDate.refine(validCalendarDate, "A valid transaction date is required."),
  amount: numberFromForm("Amount").refine((value) => value !== 0, "Amount cannot be zero."),
  notes: optionalText
});

export const firstValidationMessage = (error: z.ZodError) =>
  error.issues[0]?.message ?? "Please correct the highlighted form fields.";
