// A drawing has the rest of the window: its canvas ends where the window ends, whatever stands above it. The
// head of a step may take one line or three, and a note may stand above a drawing or not; a height that is
// worked out from where the canvas begins is right in each case, where a fixed one is right in one.
// What stands at the foot of a drawing is measured in the same way and for the same reason: how high the
// buttons that zoom reach, so that a card over the drawing ends above them however many they are.

import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Keeps an element as high as the window leaves room for below where it begins, less `below`. Gives the
 * function that stops it and gives the element back the height its place gives it.
 *
 * The height is set again when the window changes its size, and when anything above the element grows,
 * shrinks, comes or goes. What stands above is watched itself, because the page need not change its height
 * when it does: the route at the side may be the longer. Otherwise a note that comes to stand above a drawing
 * pushes the foot of the drawing, with the buttons that zoom, below the window.
 *
 * How high the buttons that zoom reach above the lower edge of the element is said on it as `--foot`, which
 * the style sheet reads for the card of a chosen record. It is asked again when the element changes its size,
 * when the drawing comes or goes (the buttons come with it), and when the buttons change their height.
 */
function follow(measured: HTMLElement, below: number): () => void {
  // Where it begins on the page, not in the window: scrolling does not change the answer. Where the window
  // leaves no room at all the height is nothing, and the smallest height of the style sheet holds.
  const fit = () => {
    const room = `${Math.max(0, Math.floor(innerHeight - (measured.getBoundingClientRect().top + scrollY) - below))}px`;
    if (measured.style.height !== room) measured.style.height = room;
  };
  // What stands above: everything before the element, and before each part around it.
  const sizes = new ResizeObserver(fit);
  const watch = () => {
    sizes.disconnect();
    for (let part: Element | null = measured; part && part !== document.body; part = part.parentElement) {
      for (let before = part.previousElementSibling; before; before = before.previousElementSibling) sizes.observe(before);
    }
    fit();
  };
  // The parts around it are watched for what comes and goes in them.
  const comings = new MutationObserver(watch);
  for (let around = measured.parentElement; around; around = around.parentElement) {
    comings.observe(around, { childList: true });
    if (around === document.body) break;
  }
  watch();
  addEventListener("resize", fit);

  let zoom: Element | null = null;
  const foot = () => {
    const now = measured.querySelector(".react-flow__controls");
    if (now !== zoom) {
      if (zoom) reach.unobserve(zoom);
      if (now) reach.observe(now);
      zoom = now;
    }
    const room = zoom
      ? `${Math.max(0, Math.round(measured.getBoundingClientRect().bottom - zoom.getBoundingClientRect().top))}px`
      : "";
    if (measured.style.getPropertyValue("--foot") === room) return;
    if (room) measured.style.setProperty("--foot", room);
    else measured.style.removeProperty("--foot");
  };
  const reach = new ResizeObserver(foot);
  reach.observe(measured);
  const drawing = new MutationObserver(foot);
  drawing.observe(measured, { childList: true });
  foot();

  return () => {
    removeEventListener("resize", fit);
    sizes.disconnect();
    comings.disconnect();
    reach.disconnect();
    drawing.disconnect();
    measured.style.height = "";
    measured.style.removeProperty("--foot");
  };
}

/**
 * Gives an element the height that lets it reach the bottom of the window from where it stands.
 * below: the room kept beneath it, for a legend or a margin; null leaves the element the height its place gives it.
 *
 * The height is set on the element itself, before the page is drawn and before anything measures it: a
 * drawing that fits itself to its canvas when it opens must find the canvas at its final size. The style sheet
 * gives a smallest height, so a window that is too low gets a canvas that is moved through.
 *
 * The element is looked for each time the page is drawn, since it may be another one than before: the frame
 * of the report is made anew whenever the report is, and is gone while the sign-off is shown.
 */
export function useHeightToBottom(element: RefObject<HTMLElement | null>, below: number | null = 16): void {
  const followed = useRef<{ element: HTMLElement; below: number; stop: () => void } | null>(null);
  useLayoutEffect(() => {
    const now = below === null ? null : element.current;
    if (followed.current && (followed.current.element !== now || followed.current.below !== below)) {
      followed.current.stop();
      followed.current = null;
    }
    if (now && below !== null && !followed.current) followed.current = { element: now, below, stop: follow(now, below) };
  });
  useLayoutEffect(
    () => () => {
      followed.current?.stop();
      followed.current = null;
    },
    [],
  );
}
