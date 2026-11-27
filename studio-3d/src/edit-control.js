import {editIconPath, editIconViewBox} from '../../src/shared/edit-icon.ts';

export function editIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', editIconViewBox);
  svg.setAttribute('class', 'pixel-edit-icon');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', editIconPath);
  path.setAttribute('fill-rule', 'evenodd');
  svg.append(path);
  return svg;
}

export function markEditButton(button, label) {
  button.classList.add('pixel-edit-control');
  button.title = label;
  button.setAttribute('aria-label', label);
  button.replaceChildren(editIcon());
  return button;
}
