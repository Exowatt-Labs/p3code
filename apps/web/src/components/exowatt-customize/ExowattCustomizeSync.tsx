import { useEffect } from "react";

import { IS_DEV_BUILD } from "../../branding";
import { useClientSettings } from "../../hooks/useSettings";
import {
  applyExowattCustomization,
  EXOWATT_CUSTOMIZATION_STYLES,
  selectExowattCustomization,
} from "./exowattCustomize";

export function ExowattCustomizeSync() {
  const settings = useClientSettings(selectExowattCustomization);

  useEffect(() => {
    applyExowattCustomization(document.documentElement, settings, { isDevBuild: IS_DEV_BUILD });
  }, [settings]);

  return <style>{EXOWATT_CUSTOMIZATION_STYLES}</style>;
}
