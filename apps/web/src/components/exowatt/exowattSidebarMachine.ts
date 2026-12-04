/**
 * exowatt: only threads outside the client host carry the muted machine glyph.
 * Wait for the environment catalog before classifying rows as remote.
 */
export function marksThreadMachine(
  isClientHostEnvironment: boolean,
  environmentCatalogReady: boolean,
): boolean {
  return environmentCatalogReady && !isClientHostEnvironment;
}
