/** WSDL Importer: turns a WSDL file or URL into SOAP requests, one .void file per operation. */
import React from "react";
import type { CorePluginContext } from "@voiden/sdk/ui";
import { createOverlay } from "./overlay";

const isWsdlName = (name?: string) => /\.wsdl$/i.test(name ?? "");

const wsdlImportPlugin = (context: CorePluginContext) => {
  const app = context as any;
  const overlay = createOverlay(() => app.project.getActiveProject());

  return {
    onload: () => {
      const ImportButton = ({ tab }: { tab: { title?: string; content?: string; source?: string } }) =>
        React.createElement(
          "button",
          {
            className: "px-2 py-0.5 rounded-sm text-sm bg-panel hover:bg-active text-foreground",
            title: "Create SOAP requests from this WSDL",
            onClick: () => overlay.open({ location: tab.source ?? tab.title ?? "", text: tab.content?.trim() ? tab.content : undefined }),
          },
          "Import WSDL",
        );

      app.registerEditorAction({
        id: "wsdl-import-button",
        component: ImportButton,
        predicate: (tab: any) =>
          isWsdlName(tab?.title) || (/\.xml$/i.test(tab?.title ?? "") && /<(?:[\w.-]+:)?definitions[\s>]/.test((tab.content ?? "").slice(0, 20000)) && tab.content.includes("schemas.xmlsoap.org/wsdl/")),
      });
      app.registerContextMenu?.({
        id: "wsdl-import-context-menu",
        label: "Import WSDL...",
        surface: "file",
        when: (target: any) => target?.type === "file" && isWsdlName(target?.name),
        action: (target: any) => overlay.open({ location: target.path }),
      });
      app.registerCommand?.({
        id: "wsdl-import",
        label: "Import WSDL (SOAP)",
        description: "Create SOAP requests from a WSDL file or URL",
        action: () => overlay.open(),
      });
    },
    onunload: () => overlay.close(),
  };
};

export default wsdlImportPlugin;
