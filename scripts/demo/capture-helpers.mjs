/*
 * Helpers for a repository's capture script (see README.md, "Write the capture script").
 *
 * Colour: FORCE_COLOR and CLICOLOR_FORCE cover most Node, Python (rich) and BSD-style tools.
 * They do nothing for a tool that colours only when stdout is a TTY. Such a tool needs its own
 * switch, for example "--color=always", passed in args or env.
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const NEVER_INHERIT = new Set(['NO_COLOR', 'NODE_DISABLE_COLORS', 'FORCE_COLOR', 'CLICOLOR', 'CLICOLOR_FORCE']);

/**
 * Run a real command and return { output, stdout, stderr, code }.
 * `output` is stdout and stderr in arrival order. A non-zero exit code is returned, not thrown,
 * because a linter that finds problems is supposed to exit non-zero.
 *
 * No shell is used. On Windows that rules out .cmd shims such as npx and npm: run the
 * entry file with node instead, runCommand(process.execPath, ['bin/cli.js', '--flag']).
 */
export function runCommand(cmd, args = [], { cwd = process.cwd(), env = {}, timeoutMs = 60_000 } = {}) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !NEVER_INHERIT.has(key.toUpperCase())),
  );
  const childEnv = {
    ...inherited,
    FORCE_COLOR: '1',
    CLICOLOR_FORCE: '1',
    COLUMNS: '96', // about what fits at the largest font of the recording page
    PYTHONUTF8: '1',
    ...env,
  };

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      output += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
      output += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start "${cmd}" in ${cwd}: ${error.message}`, { cause: error }));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error(`"${cmd}" did not exit within ${timeoutMs} ms`));
      else if (code === null) reject(new Error(`"${cmd}" was killed by ${signal}`));
      else resolve({ output, stdout, stderr, code });
    });
  });
}

/** Throw a readable error if the data would not play. */
export function validateDemoData(data) {
  const problems = [];
  const text = (value, name) => {
    if (typeof value !== 'string' || !value.trim()) problems.push(`${name} must be a non-empty string`);
  };
  for (const field of ['product', 'tagline', 'install', 'url']) text(data?.[field], field);
  text(data?.og?.text, 'og.text');
  if (!Array.isArray(data?.scenes) || data.scenes.length === 0) problems.push('scenes must be a non-empty array');
  else {
    data.scenes.forEach((scene, i) => {
      text(scene.title, `scenes[${i}].title`);
      if (!Array.isArray(scene.steps) || scene.steps.length === 0) {
        problems.push(`scenes[${i}].steps must be a non-empty array`);
        return;
      }
      scene.steps.forEach((step, n) => {
        const at = `scenes[${i}].steps[${n}]`;
        if (['command', 'output', 'frame'].includes(step.type)) text(step.text, `${at}.text`);
        else if (step.type === 'pause') {
          if (!(step.ms >= 0)) problems.push(`${at}.ms must be a number of milliseconds`);
        } else if (step.type !== 'clear') problems.push(`${at}.type "${step.type}" is unknown`);
      });
    });
  }
  if (problems.length) throw new Error(`Invalid demo data:\n  ${problems.join('\n  ')}`);
}

/** Validate and write demo data. Warns if this machine's home path or user name is in it. */
export async function writeDemoData(file, data) {
  validateDemoData(data);
  const json = `${JSON.stringify(data, null, 2)}\n`;
  const user = os.userInfo().username;
  const home = JSON.stringify(os.homedir()).slice(1, -1);
  if (json.includes(home) || (user.length > 3 && json.includes(user))) {
    console.warn(`Warning: ${file} contains your home folder or user name. Run the tool with relative paths.`);
  }
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  await writeFile(file, json);
}
