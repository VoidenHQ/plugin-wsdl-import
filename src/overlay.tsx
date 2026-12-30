import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { WsdlImportPanel, type WsdlSource } from "./components/WsdlImportPanel";

/** Shows the import panel over the editor area. */
export const createOverlay = (getProject: () => Promise<string | null | undefined>) => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  const close = () => {
    root?.unmount();
    host?.remove();
    root = host = null;
  };

  const open = (source?: WsdlSource) => {
    close();
    const target = document.querySelector("#main-editor");
    if (!target) return;
    host = document.createElement("div");
    // Above the editor, below the app's menus and dialogs.
    Object.assign(host.style, { position: "absolute", inset: "0", zIndex: "40" });
    target.appendChild(host);
    root = createRoot(host);
    root.render(<WsdlImportPanel source={source} getProject={getProject} onClose={close} />);
  };

  return { open, close };
};
