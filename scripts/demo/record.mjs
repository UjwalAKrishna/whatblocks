// Record player.html and produce demo.mp4 and demo.gif.
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { estimateDuration } from './terminal-player.js';
import { loadData, loadPlaywright, openAndWait, readArgs, startServer } from './lib.mjs';

const USAGE = 'node record.mjs --data <demo-data.json> --out <dir> [--estimate]';
const SIZE = { width: 1920, height: 1080 };
const MIN_SECONDS = 30;
const MAX_SECONDS = 60;
const MP4_LIMIT = 10_000_000;
const GIF_LIMIT = 5_000_000;
const MP4_CRF = [18, 22, 26, 30];
const GIF_ATTEMPTS = [
  { fps: 15, width: 960 },
  { fps: 12, width: 960 },
  { fps: 10, width: 960 },
  { fps: 10, width: 800 },
  { fps: 8, width: 720 },
  { fps: 8, width: 640 },
];

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const out = [];
    let err = '';
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', (error) => reject(new Error(`${cmd} could not start (is it on PATH?): ${error.message}`)));
    child.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} exited with ${code}:\n${err.trim()}`)),
    );
  });
}
const ffmpeg = (...args) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

/** Seconds until the first frame that is not one flat colour. */
async function findFirstPaint(video) {
  const [w, h, fps] = [160, 90, 25];
  const raw = await ffmpeg(
    '-t', '15', '-i', video, '-vf', `fps=${fps},scale=${w}:${h}`, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1',
  );
  for (let frame = 0; (frame + 1) * w * h <= raw.length; frame++) {
    let min = 255;
    let max = 0;
    for (const value of raw.subarray(frame * w * h, (frame + 1) * w * h)) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    if (max - min > 60) return frame / fps;
  }
  throw new Error('The recording is blank for its first 15 seconds.');
}

async function record(data, estimate, workDir) {
  const { chromium } = loadPlaywright();
  const server = await startServer(data);
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: SIZE,
      reducedMotion: 'no-preference',
      recordVideo: { dir: workDir, size: SIZE },
    });
    const page = await context.newPage();
    await openAndWait(page, `${server.origin}/player.html`, '__demoDone', estimate * 2000 + 30_000);
    await context.close(); // finalises the video file
    return await page.video().path();
  } finally {
    await browser?.close();
    server.close();
  }
}

async function makeMp4(source, start, target) {
  let size;
  for (const crf of MP4_CRF) {
    await ffmpeg(
      '-i', source, '-ss', String(start), '-an',
      '-vf', 'fps=30,scale=in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf),
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-movflags', '+faststart', target,
    );
    ({ size } = await stat(target));
    if (size < MP4_LIMIT) break;
    console.log(`demo.mp4 is ${mb(size)} at CRF ${crf}; trying again smaller.`);
  }
  return size;
}

async function makeGif(source, target, workDir) {
  const palette = path.join(workDir, 'palette.png');
  const draft = path.join(workDir, 'demo.gif');
  let size;
  let used;
  for (const attempt of GIF_ATTEMPTS) {
    const filter = `fps=${attempt.fps},scale=${attempt.width}:-2:flags=lanczos`;
    await ffmpeg('-i', source, '-vf', `${filter},palettegen=stats_mode=full`, '-frames:v', '1', '-update', '1', palette);
    await ffmpeg(
      '-i', source, '-i', palette,
      '-lavfi', `${filter}[v];[v][1:v]paletteuse=dither=none:diff_mode=rectangle`, '-loop', '0', draft,
    );
    ({ size } = await stat(draft));
    used = attempt;
    if (size < GIF_LIMIT) break;
    console.log(`demo.gif is ${mb(size)} at ${attempt.width} px, ${attempt.fps} fps; trying again smaller.`);
  }
  await copyFile(draft, target);
  return { size, ...used };
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(2)} MB`;

async function main() {
  const args = readArgs(USAGE, { estimate: { type: 'boolean' } });
  const data = await loadData(args.data);
  const estimate = estimateDuration(data) / 1000;
  console.log(`Planned duration: ${estimate.toFixed(1)} s`);
  if (estimate < MIN_SECONDS || estimate > MAX_SECONDS) {
    throw new Error(`Planned duration must be ${MIN_SECONDS}-${MAX_SECONDS} s. See "Tune the duration" in README.md.`);
  }
  if (args.estimate) return;

  const outDir = path.resolve(args.out);
  await mkdir(outDir, { recursive: true });
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'demo-kit-'));
  try {
    const video = await record(data, estimate, workDir);
    const start = await findFirstPaint(video);
    const mp4 = path.join(outDir, 'demo.mp4');
    const mp4Size = await makeMp4(video, start, mp4);
    const gif = await makeGif(mp4, path.join(outDir, 'demo.gif'), workDir);
    const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]);
    const seconds = Number(probe.toString().trim());

    console.log(`Trimmed lead-in:  ${start.toFixed(2)} s`);
    console.log(`demo.mp4:         ${seconds.toFixed(1)} s, ${mb(mp4Size)}`);
    console.log(`demo.gif:         ${gif.width} px wide, ${gif.fps} fps, ${mb(gif.size)}`);

    const failures = [];
    if (!(seconds >= MIN_SECONDS && seconds <= MAX_SECONDS)) {
      failures.push(`duration ${seconds} s is outside ${MIN_SECONDS}-${MAX_SECONDS} s`);
    }
    if (mp4Size >= MP4_LIMIT) failures.push('demo.mp4 is 10 MB or more');
    if (gif.size >= GIF_LIMIT) failures.push('demo.gif is 5 MB or more');
    if (failures.length) throw new Error(failures.join('; '));
  } finally {
    await rm(workDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((error) => {
  console.error(`record: ${error.message}`);
  process.exitCode = 1;
});
