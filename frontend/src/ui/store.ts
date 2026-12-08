import { useSyncExternalStore } from "react";

/** A tiny observable value, for UI state that lives outside React (dialogs, menus, toasts). */
export function createStore<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T | ((prev: T) => T)) {
      value = typeof next === "function" ? (next as (p: T) => T)(value) : next;
      subs.forEach((s) => s());
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    use(): T {
      return useSyncExternalStore(this.subscribe, this.get);
    },
  };
}
