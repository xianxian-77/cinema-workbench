// Local +Z faces the work surface. Every pose is computed from rest so a new
// destination cannot inherit a raised arm or an old prop.
export function animateStation(room,id,seconds){
  const {arms,body,card,pencil}=room;
  const l=arms[0].rotation,r=arms[1].rotation;
  const wave=Math.sin(seconds*2),slow=Math.sin(seconds*.95);
  l.set(0,0,0);r.set(0,0,0);body.rotation.set(0,0,0);
  card.visible=id==='assets';pencil.visible=id==='prompts';
  switch(id){
    case 'script':
      l.x=-1.04+.16*Math.sin(seconds*8);r.x=-1.04-.16*Math.sin(seconds*8);
      body.rotation.x=.18+.018*wave;break;
    case 'shots':
      r.x=-1.46+.16*slow;r.z=.22+.29*wave;
      body.rotation.y=.10*slow;break;
    case 'assets':
      l.x=-1.20;r.x=-.96-.23*wave;
      l.z=-.20+.18*slow;body.rotation.x=.13+.05*wave;break;
    case 'prompts':
      r.x=-1.28+.18*Math.cos(seconds*2.6);r.z=.12+.32*Math.sin(seconds*2.6);
      l.x=-.43;body.rotation.y=.09*wave;break;
    case 'video':
      l.x=-2.14;r.x=-2.13;l.z=-.28;r.z=.28;
      body.rotation.y=.23*slow;body.rotation.z=.04*wave;break;
    case 'edit':
      l.x=-.71+.12*slow;r.x=-1.05+.14*Math.cos(seconds*3);
      r.z=.16+.19*Math.sin(seconds*3);body.rotation.y=.09*slow;break;
  }
}
