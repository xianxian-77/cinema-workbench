import type {Page} from './shared';

const ink='#8b9382',sage='#dce3cd',lilac='#e1d5eb',yellow='#f5e8b8',paper='#fbf3e5';

/** Decorative subject studies use the page's spare space; content density decides what remains visible. */
export function WorkspacePageArtwork({page}:{page:Page}) {
  if(page==='projects')return null;
  return <svg className={`workspace-page-artwork workspace-page-artwork-${page}`} viewBox="0 0 1100 800" preserveAspectRatio="none" fill="none" stroke={ink} strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" style={{pointerEvents:'none'}}>
    {page==='create'&&<>
      <path d="M-20 132H23Q43 132 43 152V320Q43 340 23 340H-20" fill={lilac}/>
      <path d="M-12 146H12Q29 146 29 163V307Q29 324 12 324H-12"/>
      <path d="M16 174H31V189M31 286V301H16"/>
      <g className="ambient-node ambient-node-one"><rect x="5" y="220" width="23" height="23" rx="4" fill={yellow}/><path d="M11 232H22M16.5 226.5V237.5"/></g>
      <circle cx="1106" cy="472" r="43" fill={sage}/><circle cx="1106" cy="472" r="31"/>
      <path d="M1081 509L1064 548Q1061 555 1068 558Q1074 561 1077 554L1094 515" fill={yellow}/>
      <path d="M1082 452Q1088 443 1098 442"/>
      <path d="M67 800V756Q67 741 82 741H249Q264 741 264 756V800" fill={sage}/>
      <path d="M82 800V768Q82 756 94 756H234Q246 756 246 768V800" fill={paper}/>
      <path d="M97 784V770H111M217 770H231V784"/>
      <g className="ambient-node ambient-node-two"><rect x="273" y="756" width="41" height="31" rx="5" fill={lilac}/><path d="M281 780L291 770L299 775L307 766"/></g>
    </>}
    {page==='skills'&&<>
      <g className="page-art-skills-focus">
        <path d="M655 265H956Q993 265 993 302V511Q993 548 956 548H708L655 501Z" fill={sage} stroke="none"/>
        <path d="M648 290L950 249L996 493L693 534Z" fill="#b4b5a7" stroke="none"/>
        <path d="M637 277L939 236L985 480L682 521Z" fill={lilac}/>
        <path d="M660 308L917 272M666 320L923 284" stroke="#a69aaf"/>
        <g className="page-art-skills-sheet">
          <path d="M581 320L694 291L799 326L915 296V502L800 530L695 495L581 524Z" fill={paper}/>
          <path d="M587 526L695 501L800 536L920 507V515L800 545L695 510L587 536Z" fill="#b4b5a7" stroke="none"/>
          <path d="M694 291V495M799 326V530" stroke="#b1a58e"/>
          <path d="M597 340L680 318V460L597 482Z" fill="#d4e3d5"/>
          <path d="M709 321L785 347V490L709 464Z" fill="#e5deeb"/>
          <path d="M815 345L899 323V466L815 488Z" fill="#f4e5af"/>
          <path d="M597 444L625 403L648 425L680 372V460L597 482Z" fill="#adcabe"/>
          <path d="M709 440L735 404L752 426L785 394V490L709 464Z" fill="#c0b5d3"/>
          <path d="M815 449L843 406L863 428L899 382V466L815 488Z" fill="#c8ceac"/>
          <circle cx="655" cy="352" r="12" fill={yellow}/><circle cx="763" cy="372" r="12" fill={paper}/><circle cx="873" cy="357" r="12" fill="#c8e0d4"/>
          <path d="M608 498L657 485M720 482L766 498M828 505L879 492" stroke="#b1a58e"/>
        </g>
        <path d="M544 301V278H567M952 550H978V526" stroke="#aaa28e"/>
        <path d="M952 337H1030Q1050 337 1050 357V481Q1050 501 1030 501H1010M539 418H559" stroke="#b9baa5"/>
        <g className="page-art-orbit-dot"><circle cx="1018" cy="337" r="7" fill="#a9d8cb"/><path d="M1018 334V340M1015 337H1021"/></g>
        <path d="M548 501L553 512L565 516L553 521L548 533L543 521L531 516L543 512Z" fill={yellow}/>
        <circle cx="593" cy="278" r="3" fill={lilac}/><circle cx="1024" cy="547" r="3" fill={sage}/>
      </g>
      <g className="page-art-skills-ground">
        <path d="M100 800V746Q100 722 124 722H387Q411 722 432 703L471 669Q494 648 528 648H836Q881 648 908 621L943 586Q965 564 1001 564H1100V800Z" fill="#e8e8d7" stroke="none"/>
        <path d="M87 706H322Q370 706 400 674L425 648Q456 615 505 615H755Q815 615 854 574L867 560" stroke="#c0afcf" strokeWidth="1.4"/>
        <path d="M90 722H325Q377 722 413 684L438 658Q463 632 505 632H755Q822 632 867 585L879 572" stroke="#c0afcf" strokeWidth="1.4"/>
        <g className="page-art-strip">
          <path d="M332 664L471 685L616 655L764 681L918 642V711L764 749L616 723L471 753L332 732Z" fill="#b4b5a7" stroke="none"/>
          <path d="M325 656L464 677L609 647L757 673L911 634V701L757 739L609 713L464 743L325 722Z" fill={paper}/>
          <path d="M339 672L450 688V727L339 710Z" fill={lilac}/>
          <path d="M477 688L595 664V701L477 726Z" fill="#c7ddd0"/>
          <path d="M622 665L743 686V724L622 703Z" fill={yellow}/>
          <path d="M770 685L897 653V690L770 722Z" fill="#d9cde5"/>
          <path d="M464 677V743M609 647V713M757 673V739"/>
          <path d="M350 663L361 665M385 668L396 670M420 673L431 675M495 671L506 669M538 662L549 660M578 654L589 652M643 653L654 655M685 660L696 662M727 667L738 669M789 665L800 662M833 654L844 651M875 643L886 640" stroke="#b9b1a0" strokeWidth="3"/>
        </g>
        <path d="M164 640H194M179 625V655" stroke="#bcb092"/><circle cx="249" cy="753" r="9" fill={lilac}/>
        <g className="page-art-orbit-dot"><path d="M416 638L425 629L434 638L425 647Z" fill={yellow}/></g>
        <path d="M1001 643V715M988 657H1014M988 701H1014" stroke="#b4bfaa"/>
      </g>
    </>}
    {page==='library'&&<>
      <g className="page-art-library-ground">
        <path d="M181 800V686Q181 657 210 657H403Q432 657 451 637L479 608Q499 587 527 587H711Q739 587 760 609L795 645Q815 666 846 666H1011V800Z" fill="#e5e4d2" stroke="none"/>
        <path d="M231 678H335Q363 678 363 650V610Q363 583 390 583H675Q703 583 703 611V651Q703 678 730 678H929" stroke="#b4a2c0"/>
        <path d="M231 694H339Q379 694 379 654V615Q379 599 395 599H670Q687 599 687 615V653Q687 694 729 694H929" stroke="#b4a2c0"/>
        <path d="M410 715V650L448 624H513L535 646H646V715Z" fill="#b5b4a5" stroke="none"/>
        <path d="M402 707V642L440 616H505L527 638H638V707Z" fill={lilac}/>
        <path d="M402 642H638M425 662H480M425 676H463"/>
        <path d="M542 707V657H670L694 681V731H566Z" fill={paper}/><path d="M670 657V681H694M561 678H641M561 689H623M582 713H656"/>
        <g className="page-art-orbit-dot"><rect x="317" y="669" width="18" height="18" rx="3" fill={yellow}/><rect x="759" y="669" width="18" height="18" rx="3" fill="#b9d6c4"/></g>
        <circle cx="804" cy="735" r="8" fill={lilac}/><path d="M271 737H293M282 726V748"/>
      </g>
      <path d="M-12 160H25Q41 160 41 176V492Q41 508 25 508H-12" fill={sage}/>
      <path d="M-9 177H27V273H-9M-9 286H27V382H-9M-9 395H27V491H-9"/>
      <path d="M3 198H18V209H3ZM3 307H18V318H3ZM3 416H18V427H3Z" fill={paper}/>
      <g className="ambient-node ambient-node-one"><path d="M-6 225H17V266H-6" fill={yellow}/></g>
      <path d="M1110 294H1082Q1067 294 1067 309V425Q1067 440 1082 440H1110" fill={lilac}/>
      <path d="M1110 311H1092Q1081 311 1081 322V411Q1081 423 1092 423H1110M1090 342H1111M1090 352H1111"/>
      <path d="M49 800V761Q49 747 63 747H342Q356 747 356 761V800" fill={sage}/>
      <path d="M65 800V772Q65 763 74 763H330Q339 763 339 772V800M158 763V800M249 763V800"/>
      <rect x="96" y="774" width="32" height="10" rx="3" fill={paper}/><rect x="187" y="774" width="32" height="10" rx="3" fill={yellow}/><rect x="278" y="774" width="32" height="10" rx="3" fill={paper}/>
      <g className="ambient-node ambient-node-two"><path d="M367 791V753Q367 749 371 749H397L407 759V791Z" fill={lilac}/><path d="M397 749V759H407M375 768H399M375 777H394"/></g>
    </>}
    {page==='jobs'&&<>
      <path d="M-8 144H10Q30 144 30 164V586Q30 610 6 610H-8M-8 162H7Q14 162 14 169V580Q14 591 3 591H-8"/>
      <g className="ambient-node ambient-node-one"><rect x="21" y="218" width="18" height="31" rx="5" fill={sage}/></g>
      <rect x="21" y="364" width="18" height="31" rx="5" fill={yellow}/>
      <path d="M1106 139H1091Q1068 139 1068 162V687Q1068 735 1020 735H965Q929 735 929 771V808M1085 162V686Q1085 752 1020 752H989Q965 752 965 776V808"/>
      <path d="M1068 650V690Q1068 767 1107 767"/>
      <g className="ambient-node ambient-node-two"><rect x="1058" y="286" width="21" height="32" rx="5" fill={lilac}/></g>
      <g className="ambient-node ambient-node-three"><rect x="1058" y="512" width="21" height="32" rx="5" fill={yellow}/></g>
      <path d="M0 744H128Q160 744 180 767Q198 788 230 788H392M0 765H123Q145 765 163 786Q182 808 215 808"/>
      <rect x="37" y="733" width="45" height="23" rx="5" fill={sage}/><rect x="237" y="777" width="45" height="23" rx="5" fill={lilac}/>
      <path d="M884 800V779Q884 765 898 765H920Q934 765 934 779V800" fill={yellow}/>
    </>}
    {page==='settings'&&<>
      <circle cx="-16" cy="372" r="57" fill={lilac}/><circle cx="-16" cy="372" r="42" fill={paper}/><circle cx="-16" cy="372" r="24" fill={sage}/>
      <path d="M23 342L29 337M32 357L39 354M34 375H41M28 393L35 397M17 407L22 413"/>
      <path d="M-14 370L14 350"/>
      <circle cx="1119" cy="261" r="66"/><circle cx="1119" cy="261" r="48" fill={sage}/><circle cx="1119" cy="261" r="29" fill={yellow}/>
      <path d="M1068 226L1061 222M1060 245L1052 243M1060 274L1052 276M1068 294L1061 298M1081 309L1076 316"/>
      <path d="M1067 511H1105M1067 531H1105M1067 551H1105"/>
      <g className="ambient-node ambient-node-one"><rect x="1062" y="517" width="15" height="28" rx="4" fill={lilac}/></g>
      <path d="M715 765H1104M715 787H1104"/>
      <rect x="760" y="752" width="42" height="26" rx="6" fill={yellow}/><path d="M776 759V771M783 759V771"/>
      <rect x="930" y="774" width="42" height="26" rx="6" fill={sage}/><path d="M946 781V793M953 781V793"/>
      <path d="M76 800A66 66 0 0 1 208 800M93 800A49 49 0 0 1 191 800"/>
      <path d="M115 800A27 27 0 0 1 169 800" fill={lilac}/><path d="M142 739V745M110 747L113 752M174 747L171 752"/>
    </>}
  </svg>;
}
