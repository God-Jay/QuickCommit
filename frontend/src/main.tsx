import React from "react";
import ReactDOM from "react-dom/client";
import { ChangesWindow } from "./components/log/ChangesWindow";
import { CommitDialog } from "./views/CommitDialog";
import { MainApp } from "./views/MainApp";
import { TrayDetails } from "./views/TrayDetails";
import { TrayPanel } from "./views/TrayPanel";
import { isMac, usePrefersDark } from "./util";
import { UiHost } from "./ui/UiHost";
import { installPlainInputs } from "./ui/plainInput";
import "./theme";
import "./style.css";

// One bundle, several windows: the window's URL says which view it shows.
const params = new URLSearchParams(location.search);
const view = params.get("view");
const root = params.get("root") ?? "";
document.documentElement.dataset.view = view ?? "main";
// The main window draws its own title bar on macOS (MainApp): dialogs keep clear of it.
document.documentElement.classList.toggle("mac", isMac);
installPlainInputs();

function Root() {
  const dark = usePrefersDark();
  let content;
  if (view === "commit" && root) content = <CommitDialog root={root} dark={dark} />;
  else if (view === "tray") content = <TrayPanel />;
  else if (view === "tray-details") content = <TrayDetails />;
  else if (view === "changes") content = <ChangesWindow id={params.get("id") ?? ""} spare={params.get("spare") ?? ""} dark={dark} />;
  else content = <MainApp dark={dark} />;
  return (
    <>
      {content}
      <UiHost />
    </>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
