import { PRODUCT_BASE_NAME } from "@t3tools/shared/productBranding";

/**
 * exowatt: upstream's `msg()` sources and committed catalogs say "T3 Code"; brand the resolved
 * text instead of the source so the catalogs and `i18n:check` stay upstream's.
 */
export const brand = (text: string): string => text.replaceAll("T3 Code", PRODUCT_BASE_NAME);
