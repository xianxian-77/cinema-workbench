import {removalIconPath,removalIconViewBox} from '../../src/shared/removal-icon.ts';

export function removalIcon(){
  const namespace='http://www.w3.org/2000/svg';
  const icon=document.createElementNS(namespace,'svg'),path=document.createElementNS(namespace,'path');
  icon.setAttribute('class','pixel-removal-icon');
  icon.setAttribute('viewBox',removalIconViewBox);
  icon.setAttribute('width','16');
  icon.setAttribute('height','16');
  icon.setAttribute('aria-hidden','true');
  path.setAttribute('fill','currentColor');
  path.setAttribute('fill-rule','evenodd');
  path.setAttribute('d',removalIconPath);
  icon.append(path);
  return icon;
}

export function removalControl(button,withLabel=false){
  button.classList.add('pixel-removal-control');
  if(withLabel){
    button.classList.add('pixel-removal-with-label');
    button.prepend(removalIcon());
  }else button.replaceChildren(removalIcon());
  return button;
}
