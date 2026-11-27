import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./pages/AppPage";
import { ErrorBoundary } from "./app/ErrorBoundary";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary label="影视创作台">
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
