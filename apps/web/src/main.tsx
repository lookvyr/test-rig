import React from "react";
import ReactDOM from "react-dom/client";
import { createHashHistory, createBrowserHistory } from "@tanstack/react-router";

import "@fontsource-variable/inter";
import "./index.css";

import { isElectron } from "./env";
import { getRouter } from "./router";
import { startWorkspaceFocus } from "./lib/workspaceFocus";
import {
  syncDocumentElectronPlatformClasses,
  syncDocumentWindowControlsOverlayClass,
} from "./lib/windowControlsOverlay";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { startThreadNotifications } from "./components/ThreadNotificationCoordinator";
import { AppRoot } from "./AppRoot";

// Electron loads the app from a file-backed shell, so hash history avoids path resolution issues.
const history = isElectron ? createHashHistory() : createBrowserHistory();

const router = getRouter(history);
startWorkspaceFocus(router);
const stopThreadNotifications = startThreadNotifications(appAtomRegistry, router);
if (import.meta.hot) import.meta.hot.dispose(stopThreadNotifications);

if (isElectron) {
  syncDocumentElectronPlatformClasses(navigator.platform);
  syncDocumentWindowControlsOverlayClass();
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppRoot router={router} />
  </React.StrictMode>,
);
