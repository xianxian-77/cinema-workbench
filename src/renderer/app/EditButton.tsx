import {forwardRef, type ButtonHTMLAttributes} from 'react';
import {editIconPath, editIconViewBox} from '../../shared/edit-icon';

export function EditIcon() {
  return <svg className="pixel-edit-icon" viewBox={editIconViewBox} width="16" height="16" aria-hidden="true">
    <path fillRule="evenodd" d={editIconPath}/>
  </svg>;
}

type EditButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {label: string};

export const EditButton = forwardRef<HTMLButtonElement, EditButtonProps>(function EditButton(
  {label, className = '', type = 'button', ...props}, ref
) {
  return <button {...props} ref={ref} type={type} className={`pixel-edit-control ${className}`}
    aria-label={label} title={label}><EditIcon/></button>;
});
