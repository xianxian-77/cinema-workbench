import { promises as fs } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { ProductionProject } from "../../shared/production-types";
import { uid } from "./validation";

export async function renderTimeline(
  project: ProductionProject,
  directory: string,
  ffmpeg: string,
  ffprobe: string,
  signal: AbortSignal,
): Promise<string> {
  const outputDir = path.join(directory, "exports", uid());
  await fs.mkdir(outputDir, { recursive: true });
  const args = ["-y"];
  const filters: string[] = [];
  const dimensions = project.exportPreset === "portrait" ? "1080:1920" : project.exportPreset === "square" ? "1080:1080" : "1920:1080";
  let totalDuration = 0;
  for (const [index, clip] of project.timeline.entries()) {
    const duration = clip.outSeconds - clip.inSeconds;
    totalDuration += duration;
    args.push(
      "-ss",
      String(clip.inSeconds),
      "-t",
      String(duration),
      "-i",
      clip.videoPath,
    );
    const metadata = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        ffprobe,
        [
          "-v",
          "error",
          "-select_streams",
          "a",
          "-show_entries",
          "stream=codec_type",
          "-of",
          "json",
          clip.videoPath,
        ],
        { signal, stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0 ? resolve(output) : reject(new Error("无法读取片段音轨")),
      );
    });
    const hasAudio = JSON.parse(metadata).streams?.length > 0;
    filters.push(
      `[${index}:v]scale=${dimensions}:force_original_aspect_ratio=decrease,pad=${dimensions}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,setpts=PTS-STARTPTS[v${index}]`,
    );
    filters.push(
      hasAudio
        ? `[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${duration},asetpts=PTS-STARTPTS,volume=${clip.volume},apad,atrim=duration=${duration}[a${index}]`
        : `anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[a${index}]`,
    );
  }
  filters.push(
    `${project.timeline.map((_, index) => `[v${index}][a${index}]`).join("")}concat=n=${project.timeline.length}:v=1:a=1[v][voice]`,
  );
  if (project.musicPath) {
    args.push("-stream_loop", "-1", "-i", project.musicPath);
    filters.push(
      `[${project.timeline.length}:a]volume=${project.musicVolume},atrim=duration=${totalDuration}[music]`,
    );
    filters.push(
      "[voice][music]amix=inputs=2:duration=first:normalize=0[audio]",
    );
  }
  const output = path.join(outputDir, "源筑映画.mp4");
  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[v]",
    "-map",
    project.musicPath ? "[audio]" : "[voice]",
    "-t",
    String(totalDuration),
    "-c:a",
    "aac",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    output,
  );
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, args, {
      signal,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let error = "";
    child.stderr.on(
      "data",
      (chunk) => (error = (error + chunk.toString()).slice(-4000)),
    );
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(error || `导出失败 ${code}`)),
    );
  });
  return output;
}
