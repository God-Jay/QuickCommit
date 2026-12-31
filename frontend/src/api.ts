import { useCallback, useEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { OpenFailed, OpenProject, ProjectsChanged, RepoChanged } from "../bindings/events";
import { ProjectService, type OpenFailure, type ProjectSummary } from "../bindings/quickcommit";

/** Calls fn whenever the repository at root changes on disk. */
export function useRepoChanged(root: string | null, fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!root) return;
    return Events.On(RepoChanged, (ev) => {
      if (ev.data?.root === root) ref.current();
    });
  }, [root]);
}

/** Calls fn(root) when the backend asks to show a project's tab; root "" is Home. */
export function useOpenProjectEvent(fn: (root: string) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => Events.On(OpenProject, (ev) => ev.data && ref.current(ev.data.root ?? "")), []);
}

/** Calls fn with a folder given on the command line that could not be opened, before or after this window loaded. */
export function useOpenFailure(fn: (failure: OpenFailure) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const take = async () => {
      const failure = await ProjectService.TakeOpenFailure();
      if (failure) ref.current(failure);
    };
    const off = Events.On(OpenFailed, take);
    take();
    return off;
  }, []);
}

/**
 * The project list with live summaries: reloaded when projects are added,
 * removed or reordered, and one card at a time when its repository changes.
 */
export function useProjects() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);

  const latest = useRef(0);
  // Menu bar switches being saved: summaries read before they were must not switch them back.
  const switching = useRef(new Map<string, { show: boolean; saved: Promise<void> }>());
  const current = (p: ProjectSummary) => ({ ...p, inMenuBar: switching.current.get(p.root)?.show ?? p.inMenuBar });

  const reload = useCallback(async () => {
    const n = ++latest.current;
    const list = (await ProjectService.List()) ?? [];
    // A slower, older load must not bring back the list from before a change.
    if (n === latest.current) setProjects(list.map(current));
  }, []);

  /** Puts the projects in the order of roots, at once here and then everywhere. */
  const reorder = useCallback(
    async (roots: string[]) => {
      latest.current++; // drop loads that started with the old order
      setProjects((list) => list && [...list].sort((a, b) => roots.indexOf(a.root) - roots.indexOf(b.root)));
      try {
        await ProjectService.SetOrder(roots); // its ProjectsChanged event reloads every window
      } catch (err) {
        reload();
        throw err;
      }
    },
    [reload],
  );

  /**
   * Shows a project in the menu bar panel or leaves it out, at once here and
   * then everywhere. Saved one at a time, so however fast it is switched, the
   * last switch is the one that stays.
   */
  const setInMenuBar = useCallback(
    (root: string, show: boolean): Promise<void> => {
      setProjects((list) => list && list.map((p) => (p.root === root ? { ...p, inMenuBar: show } : p)));
      const pending = switching.current.get(root);
      if (pending) {
        pending.show = show; // the save under way goes on to this
        return pending.saved;
      }
      const next = { show, saved: Promise.resolve() };
      switching.current.set(root, next);
      const save = async () => {
        try {
          let saved: boolean | null = null;
          while (saved !== next.show) {
            saved = next.show;
            await ProjectService.SetInMenuBar(root, saved);
            await reload();
          }
          switching.current.delete(root);
        } catch (err) {
          switching.current.delete(root);
          reload(); // back to what is saved
          throw err;
        }
      };
      next.saved = save();
      return next.saved;
    },
    [reload],
  );

  useEffect(() => {
    reload();
    const offProjects = Events.On(ProjectsChanged, () => reload());
    const newest = new Map<string, number>(); // per project, the last summary asked for
    const offRepo = Events.On(RepoChanged, async (ev) => {
      const root = ev.data?.root;
      if (!root) return;
      const n = (newest.get(root) ?? 0) + 1;
      newest.set(root, n);
      const sum = await ProjectService.Summary(root);
      if (newest.get(root) !== n) return; // a newer one is on its way
      setProjects((list) => list?.map((p) => (p.root === root ? current(sum) : p)) ?? list);
    });
    const onFocus = () => reload();
    window.addEventListener("focus", onFocus);
    return () => {
      offProjects();
      offRepo();
      window.removeEventListener("focus", onFocus);
    };
  }, [reload]);

  return { projects, reload, reorder, setInMenuBar };
}
