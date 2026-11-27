// Color the surfaces before rasterization. The antialiased drawing buffer
// retains the fractional coverage of a moving outline, including verticals.
export function preparePixelMaterials(scene){
  const prepared=new Set();
  scene.traverse(object=>{
    const material=object.material;
    if(!material||prepared.has(material)||!(material.isMeshBasicMaterial||material.isLineMaterial))return;
    prepared.add(material);
    material.onBeforeCompile=shader=>{
      shader.fragmentShader=shader.fragmentShader.replace('#include <colorspace_fragment>', `
        vec3 paint=gl_FragColor.rgb;
        float luma=dot(paint,vec3(.2126,.7152,.0722));
        #ifdef USE_MAP
          float edge=max(.001,.5*fwidth(luma));
          float white=smoothstep(.0961-edge,.0961+edge,luma);
        #else
          float white=step(.0961,luma);
        #endif
        bool highlight=min(paint.r,paint.g)-paint.b>.48 && abs(paint.r-paint.g)<.24;
        gl_FragColor.rgb=highlight?vec3(1.,1.,0.):vec3(white);
      `);
    };
  });
}
export function pixelRenderer(renderer){
  const nativeAA=renderer.getContext().getContextAttributes()?.antialias;
  let block=2,detail=-1;
  renderer.info.autoReset=false;
  return {
    get cellSize(){return block},
    detailAt(pixelsPerMetre){
      const cells=pixelsPerMetre/block;
      if(detail<0)detail=cells<18?0:cells<31?1:2;
      if(detail===0&&cells>20)detail=1;
      if(detail===1&&cells>33)detail=2;
      if(detail===2&&cells<28)detail=1;
      if(detail===1&&cells<16)detail=0;
      return detail;
    },
    resize(width,height){
      // Extra samples help long near-verticals on Retina. Bound their cost on
      // large displays. Supersample when the default framebuffer has no MSAA.
      const desired=nativeAA?Math.min(window.devicePixelRatio||1,1.5):2;
      const ratio=Math.max(1,Math.min(desired,Math.sqrt(2_100_000/(width*height))));
      renderer.setDrawingBufferSize(width,height,ratio);
      block=width>=1000?3:2;
    },
    paint(scene,cam,rect){
      if(rect)renderer.setScissor(rect[0],rect[1],rect[2]-rect[0],rect[3]-rect[1]);
      renderer.setScissorTest(!!rect);
      renderer.info.reset();
      renderer.render(scene,cam);
      renderer.setScissorTest(false);
    }
  };
}
