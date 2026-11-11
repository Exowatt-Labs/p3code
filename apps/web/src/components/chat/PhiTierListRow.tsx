import { ProviderDriverKind } from "@t3tools/contracts";
import { CheckIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { ComboboxItem } from "../ui/combobox";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { phiTierLabel, type PhiPickerModel } from "./phiSimplePicker";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

// exowatt: a model's company logo is the mark of the provider P3 already draws for it.
const VENDOR_ICONS = {
  anthropic: { driverKind: ProviderDriverKind.make("claudeAgent"), name: "Anthropic" },
  openai: { driverKind: ProviderDriverKind.make("codex"), name: "OpenAI" },
} as const;
const PHI_ICON = { driverKind: ProviderDriverKind.make("phi"), name: "Phi" };

const vendorIcon = (vendor: string | null) =>
  vendor === "anthropic" || vendor === "openai" ? VENDOR_ICONS[vendor] : PHI_ICON;

/** The logo of the company behind a simple-picker model: Anthropic, OpenAI, else Phi's. */
export const PhiVendorIcon = memo(function PhiVendorIcon(props: {
  vendor: string | null;
  className?: string;
}) {
  const icon = vendorIcon(props.vendor);
  return (
    <ProviderInstanceIcon
      driverKind={icon.driverKind}
      displayName={icon.name}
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
      <PhiVendorIcon vendor={props.model.vendor} />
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
