let loading;
// A classic script also loads offline under file://, without a CORS fetch.
// Decode these four thumbnails only when a work module actually requests them.
export function examplePictures(){
  if(loading)return loading;
  loading=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='images/pictures.js';
    script.onload=()=>{
      try{
        const pictures={};
        for(const [name,data] of Object.entries(window.studioExamplePictures)){
          const bytes=Uint8Array.from(atob(data),ch=>ch.charCodeAt(0));
          pictures[name]=new File([bytes],name+'.jpg',{type:'image/jpeg'});
        }
        delete window.studioExamplePictures;resolve(pictures);
      }catch(err){loading=null;reject(err)}finally{script.remove()}
    };
    script.onerror=()=>{script.remove();loading=null;reject(Error('示例图片未能读取。'))};
    document.head.append(script);
  });return loading;
}
