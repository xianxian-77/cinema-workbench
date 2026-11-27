// Printed sleeve artwork denotes a type, not a generated preview of the user's film.
export function ArchiveArt({film}:{film:boolean}){
 return <svg className={'archive-art '+(film?'film':'method')} viewBox="0 0 240 106" fill="none" aria-hidden="true" focusable="false">
  <g stroke="#392d31" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round">
   {film?<><path fill="#ddd0ee" d="M15 89 33 27 158 20 145 88z"/><g transform="rotate(-5 112 50)">
    <rect x="34" y="15" width="144" height="76" rx="3" fill="#52454e"/>
    {[0,1,2,3,4,5,6,7,8,9].map(i=><g key={i} fill="#fff4dc" stroke="none"><rect x={40+i*13.5} y="19" width="7" height="4" rx="1"/><rect x={40+i*13.5} y="83" width="7" height="4" rx="1"/></g>)}
    <rect x="40" y="28" width="131" height="50" fill="#98c9be"/><path d="m41 67 32-17 22 8 31-13 44 17v15H41z" fill="#477d78" stroke="none"/>
    <circle cx="144" cy="41" r="7" fill="#ffda70"/><path d="M48 39v-5h7m100 0h9v6M48 66v6h7" stroke="#fff4dc"/></g>
    <g className="art-loupe"><path d="m173 67 23 15-5 8-22-17z" fill="#ffdb68"/><circle cx="164" cy="62" r="18" fill="#fff5dd"/><circle cx="164" cy="62" r="12.5" fill="#f5b6cd"/><path d="m157 63 6-8 7 3" stroke="#fff8ed"/></g></>:<>
    <path d="m37 32 9-12h53l9 10h63v53H37z" fill="#e8b7ca"/><path d="m52 22 112 4-2 58-112-4z" fill="#ffdc79"/><path d="m61 15 109 7-3 56-108-7z" fill="#fff4dc"/><path d="m70 32 56 3m-57 8 77 4" stroke="#8b8177"/><path d="M31 45h55l9-9h86l-13 51H37z" fill="#8bcabd"/><path d="M111 59h46v13h-46z" fill="#fff4dc"/></>}
   <path d="M207 26v8m-4-4h8m-5 47h7" stroke="#65565a" strokeWidth="1.2"/>
  </g></svg>;
}
export function StorageArt({online}:{online:boolean}){
 return <svg className="storage-art" viewBox="0 0 200 95" fill="none" stroke="#392d31" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
   <path d="M46 72h110l19-9v8l-20 8H46z" stroke="none" fill="#aaa692"/><path d="m42 35 19-11h93l-16 11z" fill="#fff0c5"/><path d="m138 35 16-11v39l-16 12z" fill="#aa9fae"/><rect x="42" y="35" width="96" height="39" rx="3" fill="#fff3df"/>
   {[0,1].map(i=><g key={i}><rect x="49" y={41+i*14} width="60" height="9" rx="2" fill="#d3c9da"/><path d={'M55 '+(45+i*14)+'h25'}/></g>)}<circle cx="124" cy="46" r="3.5" fill={online?'#50c9b5':'#a69a93'}/><path d="M118 61h10"/>
   <path d="M16 56h12v-9h13m115 2h12v-8h10" stroke="#80777b"/><circle cx="15" cy="56" r="2.6" fill="#ffda72"/><circle cx="180" cy="41" r="2.6" fill="#f2afc8"/>
 </svg>;
}

export function EmptyTray({searching=false}:{searching?:boolean}){
 return <svg className="empty-tray-art" viewBox="0 0 192 109" fill="none" stroke="#392d31" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
   <path fill="#aca696" stroke="none" d="m24 94 106 3 36-15-109-5z"/>
   <path d="m30 60 31-18 96 5-26 17z" fill="#c0aaba"/><path d="m30 60 31-18 2 22-28 13z" fill="#baa99f"/>
   {searching?<><path d="m51 53 4-29 29 1 6 7 48 2-5 29z" fill="#f1bbcb"/><path d="m62 53 5-33 51 4 13 14-4 22z" fill="#fff5df"/><path d="m118 24-1 13 14 1" fill="#ffdc79"/><path d="m77 34 30 3m-32 5 26 2" stroke="#958580"/></>:<><path d="m43 59 21-12 78 4-17 12z" fill="#f3ddbe"/><path d="m64 48 1 11 57 3" stroke="#ac9b86"/><path d="M83 20v15m-5-5 5 5 5-5" stroke="#82776a"/></>}
   <path d="m31 59 101 5 25-17-3 28-26 16-93-6z" fill="#91c7b5"/><path d="m131 64 26-17-3 28-26 16z" fill="#6b9f96"/><path d="m31 59 101 5-4 27-93-6z" fill="#b4d7c7"/><path d="m61 68 43 2-1 10-42-2z" fill="#fff4dd"/><path d="m69 73 26 1" stroke="#a09187"/>
   {searching?<g><path d="m138 53 14 12" strokeWidth="5"/><circle cx="130" cy="45" r="14" fill="#ffde7a"/><circle cx="130" cy="45" r="9" fill="#f9eadc"/></g>:<><path d="m144 28 5-6m-1 14 9-1m-92-22 2-4" stroke="#8d7778"/><circle cx="43" cy="27" r="2" fill="#ffdc79"/></>}
 </svg>;
}
