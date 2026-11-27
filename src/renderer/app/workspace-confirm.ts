// The embedded desktop tools share their owner's pixel dialog and focus stack.
export function confirmWorkspaceAction(message:string):Promise<boolean>{
  const owner=window as Window & {inkConfirm?:(message:string)=>Promise<boolean>};
  return owner.inkConfirm?owner.inkConfirm(message):Promise.resolve(window.confirm(message));
}
