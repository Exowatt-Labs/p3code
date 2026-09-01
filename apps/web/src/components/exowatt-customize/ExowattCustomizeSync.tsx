import { useEffect } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import {
  applyExowattCustomization,
  EXOWATT_CUSTOMIZATION_STYLES,
  selectExowattCustomization,
} from "./exowattCustomize";

export function ExowattCustomizeSync() {
  const settings = useClientSettings(selectExowattCustomization);
  const { appearanceMode, setAppearanceMode } = useTheme();

  useEffect(() => {
    applyExowattCustomization(document.documentElement, settings);
  }, [settings]);

  useEffect(() => {
    if (appearanceMode !== settings["exowatt.theme"]) {
      setAppearanceMode(settings["exowatt.theme"]);
    }
  }, [appearanceMode, setAppearanceMode, settings]);

  return <style>{EXOWATT_CUSTOMIZATION_STYLES}</style>;
}
