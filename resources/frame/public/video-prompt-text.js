'use strict';
// Presentation prose contains creative direction, never provider configuration.
globalThis.FrameVideoPromptText = {
  clean(value) {
    const model=/\b(?:seedance\s*\d+(?:\.\d+)?(?:[_-](?:vip|fast|pro|mini))*|claude[-_][a-z\d._-]+|gpt[-_][a-z\d._-]+|image2video|multimodal2video)\b/i;
    return String(value||'').split('\n').map(line=>{
      // Script speech is authored content, not generated platform commentary.
      if(/^\s*(?:原对白|对白|台词)[:：]/.test(line))return line;
      return (line.match(/[^，,；;。]+[，,；;。]?/g)||[]).filter(clause=>{
        if(/[「」“”"]/.test(clause))return true;
        return !model.test(clause)&&!/^\s*(?:(?:输出|视频)?分辨率(?:为|[:：])?\s*)?(?:480|720|1080)p\s*[，,；;。]?$/i.test(clause)&&!/^\s*输出使用项目的/.test(clause);
      }).join('').trim();
    }).filter(Boolean).join('\n');
  }
};
