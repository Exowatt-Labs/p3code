/**
 * exowatt: whether a sidebar row marks its thread's machine. Only threads on a
 * machine other than the one this client runs against (e.g. a linked devbox)
 * carry the muted machine glyph; wait until the environment catalog is ready
 * before treating an absent primary as intentional.
 */
export function marksThreadMachine(
  threadEnvironmentId: string,
  primaryEnvironmentId: string | null,
  environmentCatalogReady: boolean,
): boolean {
  return (
    environmentCatalogReady &&
    (primaryEnvironmentId === null || threadEnvironmentId !== primaryEnvironmentId)
  );
}
