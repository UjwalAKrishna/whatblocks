/*
 * terminal-player.js - dependency-free terminal replay for the browser.
 * Copy next to terminal-player.css. Data format: demo-data.schema.md.
 *
 *   import { createPlayer } from './terminal-player.js';
 *   const player = createPlayer(document.querySelector('#demo'), { data, autoplay: true });
 *
 * parseAnsi, sceneDuration, estimateDuration and maxColumns are DOM-free and also run in Node.
 */

export const DEFAULT_TIMING = Object.freeze({
  startDelayMs: 300, // before the first step of a scene
  typeMs: 45, // per typed character
  commandPauseMs: 450, // between the last character and the output
  lineMs: 45, // per printed output line
  sceneHoldMs: 3500, // reading time at the end of a scene (scene.hold overrides)
  titleMs: 2000, // opening card, used by player.html only
  closingMs: 3000, // closing card, used by player.html only
});

// ---------------------------------------------------------------- ANSI parsing

// CSI, OSC, DCS/SOS/PM/APC strings, charset selection, two-byte escapes, truncated CSI, lone ESC.
const ESCAPES =
  /\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]+[0-~]|\x1b\[[0-?]*[ -/]*|\x1b[0-~]|\x1b/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

function indexedColor(n) {
  if (!Number.isInteger(n) || n < 0 || n > 255) return null;
  if (n < 16) return `var(--tp-c${n})`;
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v}, ${v}, ${v})`;
  }
  const c = n - 16;
  const level = (x) => (x === 0 ? 0 : 55 + x * 40);
  return `rgb(${level(Math.floor(c / 36))}, ${level(Math.floor(c / 6) % 6)}, ${level(c % 6)})`;
}

function rgbColor(parts) {
  if (parts.length !== 3 || parts.some((v) => !(v >= 0 && v <= 255))) return null;
  return `rgb(${parts.join(', ')})`;
}

function applySgr(style, raw) {
  const groups = raw.split(';');
  for (let i = 0; i < groups.length; i++) {
    const sub = groups[i].split(':').map((v) => (v === '' ? 0 : Number(v)));
    const code = sub[0];
    if (code === 38 || code === 48 || code === 58) {
      let color = null;
      if (sub.length > 1) {
        // Colon form: 38:5:n, 38:2:r:g:b or 38:2:<colourspace>:r:g:b
        color = sub[1] === 5 ? indexedColor(sub[2]) : sub[1] === 2 ? rgbColor(sub.slice(-3)) : null;
      } else {
        const mode = Number(groups[i + 1]);
        if (mode === 5) {
          color = indexedColor(Number(groups[i + 2]));
          i += 2;
        } else if (mode === 2) {
          color = rgbColor(groups.slice(i + 2, i + 5).map(Number));
          i += 4;
        }
      }
      if (color && code === 38) style.fg = color;
      if (color && code === 48) style.bg = color;
    } else if (code === 0) {
      for (const key of Object.keys(style)) delete style[key];
    } else if (code === 1) style.bold = true;
    else if (code === 2) style.dim = true;
    else if (code === 3) style.italic = true;
    else if (code === 4) style.underline = sub[1] !== 0 || sub.length === 1;
    else if (code === 7) style.inverse = true;
    else if (code === 9) style.strike = true;
    else if (code === 21) style.underline = true;
    else if (code === 22) style.bold = style.dim = false;
    else if (code === 23) style.italic = false;
    else if (code === 24) style.underline = false;
    else if (code === 27) style.inverse = false;
    else if (code === 29) style.strike = false;
    else if (code >= 30 && code <= 37) style.fg = indexedColor(code - 30);
    else if (code === 39) delete style.fg;
    else if (code >= 40 && code <= 47) style.bg = indexedColor(code - 40);
    else if (code === 49) delete style.bg;
    else if (code >= 90 && code <= 97) style.fg = indexedColor(code - 82);
    else if (code >= 100 && code <= 107) style.bg = indexedColor(code - 92);
  }
}

/** Parse raw terminal text into lines, each an array of { text, style } segments. */
export function parseAnsi(input) {
  const text = String(input ?? '').replace(/\r+\n/g, '\n').replace(/\n$/, '');
  const lines = [[]];
  const style = {};
  let returned = false; // a lone \r was seen: the next text overwrites the line

  const push = (chunk) => {
    for (const part of chunk.split(/(\n|\r)/)) {
      if (part === '\n') {
        lines.push([]);
        returned = false;
      } else if (part === '\r') {
        returned = true;
      } else {
        const clean = part.replace(CONTROL, '');
        if (!clean) continue;
        if (returned) {
          lines[lines.length - 1] = [];
          returned = false;
        }
        lines[lines.length - 1].push({ text: clean, style: { ...style } });
      }
    }
  };

  let last = 0;
  for (const match of text.matchAll(ESCAPES)) {
    push(text.slice(last, match.index));
    last = match.index + match[0].length;
    // Only plain "CSI ... m" is SGR; "CSI > ... m" and friends are private sequences.
    if (match[3] === 'm' && !match[2] && /^[\d;:]*$/.test(match[1])) applySgr(style, match[1]);
  }
  push(text.slice(last));
  return lines;
}

/** Turn one parsed line into a DOM fragment. textContent does the HTML escaping. */
export function renderLine(segments) {
  const fragment = document.createDocumentFragment();
  for (const { text, style } of segments) {
    let fg = style.fg;
    let bg = style.bg;
    if (style.inverse) [fg, bg] = [bg ?? 'var(--tp-bg)', fg ?? 'var(--tp-fg)'];
    // ANSI black is lightened to stay visible as text; on a coloured label it should be dark.
    if (bg && fg === 'var(--tp-c0)') fg = 'var(--tp-bg)';
    if (style.dim) fg = `color-mix(in srgb, ${fg ?? 'var(--tp-fg)'} 65%, ${bg ?? 'var(--tp-bg)'})`;
    const span = document.createElement('span');
    // Check marks usually come from a fallback font with another width; keep them in one column.
    for (const part of text.split(/([\u2700-\u27bf])/u)) {
      if (/^[\u2700-\u27bf]$/u.test(part)) span.append(el('span', 'tp-cell', { textContent: part }));
      else if (part) span.append(part);
    }
    if (fg) span.style.color = fg;
    if (bg) span.style.backgroundColor = bg;
    if (style.bold) span.style.fontWeight = '700';
    if (style.italic) span.style.fontStyle = 'italic';
    const decoration = [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean);
    if (decoration.length) span.style.textDecoration = decoration.join(' ');
    fragment.append(span);
  }
  return fragment;
}

// ---------------------------------------------------------------- timeline

function compileScene(scene, timing) {
  const events = [];
  let t = timing.startDelayMs;
  for (const step of scene.steps) {
    if (step.type === 'command') {
      const chars = Array.from(step.text);
      events.push({ t, kind: 'prompt' });
      chars.forEach((char) => {
        t += timing.typeMs;
        events.push({ t, kind: 'char', char });
      });
      t += timing.commandPauseMs;
      events.push({ t, kind: 'enter' });
    } else if (step.type === 'output') {
      const tight = /[\u2500-\u259f]/.test(step.text);
      for (const line of parseAnsi(step.text)) {
        events.push({ t, kind: 'line', line, tight });
        t += timing.lineMs;
      }
    } else if (step.type === 'pause') {
      t += step.ms;
    } else if (step.type === 'clear') {
      events.push({ t, kind: 'clear' });
    } else if (step.type === 'frame') {
      events.push({ t, kind: 'frame', lines: parseAnsi(step.text) });
    } else {
      throw new Error(`terminal-player: unknown step type "${step.type}"`);
    }
  }
  return { events, duration: t + (scene.hold ?? timing.sceneHoldMs) };
}

const timingFor = (data, overrides) => ({ ...DEFAULT_TIMING, ...data.timing, ...overrides });

/** Length of one scene in milliseconds at speed 1. */
export function sceneDuration(data, index) {
  return compileScene(data.scenes[index], timingFor(data)).duration;
}

/** Length of the whole video (cards and scenes) in milliseconds at speed 1. */
export function estimateDuration(data) {
  const timing = timingFor(data);
  const scenes = data.scenes.reduce((sum, scene) => sum + compileScene(scene, timing).duration, 0);
  return timing.titleMs + scenes + timing.closingMs;
}

/** Widest output or frame line, in characters. Commands wrap, so they are not counted. */
export function maxColumns(data) {
  let widest = 0;
  for (const scene of data.scenes) {
    for (const step of scene.steps) {
      if (step.type !== 'output' && step.type !== 'frame') continue;
      for (const line of parseAnsi(step.text)) {
        widest = Math.max(widest, Array.from(line.map((s) => s.text).join('')).length);
      }
    }
  }
  return widest;
}

// ---------------------------------------------------------------- player

const el = (tag, className, props = {}) => Object.assign(document.createElement(tag), { className, ...props });

/**
 * options: data (required), speed, loop, autoplay, instant, controls, prompt, label, timing
 */
export function createPlayer(element, options = {}) {
  const { data, speed = 1, loop = false, autoplay = false, controls = true, timing } = options;
  if (!data?.scenes?.length) throw new Error('terminal-player: options.data.scenes is empty');
  if (!(speed > 0)) throw new Error('terminal-player: speed must be greater than 0');
  const prompt = options.prompt ?? data.prompt ?? '$';
  const label = options.label ?? `${data.product ? `${data.product} ` : ''}terminal demo`;
  const scenes = data.scenes;
  const timelines = scenes.map((scene) => compileScene(scene, timingFor(data, timing)));
  const total = timelines.reduce((sum, item) => sum + item.duration, 0);

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const isInstant = () => Boolean(options.instant) || reducedMotion.matches;

  // ---- DOM
  const root = el('div', 'tp');
  const windowEl = el('div', 'tp-window');
  const bar = el('div', 'tp-bar');
  const dots = el('span', 'tp-dots');
  dots.setAttribute('aria-hidden', 'true');
  dots.append(el('i', ''), el('i', ''), el('i', ''));
  const titleEl = el('span', 'tp-title');
  bar.append(dots, titleEl);
  // Focusable, because long lines scroll sideways on narrow screens.
  const viewport = el('div', 'tp-viewport', { tabIndex: 0 });
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-label', `${label}, scrollable`);
  const screen = el('div', 'tp-screen');
  screen.setAttribute('role', 'img');
  viewport.append(screen);
  windowEl.append(bar, viewport);
  const caption = el('p', 'tp-caption');
  root.append(windowEl, caption);

  let playButton = null;
  let sceneButtons = [];
  if (controls) {
    const row = el('div', 'tp-controls');
    playButton = el('button', 'tp-button tp-play', { type: 'button' });
    playButton.addEventListener('click', () => (playing ? pause() : play()));
    row.append(playButton);
    if (scenes.length > 1) {
      sceneButtons = scenes.map((scene, i) => {
        const button = el('button', 'tp-button', { type: 'button', textContent: scene.title });
        button.addEventListener('click', () => {
          showScene(i);
          play();
        });
        return button;
      });
      row.append(...sceneButtons);
    }
    root.append(row);
  }
  element.replaceChildren(root);

  // ---- state
  const listeners = new Set();
  let index = -1;
  let clock = 0; // position in the current scene, in speed-1 milliseconds
  let next = 0; // next event to apply
  let playing = false;
  let ended = false;
  let still = true; // showing a finished still; play() starts the scene over
  let raf = 0;
  let lastFrame = 0;
  let typed = null;
  let resolveFinished;
  let finished;
  const armFinished = () => (finished = new Promise((resolve) => (resolveFinished = resolve)));
  armFinished();

  function clearScreen() {
    screen.replaceChildren();
    typed = null;
  }

  function apply(event) {
    if (event.kind === 'prompt') {
      const line = el('div', 'tp-line tp-command');
      typed = el('span', 'tp-typed');
      line.append(el('span', 'tp-prompt', { textContent: `${prompt} ` }), typed, el('span', 'tp-cursor'));
      screen.append(line);
    } else if (event.kind === 'char') {
      typed?.append(event.char);
    } else if (event.kind === 'enter') {
      screen.querySelector('.tp-cursor')?.remove();
    } else if (event.kind === 'clear') {
      clearScreen();
    } else {
      const isFrame = event.kind === 'frame';
      if (isFrame) clearScreen();
      for (const segments of isFrame ? event.lines : [event.line]) {
        const line = el('div', isFrame || event.tight ? 'tp-line tp-tight' : 'tp-line');
        line.append(renderLine(segments));
        screen.append(line);
      }
    }
    return event.kind === 'frame';
  }

  function drain(limit) {
    const { events } = timelines[index];
    let changed = false;
    let toTop = false;
    while (next < events.length && events[next].t <= limit) {
      toTop = apply(events[next++]);
      changed = true;
    }
    if (changed) viewport.scrollTop = toTop ? 0 : viewport.scrollHeight;
  }

  function enter(i) {
    const changed = i !== index;
    index = i;
    clock = 0;
    next = 0;
    still = false;
    ended = false;
    clearScreen();
    viewport.scrollLeft = 0;
    const scene = scenes[i];
    titleEl.textContent = scene.title;
    caption.textContent = scene.caption ?? '';
    const commands = scene.steps.filter((s) => s.type === 'command').map((s) => s.text);
    screen.setAttribute(
      'aria-label',
      [`${label}: ${scene.title}.`, scene.caption, commands.length && `Commands: ${commands.join('; ')}`]
        .filter(Boolean)
        .join(' '),
    );
    sceneButtons.forEach((button, n) => button.setAttribute('aria-current', String(n === i)));
    if (changed) listeners.forEach((cb) => cb(i, scene));
  }

  function showStill(i) {
    enter(i);
    drain(Infinity);
    still = true;
  }

  function updateButton() {
    if (!playButton) return;
    playButton.hidden = isInstant();
    playButton.textContent = playing ? 'Pause' : ended ? 'Replay' : 'Play';
  }

  function stop() {
    playing = false;
    cancelAnimationFrame(raf);
    updateButton();
  }

  function tick(now) {
    if (!playing) return;
    // The cap stops a background tab from skipping whole scenes when it returns.
    clock += Math.min(now - lastFrame, 1000) * speed;
    lastFrame = now;
    drain(clock);
    const { duration } = timelines[index];
    if (clock >= duration) {
      const carry = clock - duration;
      if (index + 1 < scenes.length || loop) {
        if (index + 1 === scenes.length) resolveFinished();
        enter((index + 1) % scenes.length);
        clock = carry;
      } else {
        ended = true;
        stop();
        resolveFinished();
        return;
      }
    }
    raf = requestAnimationFrame(tick);
  }

  /** Start or resume. After the end, starts again from the first scene. */
  function play() {
    if (playing) return;
    if (isInstant()) {
      showStill(index);
      resolveFinished();
      return;
    }
    if (ended) {
      armFinished();
      enter(0);
    } else if (still) {
      enter(index);
    }
    playing = true;
    lastFrame = performance.now();
    raf = requestAnimationFrame(tick);
    updateButton();
  }

  function pause() {
    if (playing) stop();
  }

  /** Jump to a scene. Keeps playing if playing; otherwise shows that scene's final state. */
  function showScene(i) {
    if (!Number.isInteger(i) || i < 0 || i >= scenes.length) throw new RangeError(`No scene ${i}`);
    if (playing) enter(i);
    else showStill(i);
    updateButton();
  }

  function onSceneChange(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  const onMotionChange = () => {
    if (isInstant()) {
      stop();
      showStill(index);
      resolveFinished();
    }
    updateButton();
  };
  reducedMotion.addEventListener('change', onMotionChange);

  let observer = null;
  function destroy() {
    stop();
    observer?.disconnect();
    reducedMotion.removeEventListener('change', onMotionChange);
    listeners.clear();
    root.remove();
  }

  showStill(0);
  updateButton();
  if (isInstant()) {
    resolveFinished();
  } else if (autoplay) {
    // Wait until the terminal is on screen, so visitors see the start.
    observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        if (still && !ended) play();
      },
      { threshold: 0.3 },
    );
    observer.observe(windowEl);
  }

  return {
    element: root,
    play,
    pause,
    showScene,
    onSceneChange,
    destroy,
    /** Resolves when the last scene ends (with loop: after the first pass). */
    get finished() {
      return finished;
    },
    /** Total length of the scenes in real milliseconds. */
    get duration() {
      return total / speed;
    },
    /** Position within that length in real milliseconds. */
    get elapsed() {
      const before = timelines.slice(0, index).reduce((sum, item) => sum + item.duration, 0);
      return Math.min(before + clock, total) / speed;
    },
  };
}
