import { useCallback, useEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { OpenProject, ProjectsChanged, RepoChanged } from "../bindings/events";
import { ProjectService, type ProjectSummary } from "../bindings/quickcommit";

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

/**
 * The project list with live summaries: reloaded when projects are added or
 * removed, and one card at a time when its repository changes.
 */
export function useProjects() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);

  const reload = useCallback(async () => {
    setProjects((await ProjectService.List()) ?? []);
  }, []);

  useEffect(() => {
    reload();
    const offProjects = Events.On(ProjectsChanged, () => reload());
    const offRepo = Events.On(RepoChanged, async (ev) => {
      const root = ev.data?.root;
      if (!root) return;
      const sum = await ProjectService.Summary(root);
      setProjects((list) => list?.map((p) => (p.root === root ? sum : p)) ?? list);
    });
    const onFocus = () => reload();
    window.addEventListener("focus", onFocus);
    return () => {
      offProjects();
      offRepo();
      window.removeEventListener("focus", onFocus);
    };
  }, [reload]);

  return { projects, reload };
}
