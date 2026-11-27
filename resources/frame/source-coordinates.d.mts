export interface SourceRange {start:number;end:number;}
export interface SourceCoordinates {version:1;source_hash:string;offset_unit:'utf16';interval:'half-open';}
export type SourceUnitOrigin = {unit_id:string;status:'exact';start:number;end:number} | {unit_id:string;status:'unmapped'};
export function sourceCoordinateSystem(source:string):SourceCoordinates;
export function sourceCharacterBoundary(source:string,offset:number):boolean;
export function validSourceRanges(source:string,ranges:unknown):ranges is SourceRange[];
export function locateSourceUnits(source:string,units:Array<{id:string;text:string}>):SourceUnitOrigin[];
export function intersectSourceRanges(left:SourceRange[],right:SourceRange[]):SourceRange[];
