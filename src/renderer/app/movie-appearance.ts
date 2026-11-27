export const movieWorkspaceCss = `
  html,html.dark {color-scheme:light!important;--c-page:255 247 235!important;--c-surface:252 242 230!important;--c-surface-raised:255 248 238!important;--c-card:255 247 235!important;--c-chip:239 227 210!important;--c-hover:230 220 240!important;--c-line:91 70 78!important;--c-content:53 40 44!important;--c-muted:100 80 78!important;--c-faint:112 89 85!important;--c-accent:81 205 188!important;--c-accent-hover:107 215 199!important;--c-on-accent:46 37 40!important;}
  body {font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif!important;}
  .card {border:1px solid #44343c!important;border-radius:9px!important;box-shadow:3px 4px 0 #b0a599!important;}
  :is(.btn,.btn-primary,.btn-ghost,.btn-sm){border:1px solid #6d565c!important;border-radius:5px!important;box-shadow:2px 2px 0 #b2a49a!important;}
  .btn-primary{background:#ffdb68!important;color:#35282c!important;}
  :is(.btn,.btn-primary,.btn-ghost,.btn-sm):active{transform:translate(1px,1px);box-shadow:none!important;}
  .input{border:1px solid #8d766d!important;border-radius:6px!important;background:#fffaf2!important;}
  input[aria-label="搜索影片"]{min-height:46px!important;padding:10px 15px!important;}
  .episode-active{background:#51cdbc!important;border:1px solid #44343c!important;box-shadow:2px 3px 0 #a1afa0!important;color:#35282c!important;}
  [role="dialog"]{border:1px solid #44343c!important;box-shadow:5px 6px 0 #968992!important;border-radius:10px!important;}
  :is(button,a,input,select):focus-visible{outline:2px solid #08746b!important;outline-offset:2px!important;}
  @media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;}}
  header:has(a[aria-label="LibreTV 首页"]) { display: none !important; }
  header nav a[href="/live"], header nav a[href="/about"],
  header nav button[aria-label="下载管理"],
  header nav button[aria-label="观看历史"],
  header nav button[aria-label^="切换主题"],
  section[aria-label="影视榜单推荐"],
  section[aria-label="豆瓣推荐"],
  main > section > header:has(h1.brand-gradient) { display: none !important; }
  main > section:has(input[aria-label="搜索影片"]) { margin-top: 20px !important; }
  input[aria-label="搜索影片"] { font-size: 15px !important; }
`;
