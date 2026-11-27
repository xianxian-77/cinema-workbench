# Desktop architecture

The Electron main process owns project storage, provider credentials and external processes. The isolated preload exposes typed commands to the React and Three.js interfaces. A project can be reopened in a different workstation because persisted project state and job identity live outside each view.

Use the [command definitions](../src/shared/production-command-types.ts) and the [production handlers](../src/main/production/handlers) to trace a request from a workstation to storage. The command schema is generated from the TypeScript contract and checked by the typecheck script.
