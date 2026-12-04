/**
 * exowatt: whether a sidebar row marks its thread's machine. Only threads on a
 * machine other than the one this client runs against (e.g. a linked devbox)
 * carry the muted machine glyph; while the primary is unknown nothing is marked.
 */
export function marksThreadMachine(
  threadEnvironmentId: string,
  primaryEnvironmentId: string | null,
): boolean {
  return primaryEnvironmentId !== null && threadEnvironmentId !== primaryEnvironmentId;
}
