import {getDocument} from 'pdfjs-dist/build/pdf.mjs';
import {WorkerMessageHandler} from 'pdfjs-dist/build/pdf.worker.mjs';
globalThis.pdfjsWorker={WorkerMessageHandler};
globalThis.readStudioPdf=async data=>{
  const task=getDocument({data,isEvalSupported:false,useWasm:false});
  try{
    const pdf=await task.promise,pages=[];
    for(let i=1;i<=pdf.numPages;i++){
      const page=await pdf.getPage(i),text=await page.getTextContent();
      pages.push(text.items.filter(i=>'str' in i).map(i=>i.str+(i.hasEOL?'\n':' ')).join(''));
      page.cleanup();
    }
    return pages.join('\n');
  }finally{await task.destroy()}
};
