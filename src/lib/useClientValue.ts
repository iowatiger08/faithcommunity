import { useMemo, useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

/**
 * Returns null during the static build and while hydrating, then the computed
 * value. Use for anything that depends on the visitor's date, so hydration
 * sees the same markup the build wrote.
 */
export function useClientValue<T>(compute: () => T): T | null {
  const mounted = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false
  );
  // Computed once after hydration, like the lazy state it replaces.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (mounted ? compute() : null), [mounted]);
}
