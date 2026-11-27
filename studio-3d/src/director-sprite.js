import * as T from 'three';

// Each texel is one piece of the director's silhouette. The face and the
// opening between the feet survive the final one-bit screen pass.
const body=[
 '....#####....','...#wwwww#...','..#wwwwwww#..','..#########..',
 '.#wwwwwwwww#.','..#########..','...#wwwww#...','...#wwwww#...',
 '...#wwwww#...','....#www#....','..###www###..','.#ww#www#ww#.',
 '.#ww#www#ww#.','.#ww#www#ww#.','..###www###..','....#####....'
];
const feet=[
 ['...#ww#ww#...','...#ww.ww#...','...###.###...','..#ww#.#ww#..'],
 ['...#ww#ww#...','..#ww#.#ww#..','.####..###...','#www#..#ww#..']
];
export function directorSprite(scene,actor){
  const w=13,h=20,tiles=8,data=new Uint8Array(w*h*4*tiles);
  for(let tile=0;tile<tiles;tile++){
    const rows=[...body,...feet[tile%2]],direction=Math.floor(tile/2);
    rows.forEach((row,y)=>[...row].forEach((pixel,x)=>{
      if(pixel==='.')return;
      const eye=y===7&&(direction===0?(x===5||x===7):direction===1?x===8:direction===2?x===4:false);
      const value=pixel==='#'||eye?0:255,k=((h-1-y)*w*tiles+tile*w+x)*4;
      data.set([value,value,value,255],k);
    }));
  }
  const texture=new T.DataTexture(data,w*tiles,h);
  texture.magFilter=texture.minFilter=T.NearestFilter;texture.needsUpdate=true;
  const uniforms={atlas:{value:texture},tile:{value:0}};
  const material=new T.ShaderMaterial({uniforms,vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec2 vUv;uniform float tile;uniform sampler2D atlas;
    void main(){vec4 ink=texture2D(atlas,vec2((clamp(vUv.x,.001,.999)+tile)/8.,vUv.y));
    if(ink.a<.5)discard;gl_FragColor=vec4(ink.rgb,.7);}`});
  const mesh=new T.Mesh(new T.PlaneGeometry(1,1).translate(0,.5,0),material);
  scene.add(mesh);mesh.visible=false;mesh.userData.actor=true;
  function update(cam,scale,block,gait,walking){
    const up=cam.matrixWorld.elements[5],height=1.43*up*scale,cells=height/block;
    const visible=cells<(mesh.visible?28:24),changed=mesh.visible!==visible;
    mesh.visible=visible;actor.visible=!visible;
    if(visible){
      const size=Math.max(height,20*block)/scale;
      mesh.position.copy(actor.position);mesh.quaternion.copy(cam.quaternion);mesh.scale.set(size*w/h,size,1);
      const angle=actor.rotation.y-Math.atan2(cam.matrixWorld.elements[8],cam.matrixWorld.elements[10]);
      const facing=Math.cos(angle),direction=facing>.52?0:facing<-.52?3:Math.sin(angle)>0?1:2;
      uniforms.tile.value=2*direction+(walking&&Math.sin(gait)<0?1:0);
    }
    return changed;
  }
  return {mesh,update};
}
