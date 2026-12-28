import { startMotion } from "./motion.js?v=1";
import { startTabs } from "./tabs.js?v=1";
import { createPlayer } from "./terminal-player.js?v=1";
import { startWall } from "./wall.js?v=1";

const status = document.querySelector("#status");

/** Fallback for browsers that refuse the asynchronous clipboard API. */
function copyWithSelection(source) {
  const selection = getSelection();
  const range = document.createRange();
  range.selectNodeContents(source);
  selection.removeAllRanges();
  selection.addRange(range);
  const copied = document.execCommand("copy");
  if (copied) selection.removeAllRanges();
  return copied;
}

async function copy(source) {
  try {
    await navigator.clipboard.writeText(source.textContent);
    return true;
  } catch {
    return copyWithSelection(source);
  }
}

for (const button of document.querySelectorAll("button[data-copy]")) {
  let reset = 0;
  button.addEventListener("click", async () => {
    const copied = await copy(document.getElementById(button.dataset.copy));
    button.textContent = copied ? "Copied" : "Press Ctrl+C";
    status.textContent = copied
      ? "Copied to the clipboard"
      : "The text is selected. Copy it with your keyboard.";
    clearTimeout(reset);
    reset = setTimeout(() => {
      button.textContent = "Copy";
      status.textContent = "";
    }, 2000);
  });
}

async function startReplay() {
  const container = document.querySelector("#terminal");
  try {
    const response = await fetch("demo-data.json?v=1");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    createPlayer(container, { data: await response.json(), autoplay: true });
  } catch (error) {
    console.error("Could not load the terminal replay", error);
    container.querySelector(".fallback").textContent =
      "The replay could not be loaded. The video further down shows the same commands.";
  }
}

startTabs();
startWall();
startMotion();
startReplay();
