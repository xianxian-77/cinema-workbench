import type {ButtonHTMLAttributes} from 'react';
import {removalIconPath,removalIconViewBox} from '../../shared/removal-icon';

export function RemovalIcon({size=16}:{size?:number}){
  return <svg width={size} height={size} viewBox={removalIconViewBox} aria-hidden="true" fill="currentColor" shapeRendering="crispEdges">
    <path d={removalIconPath} fillRule="evenodd"/>
  </svg>;
}

type RemovalButtonProps=ButtonHTMLAttributes<HTMLButtonElement>&{label:string;iconSize?:number};

export function RemovalButton({label,iconSize,className,children,title,...props}:RemovalButtonProps){
  return <button type="button" {...props} className={className?`${className} removal-button`:'removal-button'} aria-label={label} title={title??label}>
    <RemovalIcon size={iconSize}/>{children}
  </button>;
}
