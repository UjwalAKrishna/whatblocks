/** Turns the stacked install panels into tabs. Without this script every panel stays visible. */
export function startTabs() {
  for (const root of document.querySelectorAll("[data-tabs]")) {
    const panels = [...root.querySelectorAll(".panel")];
    const list = document.createElement("div");
    list.className = "tablist";
    list.setAttribute("role", "tablist");
    list.setAttribute("aria-label", "Ways to run whatblocks");

    const tabs = panels.map((panel) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "tab";
      tab.id = `${panel.id}-tab`;
      tab.textContent = panel.querySelector("h3").textContent;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", panel.id);
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", tab.id);
      return tab;
    });

    const select = (index) => {
      tabs.forEach((tab, i) => {
        tab.setAttribute("aria-selected", String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        panels[i].hidden = i !== index;
      });
    };

    list.addEventListener("click", (event) => {
      const index = tabs.indexOf(event.target);
      if (index >= 0) select(index);
    });
    list.addEventListener("keydown", (event) => {
      const current = tabs.indexOf(event.target);
      const last = tabs.length - 1;
      const next = {
        ArrowRight: current === last ? 0 : current + 1,
        ArrowLeft: current === 0 ? last : current - 1,
        Home: 0,
        End: last,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(next);
      tabs[next].focus();
    });

    list.append(...tabs);
    root.prepend(list);
    root.classList.add("tabbed");
    select(0);
  }
}
