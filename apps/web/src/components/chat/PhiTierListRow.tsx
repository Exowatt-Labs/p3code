import { ProviderDriverKind } from "@t3tools/contracts";
import { CheckIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { ComboboxItem } from "../ui/combobox";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { phiTierLabel, type PhiPickerModel } from "./phiSimplePicker";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { isModelVendor, modelVendor } from "./modelVendor";
import { modelVendorIcon } from "./modelVendorIcons";

/**
 * exowatt: the logo of the company behind a simple-picker model: the vendor the policy names,
 * else the one its slug or label names, else Phi's.
 */
export const PhiVendorIcon = memo(function PhiVendorIcon(props: {
  model: Pick<PhiPickerModel, "slug" | "label" | "vendor">;
  className?: string;
}) {
  const { slug, label, vendor: policyVendor } = props.model;
  const vendor = isModelVendor(policyVendor) ? policyVendor : modelVendor({ slug, name: label });
  return (
    <ProviderInstanceIcon
      driverKind={ProviderDriverKind.make("phi")}
      displayName="Phi"
      icon={modelVendorIcon(vendor)}
      className="size-4"
      iconClassName={cn("size-4", props.className)}
    />
  );
});

/** One row of the simple Phi picker: a model under an effort tier, opening it with a heading. */
export const PhiTierListRow = memo(function PhiTierListRow(props: {
  index: number;
  itemKey: string;
  model: PhiPickerModel;
  tier: string;
  heading: string | null;
  isSelected: boolean;
  jumpLabel: string | null;
  disabledReason: string | null;
}) {
  const row = (
    <ComboboxItem
      hideIndicator
      selectedFill={false}
      index={props.index}
      value={props.itemKey}
      // Headings are visual; the tier names the row for screen readers.
      aria-label={`${props.model.label}, ${phiTierLabel(props.tier)}`}
      disabled={Boolean(props.disabledReason)}
      className={cn(
        "group relative w-full !min-w-0 max-w-full cursor-pointer",
        props.disabledReason &&
          "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
      )}
    >
      <PhiVendorIcon model={props.model} />
      <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
        <div className="min-w-0 truncate text-sm font-normal leading-snug">{props.model.label}</div>
        {props.isSelected ? <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
      </div>
      {props.jumpLabel ? <Kbd>{props.jumpLabel}</Kbd> : null}
    </ComboboxItem>
  );
  const item = props.disabledReason ? (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipPopup side="left" align="center">
        {props.disabledReason}
      </TooltipPopup>
    </Tooltip>
  ) : (
    row
  );
  if (props.heading === null) return item;
  return (
    <>
      <div
        aria-hidden="true"
        data-model-picker-tier={props.tier}
        className={cn(
          "flex h-7 items-end px-2 pb-1 text-xs text-muted-foreground",
          props.index === 0 && "h-5",
        )}
      >
        {props.heading}
      </div>
      {item}
    </>
  );
});
