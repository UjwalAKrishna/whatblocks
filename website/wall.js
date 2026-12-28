/** The sample project's upgrade in three states. The numbers come from running whatblocks after each step. */
const STATES = [
  ["12 blockers.", "5 of 17 packages accept React 19."],
  ["3 blockers.", "react-beautiful-dnd has no release for React 19, and brings two more."],
  ["Nothing blocks it.", "React 19 can go in."],
];

export function startWall() {
  const wall = document.querySelector("#board");
  const tally = document.querySelector("#tally");
  const steps = document.querySelector("#steps");
  const buttons = [...steps.querySelectorAll("button")];

  const show = (state) => {
    wall.dataset.state = String(state);
    for (const brick of wall.querySelectorAll(".brick[data-step]")) {
      brick.classList.toggle("done", Number(brick.dataset.step) <= state);
    }
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === state)));
    const [strong, rest] = STATES[state];
    const count = document.createElement("strong");
    count.textContent = strong;
    tally.replaceChildren(count, ` ${rest}`);
  };
  buttons.forEach((button, i) => button.addEventListener("click", () => show(i)));
  steps.hidden = false;
}
