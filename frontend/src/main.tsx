import React from "react";
import ReactDOM from "react-dom/client";
import { CommitDialog } from "./views/CommitDialog";
import { MainApp } from "./views/MainApp";
import { TrayPanel } from "./views/TrayPanel";
import { usePrefersDark } from "./util";
import { UiHost } from "./ui/UiHost";
import "./style.css";

// One bundle, three windows: the window's URL says which view it shows.
const params = new URLSearchParams(location.search);
const view = params.get("view");
const root = params.get("root") ?? "";
document.documentElement.dataset.view = view ?? "main";

function Root() {
  const dark = usePrefersDark();
  let content;
  if (view === "commit" && root) content = <CommitDialog root={root} dark={dark} />;
  else if (view === "tray") content = <TrayPanel />;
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
