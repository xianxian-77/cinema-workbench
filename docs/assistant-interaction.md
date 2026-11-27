# Assistant actions and approval

The assistant receives tools for the current operation. A read can inform a proposed change. A write requires approval for the action and the content to which it applies. Editing a proposal can invalidate a previous approval.

Project state, provider configuration and the runner live in the main process. The interface displays the action and its outcome so an interrupted session can be resumed. See the [shared command types](../src/shared/production-command-types.ts).
