import { useEffect } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import {
  applyExowattCustomization,
  EXOWATT_CUSTOMIZATION_STYLES,
  selectExowattCustomization,
} from "./exowattCustomize";

export function ExowattCustomizeSync() {
  const settings = useClientSettings(selectExowattCustomization);

  useEffect(() => {
    applyExowattCustomization(document.documentElement, settings);
  }, [settings]);

  return <style>{EXOWATT_CUSTOMIZATION_STYLES}</style>;
}
