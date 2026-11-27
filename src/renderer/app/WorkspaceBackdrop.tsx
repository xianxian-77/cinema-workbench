import {useEffect,useRef,useState} from 'react';
import type {Page} from './shared';
import {WorkspacePageArtwork} from './WorkspacePageArtwork';

/** Decorative only: it never owns layout, focus or pointer input. */
export function WorkspaceBackdrop({page}:{page:Page}){
  const root=useRef<HTMLDivElement>(null);
  const [paused,setPaused]=useState(false);
  useEffect(()=>{
    let inView=true;
    const update=()=>setPaused(!inView||document.visibilityState==='hidden');
    const observer=new IntersectionObserver(([entry])=>{inView=entry.isIntersecting;update();});
    if(root.current)observer.observe(root.current);
    document.addEventListener('visibilitychange',update);update();
    return()=>{observer.disconnect();document.removeEventListener('visibilitychange',update);};
  },[]);
  return <div ref={root} className="workspace-backdrop" data-page={page} data-paused={paused} aria-hidden="true">
    <div className="ambient-home">
    <svg className="ambient-window" viewBox="0 0 320 400" fill="none">
      <rect className="ambient-paper" x="24" y="36" width="266" height="288" rx="29" fill="#ded0ec"/>
      <circle cx="40" cy="270" r="134" fill="#fae8ac"/>
      <g stroke="#756e69" strokeWidth="1.25"><rect x="-28" y="8" width="294" height="284" rx="31"/><rect x="-48" y="30" width="292" height="240" rx="25"/></g>
    </svg>
    <svg className="ambient-tracks" viewBox="0 0 210 720" fill="none" preserveAspectRatio="none">
      <path d="M214 8C154 22 145 48 145 98V484C145 594 74 646-15 679" stroke="#96a48c" strokeWidth="1.2"/>
      <path d="M214 25C171 40 161 62 161 108V484C161 611 86 663-15 697" stroke="#96a48c" strokeWidth="1.2"/>
      <g className="ambient-node ambient-node-one"><rect x="136" y="145" width="19" height="19" rx="4" fill="#d9c6e6" stroke="#94869d"/></g>
      <g className="ambient-node ambient-node-two"><rect x="136" y="344" width="19" height="19" rx="4" fill="#cbd7b8" stroke="#8a987a"/></g>
      <g className="ambient-node ambient-node-three"><rect x="108" y="584" width="19" height="19" rx="4" fill="#e2d2eb" stroke="#94869d"/></g>
    </svg>
    <svg className="ambient-ground" viewBox="0 0 1000 260" preserveAspectRatio="none" fill="none">
      <path d="M0 260V179Q0 129 55 129H801Q849 129 872 83L890 47Q917 0 1000 0V260Z" fill="#dfe3cf"/>
      <circle cx="646" cy="255" r="177" stroke="#c6a7db" strokeWidth="1.6"/>
    </svg>
    <div className="ambient-dot-field"/>
    </div>
    {page==='projects'?<>
      <svg className="workspace-stage-art ambient-script" viewBox="0 0 1100 800" preserveAspectRatio="none" fill="none">
        <path d="M-50 94H18Q35 94 35 112V450Q35 468 18 468H-50" fill="#e4d6ec"/>
        <path d="M-50 74H6Q22 74 22 90V432H-50M-30 103H11M-30 127H11M-30 151H11" stroke="#a29a88"/>
        <path d="M370 814L396 757H782L807 800" fill="#e8e3cc"/>
        <path d="M394 778H764M403 763H780M1084 185V385M1074 206V358" stroke="#b0a18d"/>
        <rect className="ambient-node ambient-node-two" x="1068" y="260" width="14" height="32" rx="3" fill="#d4bdde" stroke="#aa91b2"/>
        <path d="M811 799L834 775L860 799" fill="#f3e2a5" stroke="#c3b179"/>
      </svg>
      <svg className="workspace-stage-art ambient-shots" viewBox="0 0 1100 800" preserveAspectRatio="none" fill="none">
        <path d="M-48 152H24V220M-48 342H24V274M1075 152V220M1075 342V274H1120" stroke="#aca292" strokeWidth="1.3"/>
        <path d="M-10 175H13V316H-10" fill="#e1dfc8"/>
        <g className="shot-background-sheet">
          <path d="M153 816V717Q153 687 183 687H461L505 655H725Q753 655 753 683V816Z" fill="#e5dbea"/>
          <path d="M211 816V751Q211 726 236 726H600L659 692H859Q882 692 882 717V816Z" fill="#dfe4cf"/>
          <path d="M251 806V745H586M251 765H447M625 705H854V774M781 774H854" stroke="#aaa78f" strokeWidth="1.25"/>
          <path d="M185 704H347M185 716H293" stroke="#b6a2bf"/>
          <circle cx="693" cy="792" r="96" stroke="#b5a0bf" strokeWidth="1.25"/>
          <circle cx="693" cy="792" r="71" fill="#f1e5b5"/>
          <path d="M693 755V769M657 792H671M715 792H729M693 814V828" stroke="#b9a57c"/>
          <path className="ambient-paper" d="M716 722L771 689H843L788 722Z" fill="#d3decb" stroke="#aab59d"/>
        </g>
        <path d="M1093 393C1023 393 1040 500 1093 500M1105 406C1042 406 1057 487 1105 487" stroke="#b9aac3"/>
        <circle className="ambient-node" cx="1066" cy="406" r="7" fill="#dac9e4" stroke="#aa97b6"/>
      </svg>
      <svg className="workspace-stage-art ambient-assets" viewBox="0 0 1100 800" preserveAspectRatio="none" fill="none">
        <rect x="-76" y="100" width="103" height="157" rx="10" fill="#ded3e8"/>
        <rect x="-90" y="84" width="104" height="157" rx="9" stroke="#a291ab"/>
        <path d="M-35 239L-3 210L16 227" stroke="#9d9a86"/>
        <circle cx="1085" cy="338" r="34" fill="#e5e5cf"/><circle cx="1103" cy="324" r="42" stroke="#a5af99"/>
        <g className="ambient-paper" stroke="#b2a79b"><rect x="276" y="774" width="84" height="33" rx="4" fill="#d4dfc9"/><rect x="365" y="774" width="84" height="33" rx="4" fill="#e0d3ea"/><rect x="454" y="774" width="84" height="33" rx="4" fill="#f1e3ac"/></g>
        <path d="M768 802V762H913V802M777 802V771H904V802" stroke="#ad9cb9"/>
      </svg>
      <svg className="workspace-stage-art ambient-prompts" viewBox="0 0 1100 800" preserveAspectRatio="none" fill="none">
        <path d="M12 142V552Q12 594 40 620M24 142V547Q24 580 45 606" stroke="#a7b19c"/>
        <rect className="ambient-node" x="5" y="212" width="15" height="15" rx="3" fill="#d9c9e4" stroke="#a499ac"/>
        <path d="M1084 126V598Q1084 670 1059 700" stroke="#b4a2c1"/>
        <rect className="ambient-node ambient-node-two" x="1076" y="320" width="15" height="15" rx="3" fill="#dedfc2" stroke="#a0a783"/>
        <path d="M260 810V780H476V764H624V748H806V810" fill="#e0e3ce"/>
        <path d="M278 780H463V765H605V749H788" stroke="#aab299"/>
        <rect className="ambient-node ambient-node-three" x="577" y="759" width="16" height="12" rx="3" fill="#e0d0eb" stroke="#b1a1bc"/>
      </svg>
      <svg className="workspace-stage-art ambient-video" viewBox="0 0 1100 800" preserveAspectRatio="none" fill="none">
        <circle cx="-75" cy="257" r="101" fill="#e0d7e9"/><circle cx="-75" cy="257" r="84" stroke="#ae9bbb"/><circle cx="-75" cy="257" r="64" stroke="#ae9bbb"/>
        <path d="M1073 132V598M1090 132V598" stroke="#a8b197"/>
        <path d="M1078 160H1085M1078 204H1085M1078 248H1085M1078 292H1085M1078 336H1085M1078 380H1085M1078 424H1085M1078 468H1085M1078 512H1085" stroke="#c2cbb1" strokeWidth="7"/>
        <path d="M282 800V765H790V800" fill="#e1e3cf"/>
        <path d="M296 780H774M296 790H774" stroke="#b3bda6"/>
        <rect className="ambient-node" x="1080" y="570" width="12" height="12" rx="3" fill="#dfcde8" stroke="#a895b2"/>
      </svg>
      <svg className="workspace-stage-art ambient-edit" viewBox="0 0 1100 800" preserveAspectRatio="none" fill="none">
        <path d="M8 200H29V483H8M1072 181H1091V493H1072" stroke="#af9cbb"/>
        <path d="M16 227H28M16 262H28M16 297H28M16 332H28M16 367H28" stroke="#b7ad9c"/>
        <g stroke="#b4ad9d"><rect x="198" y="754" width="188" height="16" rx="4" fill="#d5dec6"/><rect x="393" y="754" width="104" height="16" rx="4" fill="#e3d0e6"/><rect x="303" y="778" width="282" height="16" rx="4" fill="#eee1b0"/><rect x="596" y="778" width="134" height="16" rx="4" fill="#d4dfcd"/></g>
        <path d="M530 737V810" stroke="#bca3cb"/><path className="ambient-paper" d="M522 737H538L530 750Z" fill="#d7bfdf"/>
      </svg>
    </>:<WorkspacePageArtwork page={page}/>}
  </div>;
}
