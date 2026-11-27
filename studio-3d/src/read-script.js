// DOCX and PDF stay on this device. Load the PDF engine only when a PDF is selected.
async function wordText(bytes) {
  const view=new DataView(bytes),data=new Uint8Array(bytes);
  let tail=data.length-22;
  while(tail>=Math.max(0,data.length-65557)&&view.getUint32(tail,true)!==0x06054b50)tail--;
  if(tail<0||view.getUint32(tail,true)!==0x06054b50)throw Error('无法读取 DOCX 文件目录');
  let offset=view.getUint32(tail+16,true);
  for(let i=0;i<view.getUint16(tail+10,true);i++){
    if(view.getUint32(offset,true)!==0x02014b50)break;
    const length=view.getUint16(offset+28,true);
    const name=new TextDecoder().decode(data.subarray(offset+46,offset+46+length));
    if(name==='word/document.xml'){
      const header=view.getUint32(offset+42,true);
      const start=header+30+view.getUint16(header+26,true)+view.getUint16(header+28,true);
      const member=new Blob([data.subarray(start,start+view.getUint32(offset+20,true))]);
      if(view.getUint32(offset+24,true)>12*1024*1024)throw Error('文档正文过大，请分集导入。');
      const method=view.getUint16(offset+10,true);
      if(method!==0&&method!==8)throw Error('此 DOCX 的压缩格式无法读取。');
      const stream=method===8?member.stream().pipeThrough(new DecompressionStream('deflate-raw')):member.stream();
      const reader=stream.getReader(),parts=[];let size=0;
      for(;;){const {done,value}=await reader.read();if(done)break;
        size+=value.length;if(size>12*1024*1024){await reader.cancel();throw Error('文档正文过大。')}parts.push(value)}
      const xml=new DOMParser().parseFromString(await new Blob(parts).text(),'application/xml');
      if(xml.querySelector('parsererror'))throw Error('DOCX 正文损坏');
      return [...xml.getElementsByTagNameNS('*','p')].map(p=>[...p.getElementsByTagNameNS('*','t')].map(t=>t.textContent).join('')).join('\n');
    }
    offset+=46+length+view.getUint16(offset+30,true)+view.getUint16(offset+32,true);
  }
  throw Error('DOCX 中没有正文');
}
let pdfReady;
async function pdfText(file){
  if(!pdfReady)pdfReady=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='pdf-reader.min.js';
    script.onload=resolve;script.onerror=()=>{pdfReady=null;reject(Error('无法加载本地 PDF 阅读器'))};
    document.head.append(script);
  });
  await pdfReady;await globalThis.studioPdfReady;
  return globalThis.readStudioPdf(new Uint8Array(await file.arrayBuffer()));
}
export async function readScript(file){
  if(file.size>1024*1024)throw Error('每个剧本文件最多 1 MiB。');
  const ext=file.name.split('.').at(-1).toLowerCase();
  let body;
  if(['txt','md','markdown'].includes(ext))body=await file.text();
  else if(ext==='docx')body=await wordText(await file.arrayBuffer());
  else if(ext==='pdf')body=await pdfText(file);
  else throw Error('支持 TXT、Markdown、DOCX 和文字版 PDF。');
  if(!body.trim())throw Error('没有可读取的正文。扫描件请先转为文字。');
  return body;
}
