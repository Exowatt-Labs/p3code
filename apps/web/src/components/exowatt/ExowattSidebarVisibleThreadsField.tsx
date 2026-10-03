import {
  MAX_SIDEBAR_THREAD_PREVIEW_COUNT,
  MIN_SIDEBAR_THREAD_PREVIEW_COUNT,
  type SidebarThreadPreviewCount,
} from "@t3tools/contracts/settings";
import { useCallback } from "react";

import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";

export function clampExowattSidebarThreadPreviewCount(value: number): SidebarThreadPreviewCount {
  return Math.min(
    MAX_SIDEBAR_THREAD_PREVIEW_COUNT,
    Math.max(MIN_SIDEBAR_THREAD_PREVIEW_COUNT, value),
  ) as SidebarThreadPreviewCount;
}

/** Upstream's "Visible threads" stepper, lifted out of the legacy sort menu. */
export function ExowattSidebarVisibleThreadsField({
  value,
  onChange,
}: {
  readonly value: SidebarThreadPreviewCount;
  readonly onChange: (count: SidebarThreadPreviewCount) => void;
}) {
  const handleValueChange = useCallback(
    (nextValue: number | null) => {
      if (nextValue === null) {
        return;
      }
      const clampedValue = clampExowattSidebarThreadPreviewCount(nextValue);
      if (clampedValue !== value) {
        onChange(clampedValue);
      }
    },
    [onChange, value],
  );

  return (
    <NumberField
      aria-label="Visible thread count"
      className="w-28"
      max={MAX_SIDEBAR_THREAD_PREVIEW_COUNT}
      min={MIN_SIDEBAR_THREAD_PREVIEW_COUNT}
      onValueChange={handleValueChange}
      size="sm"
      step={1}
      value={value}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement
          aria-label="Decrease visible thread count"
          className="[&_svg]:size-3.5"
        />
        <NumberFieldInput
          aria-label="Visible thread count"
          inputMode="numeric"
          onKeyDownCapture={(event) => {
            event.stopPropagation();
          }}
        />
        <NumberFieldIncrement
          aria-label="Increase visible thread count"
          className="[&_svg]:size-3.5"
        />
      </NumberFieldGroup>
    </NumberField>
  );
}
