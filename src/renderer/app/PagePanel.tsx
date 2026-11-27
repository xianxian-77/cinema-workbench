import { Suspense, useEffect, useState, type ReactNode } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { Spinner } from "./shared";
import {PageVisibility} from './PageVisibility';

export function PagePanel({ active, label, resetKey, children }: {
  active: boolean;
  label: string;
  resetKey: string;
  children: ReactNode;
}) {
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);

  return (
    <div hidden={!active} className="page">
      {(active || visited) && (
        <ErrorBoundary label={label} resetKey={resetKey}>
          <Suspense fallback={<Spinner label={`正在打开${label}…`} />}>
            <PageVisibility.Provider value={active}>{children}</PageVisibility.Provider>
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}
