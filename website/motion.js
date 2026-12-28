const calm = matchMedia("(prefers-reduced-motion: reduce)");
const finePointer = matchMedia("(hover: hover) and (pointer: fine)");

function onPointer(target, handler) {
  let latest = null;
  target.addEventListener("pointermove", (event) => {
    if (calm.matches || !finePointer.matches) return;
    const queued = latest !== null;
    latest = event;
    if (queued) return;
    requestAnimationFrame(() => {
      if (latest) handler(latest, target.getBoundingClientRect());
      latest = null;
    });
  });
}

function startReveal() {
  if (calm.matches) return;
  const pending = new Set();
  const show = (element) => {
    element.classList.remove("pending");
    pending.delete(element);
    observer.unobserve(element);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      // Also shows what a jump down the page has skipped.
      for (const { isIntersecting, boundingClientRect, target } of entries) {
        if (isIntersecting || boundingClientRect.bottom < 0) show(target);
      }
    },
    { rootMargin: "0px 0px -8% 0px" },
  );
  for (const element of document.querySelectorAll("[data-reveal]")) {
    if (element.getBoundingClientRect().top < innerHeight) continue;
    const order = [...element.parentElement.children].indexOf(element) % 3;
    element.style.setProperty("--order", order);
    element.classList.add("pending");
    pending.add(element);
    observer.observe(element);
  }
}

function startScroll() {
  const header = document.querySelector(".site-header");
  const progress = document.querySelector(".progress");
  let queued = false;
  const update = () => {
    queued = false;
    const max = document.documentElement.scrollHeight - innerHeight;
    progress.style.setProperty("--progress", max > 0 ? Math.min(scrollY / max, 1) : 0);
    header.classList.toggle("condensed", scrollY > 24);
  };
  addEventListener(
    "scroll",
    () => {
      if (!queued) requestAnimationFrame(update);
      queued = true;
    },
    { passive: true },
  );
  update();
}

function startPointer() {
  const tilt = document.querySelector(".tilt");
  onPointer(document.querySelector(".hero"), (event) => {
    const box = tilt.getBoundingClientRect();
    const part = (at, start, size) => Math.max(-1, Math.min(1, ((at - start) / size) * 2 - 1));
    tilt.style.setProperty("--ry", `${part(event.clientX, box.left, box.width) * 2}deg`);
    tilt.style.setProperty("--rx", `${part(event.clientY, box.top, box.height) * -2}deg`);
  });
  for (const card of document.querySelectorAll(".card")) {
    onPointer(card, (event, box) => {
      card.style.setProperty("--mx", `${event.clientX - box.left}px`);
      card.style.setProperty("--my", `${event.clientY - box.top}px`);
    });
  }
  for (const button of document.querySelectorAll(".magnetic")) {
    onPointer(button, (event, box) => {
      button.style.setProperty("--tx", `${(event.clientX - box.left - box.width / 2) * 0.15}px`);
      button.style.setProperty("--ty", `${(event.clientY - box.top - box.height / 2) * 0.25}px`);
    });
    button.addEventListener("pointerleave", () => {
      button.style.setProperty("--tx", "0px");
      button.style.setProperty("--ty", "0px");
    });
  }
}

export function startMotion() {
  startReveal();
  startScroll();
  startPointer();
  document.addEventListener("visibilitychange", () => {
    document.querySelector(".backdrop").classList.toggle("paused", document.hidden);
  });
}
