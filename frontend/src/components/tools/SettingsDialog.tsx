import { useEffect, useState } from "react";
import { SettingsService, ToolsService } from "../../../bindings/quickcommit";
import type { Settings } from "../../../bindings/quickcommit/internal/settings/models";
import { Dialog, openDialog } from "../../ui/Dialog";
import { notify, notifyError } from "../../ui/toast";
import { errorMessage } from "../../util";
import "./tools.css";

/** Settings…: every field of the global settings. */
export function openSettings() {
  return openDialog((close) => <SettingsDialog close={() => close()} />);
}

function SettingsDialog({ close }: { close: () => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [protectedText, setProtectedText] = useState("");
  const [minutes, setMinutes] = useState("0");
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [tools, setTools] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    SettingsService.Get()
      .then((v) => {
        setS(v);
        setProtectedText((v.protectedBranches ?? []).join(", "));
        setMinutes(String(v.autoFetchMinutes ?? 0));
      })
      .catch((err) => notifyError("Reading the settings failed", err));
    ToolsService.CheckTools()
      .then((t) => setTools(t ?? {}))
      .catch(() => {});
  }, []);

  if (!s) {
    return (
      <Dialog title="Settings" onClose={close} width={560}>
        <p className="muted">Loading…</p>
      </Dialog>
    );
  }

  const set = (patch: Partial<Settings>) => setS({ ...s, ...patch });
  const setChecks = (patch: Partial<Settings["checks"]>) => setS({ ...s, checks: { ...s.checks, ...patch } });
  const minutesN = Number(minutes);
  const minutesValid = minutes.trim() !== "" && Number.isInteger(minutesN) && minutesN >= 0 && minutesN <= 1440;

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest({ ok: true, text: await ToolsService.TestGit(s.gitPath) });
    } catch (err) {
      setTest({ ok: false, text: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!minutesValid) return;
    setBusy(true);
    try {
      const protectedBranches = protectedText
        .split(/[\s,]+/)
        .map((b) => b.trim())
        .filter(Boolean);
      await SettingsService.Set({ ...s, gitPath: s.gitPath.trim(), protectedBranches, autoFetchMinutes: minutesN, checks: { ...s.checks, goTest: s.checks.goTest.trim() } });
      notify({ kind: "success", title: "Settings saved" });
      close();
    } catch (err) {
      notifyError("Saving the settings failed", err);
    } finally {
      setBusy(false);
    }
  };

  const missing = (tool: string) => tools[tool] === "" && <span className="muted small"> — not installed, skipped</span>;

  return (
    <Dialog
      title="Settings"
      onClose={close}
      width={580}
      footer={
        <>
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={busy || !minutesValid} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <section className="settings-section">
        <h3>Git</h3>
        <label className="field">
          <span>Path to Git executable (empty = git from PATH)</span>
          <div className="field-row">
            <input className="input grow" value={s.gitPath} placeholder="git" onChange={(e) => (set({ gitPath: e.target.value }), setTest(null))} />
            <button onClick={runTest} disabled={testing}>
              {testing ? "Testing…" : "Test"}
            </button>
          </div>
        </label>
        {test && <p className={`small settings-test ${test.ok ? "st-added" : "error-text"}`}>{test.text}</p>}
        <label className="field">
          <span>Update method (Update Project and Pull)</span>
          <select className="input" value={s.updateMethod} onChange={(e) => set({ updateMethod: e.target.value })}>
            <option value="merge">Merge</option>
            <option value="rebase">Rebase</option>
          </select>
        </label>
        <label className="field">
          <span>Protected branches (force push is refused; comma separated)</span>
          <input className="input" value={protectedText} placeholder="main, master" onChange={(e) => setProtectedText(e.target.value)} />
        </label>
        <label className="field">
          <span>Fetch all projects in the background every … minutes (0 = off)</span>
          <input className="input settings-number" type="number" min={0} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
        </label>
        {!minutesValid && <p className="error-text small">Enter whole minutes between 0 and 1440.</p>}
      </section>
      <section className="settings-section">
        <h3>Before commit, check the selected Go files with</h3>
        <label className="toggle">
          <input type="checkbox" checked={s.checks.gofmt} onChange={(e) => setChecks({ gofmt: e.target.checked })} /> gofmt
          {missing("gofmt")}
        </label>
        <label className="toggle">
          <input type="checkbox" checked={s.checks.goimports} onChange={(e) => setChecks({ goimports: e.target.checked })} /> goimports
          {missing("goimports")}
        </label>
        <label className="toggle">
          <input type="checkbox" checked={s.checks.golangciLint} onChange={(e) => setChecks({ golangciLint: e.target.checked })} /> golangci-lint (on the affected packages)
          {missing("golangci-lint")}
        </label>
        <label className="field">
          <span>go test packages (empty = don't run tests)</span>
          <input className="input" value={s.checks.goTest} placeholder="./..." onChange={(e) => setChecks({ goTest: e.target.value })} />
        </label>
        {s.checks.goTest.trim() !== "" && tools["go"] === "" && <p className="muted small">go is not installed: tests will be skipped.</p>}
      </section>
    </Dialog>
  );
}
