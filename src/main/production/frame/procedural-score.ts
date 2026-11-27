import {promises as fs} from 'node:fs';
import path from 'node:path';

export interface ProceduralScoreSection {
  startSec: number;
  endSec: number;
  intensity: number;
  mood?: string;
}

export interface ProceduralScorePlan {
  bpm: number;
  rootMidi: number;
  scale: 'minorPentatonic' | 'majorPentatonic' | 'minor';
  sections: ProceduralScoreSection[];
  volume: number;
}

const SAMPLE_RATE=44_100;
const scales:Record<ProceduralScorePlan['scale'],number[]>={
  minorPentatonic:[0,3,5,7,10],
  majorPentatonic:[0,2,4,7,9],
  minor:[0,2,3,5,7,8,10],
};

function midiFrequency(note:number):number {
  return 440*2**((note-69)/12);
}

/** Deterministic, original temporary score used when no music provider or uploaded cue is available. */
export async function renderProceduralScore(filename:string,duration:number,plan:ProceduralScorePlan,seed:number):Promise<void> {
  const frames=Math.max(1,Math.ceil(duration*SAMPLE_RATE));
  const samples=new Float32Array(frames);
  const beat=60/plan.bpm;
  const step=beat/2;
  const intervals=scales[plan.scale]||scales.minorPentatonic;
  let random=seed>>>0||0x9e3779b9;
  const noise=()=>{random=(Math.imul(random,1664525)+1013904223)>>>0;return random/0xffffffff*2-1;};
  const sections=plan.sections.length?plan.sections:[{startSec:0,endSec:duration,intensity:.45,mood:'neutral'}];
  const intensityAt=(time:number)=>{
    const section=sections.find(item=>time>=item.startSec&&time<item.endSec)||sections.at(-1)!;
    return Math.max(0,Math.min(1,section.intensity));
  };
  const addPluck=(start:number,note:number,gain:number)=>{
    const begin=Math.max(0,Math.floor(start*SAMPLE_RATE)),length=Math.max(1,Math.floor(Math.min(1.2,duration-start)*SAMPLE_RATE));
    const frequency=midiFrequency(note);
    for(let index=0;index<length&&begin+index<frames;index++){
      const time=index/SAMPLE_RATE,attack=Math.min(1,time/.012),decay=Math.exp(-time*4.8);
      samples[begin+index]+=gain*attack*decay*(Math.sin(2*Math.PI*frequency*time)+.24*Math.sin(4*Math.PI*frequency*time)+.08*Math.sin(6*Math.PI*frequency*time));
    }
  };
  const addBass=(start:number,note:number,gain:number)=>{
    const begin=Math.max(0,Math.floor(start*SAMPLE_RATE)),length=Math.max(1,Math.floor(Math.min(beat*1.7,duration-start)*SAMPLE_RATE));
    const frequency=midiFrequency(note);
    for(let index=0;index<length&&begin+index<frames;index++){
      const time=index/SAMPLE_RATE,attack=Math.min(1,time/.025),release=Math.min(1,(length-index)/(SAMPLE_RATE*.08));
      samples[begin+index]+=gain*attack*release*Math.sin(2*Math.PI*frequency*time);
    }
  };
  const addTick=(start:number,gain:number)=>{
    const begin=Math.max(0,Math.floor(start*SAMPLE_RATE)),length=Math.min(Math.floor(.065*SAMPLE_RATE),frames-begin);
    let low=0;
    for(let index=0;index<length;index++){
      const decay=Math.exp(-index/(SAMPLE_RATE*.012));low=low*.72+noise()*.28;
      samples[begin+index]+=gain*decay*low;
    }
  };
  const motif=[0,2,4,2,7,4,2,4];
  for(let index=0,time=0;time<duration;index++,time=index*step){
    const intensity=intensityAt(time);
    if(index%2===0)addBass(time,plan.rootMidi+((index/2)%4===3?-4:0),.08+.04*intensity);
    if(index%4!==3||intensity>.5)addPluck(time,plan.rootMidi+12+intervals[motif[index%motif.length]%intervals.length]+(index%16>=8?12:0),.055+.07*intensity);
    if(intensity>.3&&index%4===2)addTick(time,.018+.025*intensity);
    if(intensity>.7&&index%8===6)addTick(time+step*.5,.014+.02*intensity);
  }
  const fade=Math.min(2,duration/8);
  let peak=0;
  for(const sample of samples)peak=Math.max(peak,Math.abs(sample));
  const normalization=peak>0?.72/peak:1;
  for(let index=0;index<frames;index++){
    const time=index/SAMPLE_RATE;
    const edge=Math.min(1,time/Math.max(.001,fade),Math.min(1,(duration-time)/Math.max(.001,fade)));
    samples[index]=Math.tanh(samples[index]*normalization)*edge;
  }
  const dataBytes=frames*2,buffer=Buffer.alloc(44+dataBytes);
  buffer.write('RIFF',0,'ascii');buffer.writeUInt32LE(36+dataBytes,4);buffer.write('WAVE',8,'ascii');
  buffer.write('fmt ',12,'ascii');buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);
  buffer.writeUInt32LE(SAMPLE_RATE,24);buffer.writeUInt32LE(SAMPLE_RATE*2,28);buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);
  buffer.write('data',36,'ascii');buffer.writeUInt32LE(dataBytes,40);
  for(let index=0;index<frames;index++)buffer.writeInt16LE(Math.max(-32767,Math.min(32767,Math.round(samples[index]*32767))),44+index*2);
  await fs.mkdir(path.dirname(filename),{recursive:true});
  await fs.writeFile(filename,buffer);
}
