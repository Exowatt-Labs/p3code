/**
 * Caches an async loader's resolved value, but never a rejection: a
 * transient failure must not poison every later call until restart.
 */
export function createLazyLoader<T>(load: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | null = null;
  return (): Promise<T> => {
    cached ??= load().catch((error: unknown) => {
      cached = null;
      throw error;
    });
    return cached;
  };
}
