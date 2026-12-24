import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "@fontsource-variable/manrope";
import "@fontsource-variable/fraunces";
import "./styles.css";
import App from "./App";
import { AuthProvider } from "./lib/auth";
import { ToastProvider } from "./components/ui";

/* Apply the saved appearance before first paint to avoid a flash. */
(function initAppearance() {
  try {
    const saved = localStorage.getItem("tf.theme");
    const mode = saved === "light" || saved === "dark" || saved === "system" ? saved : "dark";
    const resolved = mode === "system"
      ? (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : mode;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themeMode = mode;
    document.documentElement.dataset.contrast = localStorage.getItem("tf.contrast") === "high" ? "high" : "normal";
  } catch {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.dataset.contrast = "normal";
  }
})();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
