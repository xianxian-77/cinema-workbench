const scopedAssetActions = new Set(["frame.asset.generate", "frame.asset.plan", "frame.asset.reference.upload", "assets.generate", "assets.update", "assets.upload", "assets.adopt", "frame.asset.updateReferences"]);
const scopedTaskActions = new Set(["tasks.pause", "tasks.resume", "tasks.cancel", "tasks.query", "tasks.confirm", "tasks.retry", "tasks.importVideo"]);

/** Asset planning and submission may overlap across different cards, never within one card. */
export function productionActionScope(action: string, payload: Record<string, unknown> = {}) {
  if (action === 'frame.atmosphere.prepare' && typeof payload.projectId === 'string' && payload.projectId) {
    return `atmosphere-prepare:${payload.projectId}`;
  }
  if (scopedAssetActions.has(action) && typeof payload.assetId === "string" && payload.assetId) {
    return `asset:${String(payload.projectId || "")}:${payload.assetId}`;
  }
  if (scopedTaskActions.has(action) && typeof payload.id === "string" && payload.id) return `task:${payload.id}`;
  return "global";
}

export function actionScopeConflicts(scopes:ReadonlySet<string>,scope:string){
  return scopes.has(scope)||scope==='global'&&scopes.size>0||scope!=='global'&&scopes.has('global');
}
