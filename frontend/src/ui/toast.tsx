import { createStore } from "./store";

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  title: string;
  message?: string;
  actions?: { label: string; onClick: () => void }[];
}

const toasts = createStore<Toast[]>([]);
let nextId = 1;

/** Shows a notification in the corner. Errors stay until dismissed; others fade after 6s. */
export function notify(t: Omit<Toast, "id">): number {
  const id = nextId++;
  toasts.set((list) => [...list.slice(-4), { ...t, id }]);
  if (t.kind !== "error") setTimeout(() => dismiss(id), 6000);
  return id;
}

export function dismiss(id: number) {
  toasts.set((list) => list.filter((t) => t.id !== id));
}

/** Shows err as an error notification. */
export function notifyError(title: string, err: unknown) {
  const message = err instanceof Error ? err.message : typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : String(err);
  notify({ kind: "error", title, message });
}

export function ToastHost() {
  const list = toasts.use();
  return (
    <div className="toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
          <div className="toast-text">
            <strong>{t.title}</strong>
            {t.message && <pre>{t.message}</pre>}
            {t.actions && (
              <div className="toast-actions">
                {t.actions.map((a) => (
                  <button
                    key={a.label}
                    onClick={() => {
                      dismiss(t.id);
                      a.onClick();
                    }}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button className="icon-btn" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
