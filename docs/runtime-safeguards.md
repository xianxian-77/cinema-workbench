# Runtime safeguards

A local job retains the originating project and input revision across waits, retries and view changes. Before applying a result, the application checks whether the current project selection still matches. Older candidates remain available in history.

Model runners enforce request budgets and propagate cancellation through media preparation. Job status and failure information remain queryable after the user closes a workstation. See [process lifecycle](../src/main/process-lifecycle.ts) and [the production runtime](../src/main/production).
