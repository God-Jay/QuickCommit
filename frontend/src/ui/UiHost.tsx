import { ContextMenuHost } from "./ContextMenu";
import { DialogHost } from "./Dialog";
import { ToastHost } from "./toast";
import "./ui.css";

/** Mount once per window: renders dialogs, context menus and notifications. */
export function UiHost() {
  return (
    <>
      <DialogHost />
      <ContextMenuHost />
      <ToastHost />
    </>
  );
}
