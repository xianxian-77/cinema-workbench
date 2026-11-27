import {test} from "node:test";
import assert from "node:assert/strict";
import {promises as fs} from "node:fs";
import os from "node:os";
import path from "node:path";
import {renderProceduralScore} from "../src/main/production/frame/procedural-score";

test("临时配乐输出具有可听峰值，时间线音量仍是独立混音参数",async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"studio-score-"));
  const filename=path.join(directory,"score.wav");
  try{
    await renderProceduralScore(filename,2,{
      bpm:112,
      rootMidi:50,
      scale:"minorPentatonic",
      volume:.18,
      sections:[{startSec:0,endSec:2,intensity:.6,mood:"playful tension"}],
    },42);
    const wav=await fs.readFile(filename);
    assert.equal(wav.toString("ascii",0,4),"RIFF");
    assert.equal(wav.toString("ascii",8,12),"WAVE");
    let peak=0;
    for(let offset=44;offset+1<wav.length;offset+=2)peak=Math.max(peak,Math.abs(wav.readInt16LE(offset))/32767);
    assert.ok(peak>.5,`临时配乐峰值过低：${peak}`);
  }finally{
    await fs.rm(directory,{recursive:true,force:true});
  }
});
