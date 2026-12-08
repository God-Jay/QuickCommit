import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LogService } from "../../../bindings/quickcommit";
import type { LogFilter, LogQueryResult, LogRow } from "../../../bindings/quickcommit/internal/git/models";
import { errorMessage } from "../../util";
import { PAGE_SIZE } from "./model";

export interface LogData {
  query: LogQueryResult | null;
  error: string | null;
  loading: boolean;
  /** Bumped whenever rows arrive, to re-render. */
  version: number;
  rowAt(i: number): LogRow | undefined;
  /** A loaded row by full hash, with its index. */
  find(hash: string): { row: LogRow; index: number } | undefined;
  /** Load the pages covering rows [from, to]. */
  ensure(from: number, to: number): void;
  /** Re-run the query (cheap when nothing changed: the backend keeps it). */
  refresh(): Promise<LogQueryResult | null>;
}

/**
 * The rows of one Log tab: a query computed once in Go, read in pages of
 * PAGE_SIZE as the table scrolls. After a refresh the previous rows stay on
 * screen until the new ones arrive, so the table doesn't flash.
 */
export function useLogData(root: string, filter: LogFilter, enabled: boolean): LogData {
  const [query, setQuery] = useState<LogQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const queryRef = useRef<LogQueryResult | null>(null);
  const pages = useRef(new Map<number, LogRow[]>());
  const stale = useRef(new Map<number, LogRow[]>());
  const inflight = useRef(new Set<number>());
  const byHash = useRef(new Map<string, { row: LogRow; index: number }>());
  const runSeq = useRef(0);
  const filterKey = JSON.stringify(filter);
  const lastFilterKey = useRef(filterKey);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const refresh = useCallback(async (): Promise<LogQueryResult | null> => {
    const seq = ++runSeq.current;
    setLoading(true);
    try {
      const res = await LogService.Query(root, filterRef.current);
      if (seq !== runSeq.current || !res) return queryRef.current;
      if (queryRef.current?.id !== res.id) {
        const sameFilter = lastFilterKey.current === JSON.stringify(filterRef.current);
        stale.current = sameFilter ? new Map([...stale.current, ...pages.current]) : new Map();
        pages.current = new Map();
        inflight.current = new Set();
        byHash.current = new Map();
        lastFilterKey.current = JSON.stringify(filterRef.current);
        queryRef.current = res;
        setQuery(res);
        setVersion((v) => v + 1);
      }
      setError(null);
      return res;
    } catch (err) {
      if (seq === runSeq.current) setError(errorMessage(err));
      return null;
    } finally {
      if (seq === runSeq.current) setLoading(false);
    }
  }, [root]);

  // Run when the filter changes (and when the tab becomes visible).
  useEffect(() => {
    if (enabled) refresh();
  }, [enabled, filterKey, refresh]);

  const loadPage = useCallback(
    async (p: number) => {
      const q = queryRef.current;
      if (!q || pages.current.has(p) || inflight.current.has(p)) return;
      inflight.current.add(p);
      try {
        const rows = (await LogService.Page(root, q.id, p * PAGE_SIZE, PAGE_SIZE)) ?? [];
        if (queryRef.current?.id !== q.id) return;
        pages.current.set(p, rows);
        stale.current.delete(p);
        rows.forEach((row, i) => byHash.current.set(row.commit.hash, { row, index: p * PAGE_SIZE + i }));
        setVersion((v) => v + 1);
      } catch (err) {
        const msg = errorMessage(err);
        if (msg.includes("log query expired")) refresh();
        else setError(msg);
      } finally {
        inflight.current.delete(p);
      }
    },
    [root, refresh],
  );

  const ensure = useCallback(
    (from: number, to: number) => {
      const q = queryRef.current;
      if (!q || q.total === 0) return;
      const last = Math.min(to, q.total - 1);
      for (let p = Math.floor(Math.max(0, from) / PAGE_SIZE); p <= Math.floor(last / PAGE_SIZE); p++) loadPage(p);
    },
    [loadPage],
  );

  return useMemo(
    () => ({
      query,
      error,
      loading,
      version,
      rowAt: (i: number) => {
        const p = Math.floor(i / PAGE_SIZE);
        return pages.current.get(p)?.[i % PAGE_SIZE] ?? stale.current.get(p)?.[i % PAGE_SIZE];
      },
      find: (hash: string) => byHash.current.get(hash),
      ensure,
      refresh,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, error, loading, version, ensure, refresh],
  );
}
