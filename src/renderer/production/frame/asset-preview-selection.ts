const selections = new Map<string, Record<string,string>>();
const storageKey = (projectId:string) => 'frame:asset-preview:' + projectId;

export function readAssetPreviewSelection(projectId:string):Record<string,string> {
  const cached=selections.get(projectId);
  if (cached) return cached;
  let selected:Record<string,string>={};
  try {
    const saved:unknown=JSON.parse(sessionStorage.getItem(storageKey(projectId)) || '{}');
    if (saved && typeof saved==='object' && !Array.isArray(saved))
      selected=Object.fromEntries(Object.entries(saved).filter(([,id])=>typeof id==='string' && id));
  } catch { /* The editor also works without browser storage. */ }
  selections.set(projectId,selected);
  return selected;
}

export function setAssetPreviewSelection(projectId:string,assetId:string,revisionId:string) {
  const selected={...readAssetPreviewSelection(projectId),[assetId]:revisionId};
  selections.set(projectId,selected);
  try {sessionStorage.setItem(storageKey(projectId),JSON.stringify(selected));} catch { /* Keep the in-memory selection. */ }
}
