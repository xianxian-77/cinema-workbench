// All geometry lands on a 128 × 56 pixel grid. Motion is confined to the hands and work surface.
const surfaces = {
  text: '<path fill="white" d="M71 12h32v21H71zM66 33h42v7H66z"/><path fill="black" d="M75 16h21v2H75zm0 5h16v2H75zm0 5h10v2H75zM70 35h28v2H70z"/><path class="typing" fill="black" d="M87 26h2v3h-2z"/>',
  image: '<path fill="white" d="M67 10h43v29H67z"/><path d="M70 13h37v23H70z"/><path fill="white" d="M73 32l10-11 7 6 5-5 9 10zM98 16h4v4h-4z"/><path class="scan" fill="white" d="M69 14h39v1H69z"/>',
  video: '<defs><pattern id="film" width="13" height="16" patternUnits="userSpaceOnUse"><path fill="white" d="M0 0h13v16H0z"/><path d="M2 3h9v10H2zM3 0h3v2H3zm0 14h3v2H3z"/><path fill="white" d="m4 10 4-4 2 4z"/></pattern><clipPath id="screen"><path d="M68 20h42v16H68z"/></clipPath></defs><path fill="white" d="M66 18h46v20H66zM71 10h10v6H71zm16 0h10v6H87z"/><g clip-path="url(#screen)"><path class="strip" fill="url(#film)" d="M54 20h70v16H54z"/></g>',
};

const artwork = Object.fromEntries(Object.entries(surfaces).map(([kind, surface]) => {
  const svg = `<svg class="generation-art" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 56" shape-rendering="crispEdges">
    <style>@media(prefers-reduced-motion:no-preference){
      .generation-art .hand{animation:studio-generation-tap .8s steps(2,end) infinite alternate}.generation-art .typing{animation:studio-generation-blink 1s steps(1,end) infinite}
      .generation-art .scan{animation:studio-generation-scan 2.4s steps(10,end) infinite alternate}.generation-art .strip{animation:studio-generation-roll 1.3s steps(13,end) infinite}}
      @keyframes studio-generation-tap{to{transform:translateY(2px)}}@keyframes studio-generation-blink{50%{opacity:0}}@keyframes studio-generation-scan{to{transform:translateY(20px)}}@keyframes studio-generation-roll{to{transform:translateX(13px)}}</style>
    <path class="generation-art-field" d="M0 0h128v56H0z"/><path fill="white" d="M10 48h108v1H10zM53 40h62v2H53zm3 2h2v6h-2zm53 0h2v6h-2z"/>
    <g fill="white"><path d="M28 10h14v3H28zm-4 3h22v3H24zm-3 3h29v3H21zM27 20h16v10H27zM26 31h17v11H26zM28 42h5v5h-5zm10 0h5v5h-5z"/>
    <path class="hand" d="M44 31h4v3h8v3H44z"/></g>
    <path d="M38 22h2v3h-2zm-8 10h3v8h-3z"/>${surface}</svg>`;
  return [kind, svg];
}));

export type GenerationKind = 'text' | 'image' | 'video';

export function generationKind(title: string): GenerationKind {
  const operation = title.split(' · ').at(-1) || title;
  if (/提示词|方案|分场|剧本|白模/.test(operation)) return 'text';
  if (/视频|成片|剪辑|走片/.test(operation)) return 'video';
  return /图|绘|显影/.test(operation) ? 'image' : 'text';
}

export function generationArtwork(title: string): string {
  return artwork[generationKind(title)];
}
