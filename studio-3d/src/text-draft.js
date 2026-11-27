import {databaseName} from './production-link.js';

// Unsubmitted text belongs to the project and editor that created it.
export function textDraft(...identity){
  const key=JSON.stringify([databaseName(),'form-draft',...identity]);
  return {
    key,
    read(){const raw=localStorage.getItem(key);return raw?JSON.parse(raw):null},
    write(value){localStorage.setItem(key,JSON.stringify(value))},
    clear(){localStorage.removeItem(key)}
  };
}
export function rememberFields(form,draft,fields){
  const previous=draft.read()||{};
  for(const [name,field] of Object.entries(fields)){if(name in previous)field.value=previous[name]}
  form.addEventListener('input',()=>draft.write(Object.fromEntries(Object.entries(fields).map(([name,field])=>[name,field.value]))));
}
