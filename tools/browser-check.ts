// Uses the tool the way a person does, in a real browser, and checks that what should happen does.
//
//   npm run check:browser
//
// The rule engine, the store and the API have tests of their own. This is the one check of the screens:
// that typing into a field stores it, that a value on screen follows a change, that undo undoes, that a
// refusal is shown with its reason, that an element dragged on the diagram stays where it was dropped.
//
// Before every click the page is looked at for what is cut off: a button, a link or a field that a box cuts
// off or that lies outside the window, a box that is moved through sideways, a drawing that ends below the
// window. It is looked at in the walk's own window and in the smallest one (SMALLEST_WINDOW).
//
// It needs the built screens (npm run build) and Chrome or Chromium; give its path with CHROME=... if it is
// not found. It starts the tool on a data folder of its own, so your data is not touched. There is no
// browser-testing library: the script talks to Chrome over its DevTools protocol (tools/chrome.ts).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { eventually, findChrome, startChrome } from "./chrome.ts";

const root = resolve(import.meta.dirname, "..");
const PORT = 8798;
const DEBUG_PORT = 9334;
const base = `http://localhost:${PORT}`;
/** The window the walk is made in. */
const WINDOW = { width: 1440, height: 1000 };
/**
 * A window narrower than 62rem, where the card of a chosen record stands under its drawing and not over it. High
 * enough for a frame to be more than its least height, so that it is the window that decides where the frame ends.
 */
const NARROW_WINDOW = { width: 900, height: 1000 };
/** The smallest window the screens are looked at in. Nothing is checked in a smaller one. */
const SMALLEST_WINDOW = { width: 760, height: 320 };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const chromePath = findChrome();
if (!chromePath) {
  console.error("Chrome was not found. Give its path: CHROME=/path/to/chrome npm run check:browser");
  process.exit(1);
}
if (!existsSync(join(root, "apps/web/dist/index.html"))) {
  console.error("The screens are not built. Run `npm run build` first.");
  process.exit(1);
}

const scratch = await mkdtemp(join(tmpdir(), "tara-browser-check-"));
const server = spawn(process.execPath, ["apps/server/src/main.ts"], {
  cwd: root,
  env: { ...process.env, TARA_DATA_DIR: join(scratch, "data"), PORT: String(PORT), HOST: "127.0.0.1" },
  stdio: "ignore",
});
const chrome = await startChrome({
  path: chromePath,
  profile: join(scratch, "chrome"),
  port: DEBUG_PORT,
  ...WINDOW,
});
const { command, inPage } = chrome;
const open = (address: string) => chrome.open(`${base}/${address}`);

// ------------------------------------------------------------------------ looking for what is cut off

/**
 * Finds, in the page as it stands, what a person cannot see whole, and says each in words with the pixels it
 * is cut off by: a button, a link or a field that a box around it cuts off, or that lies outside the window; a
 * box whose content is wider than it, so that it cuts it off or is moved through sideways; the page wider than
 * its window; a drawing or the report that ends below the window, and with it what stands at its foot; a list
 * of choices that shows on one line a choice longer than itself, which is cut off where its room ends; a box
 * that is moved through up and down and is itself cut off by a box around it, with all it holds; and what lies
 * over a drawing where it lies over another such thing, such as a card over the buttons that zoom or the note
 * of what was done over the hint.
 *
 * Not counted: what is drawn on a canvas, which a person moves about; what the style sheets let move sideways
 * on purpose (a table in a narrow place, the route of steps across a narrow window, the view of one record);
 * a label that is kept for a screen reader and not shown.
 */
const CUT_OFF = `(() => {
  const MOVES_SIDEWAYS = ".table-wrap, nav.route, .rv-canvas";
  const DRAWN = ".react-flow__viewport, .react-flow__minimap, .react-flow__attribution";
  const page = document.documentElement;
  const found = new Map();
  const add = (what, how, over) => {
    if (!found.has(what + " " + how)) found.set(what + " " + how, Math.round(over));
  };
  const named = (element) => {
    const classes = typeof element.className === "string" ? element.className.trim() : "";
    return element.tagName.toLowerCase() + (classes ? "." + classes.split(/\\s+/).join(".") : "");
  };
  const withWords = (control) => {
    const own = control.matches("input, select, textarea") ? control.labels[0]?.innerText : control.innerText;
    const words = (control.getAttribute("aria-label") || own || control.getAttribute("title") || "").trim().replace(/\\s+/g, " ");
    return named(control) + (words ? ' "' + words + '"' : "");
  };

  if (page.scrollWidth > page.clientWidth + 1) add("the page", "is wider than its window", page.scrollWidth - page.clientWidth);

  // A drawing, and the report, end inside the window while the page stands at its top, so that what is at
  // their foot is in sight. Unless the window is so low that the frame has its least height: then the page is
  // moved through. The links beside a list are not judged: they stay in place while the page is moved through.
  // The view of one record is judged with the card that stands under it in a narrow window: the two together.
  if (scrollY === 0) {
    for (const frame of document.querySelectorAll(".map-canvas, .rv-frame, iframe.report-frame")) {
      if (frame.closest(".map-pane") || !frame.checkVisibility()) continue;
      const box = frame.getBoundingClientRect();
      const least = parseFloat(getComputedStyle(frame).minHeight) || 0;
      if (box.bottom > innerHeight + 1 && box.height > least + 1) {
        add(named(frame), "ends below the window, with what stands at its foot", box.bottom - innerHeight);
      }
    }
  }

  // A box whose content is wider than it. A field holds as much text as is typed into it.
  for (const box of document.querySelectorAll("body *")) {
    if (box.clientWidth === 0 || box.scrollWidth <= box.clientWidth + 1) continue;
    if (box.matches("input, textarea, select, .react-flow, .unseen") || box.closest(DRAWN) || box.closest(MOVES_SIDEWAYS)) continue;
    const style = getComputedStyle(box);
    if (style.overflowX === "visible" || style.display === "inline" || !box.checkVisibility({ visibilityProperty: true })) continue;
    // what in it reaches farthest is the cause, as a rule
    let farthest = box;
    let edge = Number.NEGATIVE_INFINITY;
    for (const inner of box.querySelectorAll("*")) {
      const right = inner.getBoundingClientRect().right;
      if (right >= edge && inner.checkVisibility()) {
        farthest = inner;
        edge = right;
      }
    }
    const moves = style.overflowX === "auto" || style.overflowX === "scroll";
    const how = (moves ? "is moved through sideways" : "cuts off what is in it") + " (its " + named(farthest) + " reaches farthest)";
    add(named(box), how, box.scrollWidth - box.clientWidth);
  }

  // A list of choices that shows on one line what is chosen cuts a choice longer than itself off where its room
  // ends, inside a word. Measured with a pen, since the list does not say how wide its text is. A list that
  // shows its choice on several lines has the room it needs.
  const pen = document.createElement("canvas").getContext("2d");
  for (const list of document.querySelectorAll("select:not([multiple])")) {
    if (!pen || list.closest(DRAWN) || list.selectedIndex < 0 || !list.checkVisibility({ visibilityProperty: true })) continue;
    const style = getComputedStyle(list);
    const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
    const lines = Math.round((list.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / line);
    if (lines > 1) continue;
    pen.font = style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    const text = list.options[list.selectedIndex].text.trim();
    // the sign at the right of a list takes 17px of its room, measured on a list that is as wide as its longest choice
    const room = list.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 17;
    const over = pen.measureText(text).width - room;
    if (over > 2) add(named(list) + ' in ' + named(list.parentElement), 'cuts off the choice it shows, "' + text + '"', over);
  }

  // What a person acts on, against every box around it that cuts off or moves, and against the window.
  for (const control of document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, summary")) {
    if (control.closest(DRAWN) || !control.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    let at = control.getBoundingClientRect();
    if (at.width < 3 || at.height < 3) continue;
    // what must be seen: the control, or further out the box it is reached in
    let seen = withWords(control);
    let judgeWindow = true;
    for (let box = control.parentElement; box && box !== document.body; box = box.parentElement) {
      const style = getComputedStyle(box);
      const around = box.getBoundingClientRect();
      const left = around.left + box.clientLeft;
      const top = around.top + box.clientTop;
      const movedThrough = style.overflowY === "auto" || style.overflowY === "scroll";
      if (style.overflowX !== "visible") {
        const moves = box.matches(MOVES_SIDEWAYS);
        const over = Math.max(at.right - (left + box.clientWidth), left - at.left);
        if (!moves && over > 1) add(seen, "is cut off at the side by " + named(box), over);
        if (moves || over > 1) {
          judgeWindow = false;
          break;
        }
      }
      if (!movedThrough && style.overflowY !== "visible") {
        const over = Math.max(at.bottom - (top + box.clientHeight), top - at.top);
        if (over > 1) {
          add(seen, "is cut off above or below by " + named(box), over);
          break;
        }
      }
      // What lies further down in a box that is moved through up and down is reached there, as on any page. From
      // here on it is that box which must be seen: a box around it that cuts it off takes away all it holds.
      if (movedThrough) {
        seen = named(box);
        at = around;
      }
      // what is held in place in the window is cut off by nothing around it
      if (style.position === "fixed") break;
    }
    const outside = Math.max(at.right - page.clientWidth, -at.left);
    if (judgeWindow && outside > 1) add(seen, "is outside the window", outside);
  }

  // What lies over a drawing does not lie over what another such thing offers: a card over the buttons that
  // zoom, the hint over them. Asked as a pointer would meet the page, with everything made to meet a pointer
  // for the moment of asking, since a hint lets the pointer through and hides all the same. Only the part of a
  // control that is in sight is asked about: what a box holds further down, to be moved to, lies under nothing.
  // What stands beneath a view that covers it is not asked about at all.
  const OVER = ".map-inspector, .dg-tray, .dg-placing, .dg-done, .map-hint, .react-flow__controls, .react-flow__minimap";
  const meets = document.createElement("style");
  meets.textContent = "* { pointer-events: auto !important; }";
  document.head.append(meets);
  try {
    for (const control of document.querySelectorAll(":is(" + OVER + ") :is(button, a[href], select, input, textarea)")) {
      if (control.closest("[inert]") || !control.checkVisibility({ visibilityProperty: true })) continue;
      const own = control.closest(OVER);
      const box = control.getBoundingClientRect();
      const at = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      for (let around = control.parentElement; around && around !== document.body; around = around.parentElement) {
        const style = getComputedStyle(around);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const cut = around.getBoundingClientRect();
        at.left = Math.max(at.left, cut.left + around.clientLeft);
        at.top = Math.max(at.top, cut.top + around.clientTop);
        at.right = Math.min(at.right, cut.left + around.clientLeft + around.clientWidth);
        at.bottom = Math.min(at.bottom, cut.top + around.clientTop + around.clientHeight);
      }
      if (at.right - at.left < 6 || at.bottom - at.top < 6) continue;
      for (const [x, y] of [[(at.left + at.right) / 2, (at.top + at.bottom) / 2], [at.left + 2, at.top + 2], [at.right - 2, at.bottom - 2]]) {
        if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
        const other = document.elementFromPoint(x, y)?.closest(OVER);
        if (other && other !== own && !own.contains(other) && !other.contains(own)) {
          add(withWords(control), "lies under " + named(other), 0);
          break;
        }
      }
    }
  } finally {
    meets.remove();
  }
  // Nor does one of them lie over another at all, whatever it holds there: a note over the text of a card
  // hides it as well. Each is taken by the part of it that its frame shows.
  for (const frame of document.querySelectorAll(".map-canvas, .rv-frame")) {
    if (frame.closest("[inert]") || !frame.checkVisibility()) continue;
    const within = frame.getBoundingClientRect();
    const lying = [...frame.querySelectorAll(OVER)]
      .filter((thing) => !thing.parentElement.closest(OVER) && thing.checkVisibility({ visibilityProperty: true }))
      .map((thing) => {
        const box = thing.getBoundingClientRect();
        return {
          thing,
          left: Math.max(box.left, within.left),
          top: Math.max(box.top, within.top),
          right: Math.min(box.right, within.right),
          bottom: Math.min(box.bottom, within.bottom),
        };
      });
    for (const [index, one] of lying.entries()) {
      for (const other of lying.slice(index + 1)) {
        const across = Math.min(one.right, other.right) - Math.max(one.left, other.left);
        const down = Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top);
        if (across > 4 && down > 4) add(named(one.thing), "lies over " + named(other.thing), Math.min(across, down));
      }
    }
  }
  return [...found];
})()`;

/** What the walk found cut off, each thing once for each window, with where it was found. */
const cutOff = new Map<string, string>();

/**
 * Does something with the page in a window of another size, and gives the walk its own window back. Each
 * change of size is waited for until the page itself reports the new width: a size asked for is not there at
 * once, and whatever is measured or clicked before it is belongs to the window as it was. A set moment was
 * waited once, and on a busy machine a click then went to where its target had stood in the narrow window.
 */
async function inWindow<T>(size: { width: number; height: number }, work: () => Promise<T>): Promise<T> {
  const becomes = async (width: number) => {
    await eventually(
      async () => assert.equal(await inPage<number>("innerWidth"), width, `the window did not become ${width} wide`),
      5,
    );
    await sleep(100);
  };
  await command("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1, mobile: false });
  await becomes(size.width);
  try {
    return await work();
  } finally {
    await command("Emulation.clearDeviceMetricsOverride");
    await becomes(WINDOW.width);
  }
}
const inSmallestWindow = <T>(work: () => Promise<T>): Promise<T> => inWindow(SMALLEST_WINDOW, work);

/**
 * Looks at the page as it stands for what is cut off, in the walk's own window and in the smallest one, and
 * keeps it for the last check but one. A window that a step has given a size of its own is looked at in that
 * size only: the look does not take it away.
 */
async function look() {
  const note = async () => {
    // named by the width the window has at this moment
    const width = await inPage<number>("innerWidth");
    const place = await inPage<string>("location.hash");
    for (const [cut, over] of await inPage<[string, number][]>(CUT_OFF)) {
      const key = `${cut}, in a window ${width} wide`;
      if (!cutOff.has(key)) cutOff.set(key, `${cut}${over > 0 ? `, by ${over}px` : ""}, in a window ${width} wide (${place})`);
    }
  };
  await note();
  if ((await inPage<number>("innerWidth")) !== WINDOW.width) return;
  // What is shown only while the pointer rests on something stays where it was when the window changes: the
  // pointer is taken off first, and the offer beside a row of the diagram is given the time to go.
  await mouse("mouseMoved", 1, 1);
  await eventually(async () =>
    assert.equal(await count(".dg-offer"), 0, "the offer beside a row stays after the pointer left it"),
  );
  await inSmallestWindow(note);
}

// --------------------------------------------------------------------------------- acting like a person

/**
 * The middle of the first element that matches, and whose text holds `text` if given. The element is brought
 * into sight first, and asked where it is a moment later: a drawing that was moved by that puts itself back,
 * and what stands on it moves with it.
 */
async function middleOf(selector: string, text?: string) {
  const found = `(() => {
    const all = [...document.querySelectorAll(${JSON.stringify(selector)})];
    return ${text ? `all.find((e) => e.textContent.includes(${JSON.stringify(text)}))` : "all[0]"};
  })()`;
  const there = await inPage<boolean>(`(() => {
    const element = ${found};
    element?.scrollIntoView({ block: "center" });
    return !!element;
  })()`);
  if (!there) return null;
  await sleep(100);
  return inPage<{ x: number; y: number } | null>(`(() => {
    const box = ${found}?.getBoundingClientRect();
    return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  })()`);
}
const mouse = (type: string, x: number, y: number, held = false) =>
  command("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: type === "mouseMoved" && !held ? "none" : "left",
    buttons: held ? 1 : 0,
    clickCount: 1,
  });
/** A click at once, without looking at the page first: for what is shown only while the pointer rests where it does. */
async function clickAtOnce(selector: string, text?: string) {
  const at = await middleOf(selector, text);
  assert.ok(at, `There is nothing to click: ${selector} ${text ?? ""}`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await mouse(type, at.x, at.y);
  await sleep(600);
}
async function click(selector: string, text?: string) {
  // Before anything is done to it, the page stands as a person sees it.
  await look();
  await clickAtOnce(selector, text);
}
/** Rests the pointer on something, as a person does who is about to choose it. */
async function point(selector: string, text?: string) {
  const at = await middleOf(selector, text);
  assert.ok(at, `There is nothing to point at: ${selector} ${text ?? ""}`);
  await mouse("mouseMoved", at.x - 3, at.y);
  await mouse("mouseMoved", at.x, at.y);
  await sleep(300);
}
const type = (text: string) => command("Input.insertText", { text });
async function press(key: "Tab" | "Enter") {
  const code = key === "Tab" ? 9 : 13;
  await command("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code: key,
    windowsVirtualKeyCode: code,
    ...(key === "Enter" ? { text: "\r" } : {}),
  });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
  await sleep(700);
}
/** Chooses an option of the select under a label, as a person picking it from the list would. */
async function choose(label: string, value: string) {
  const done = await inPage<boolean>(`(() => {
    const field = [...document.querySelectorAll(".field")].find((f) => f.querySelector("label")?.textContent.trim() === ${JSON.stringify(label)});
    const select = field?.querySelector("select");
    if (!select) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify(value)});
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  assert.ok(done, `There is no choice labelled "${label}".`);
  await sleep(700);
}
/** How much of the width of its place the card of the chosen record takes in the smallest window: 1 is all of it. */
const widthTakenWhenNarrow = () =>
  inSmallestWindow(() =>
    inPage<number>(`(() => {
      const card = document.querySelector(".map-inspector");
      return card.getBoundingClientRect().width / card.parentElement.clientWidth;
    })()`),
  );
/** Chooses, from the list of the choice of where, the element that what is being placed goes into. */
async function chooseWhere(elementId: string) {
  const done = await inPage<boolean>(`(() => {
    const list = document.querySelector(".dg-placing select");
    if (!list) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(list, ${JSON.stringify(elementId)});
    list.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  assert.ok(done, "there is no list to choose from");
  await sleep(900);
}
const textOf = (selector: string) => inPage<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`);
const count = (selector: string) => inPage<number>(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
/** The TARA as the server has it: what was really stored. */
// biome-ignore lint/suspicious/noExplicitAny: the check reads whatever the API answers, and asserts on it
const stored = async (path = "") => (await (await fetch(`${base}/api/taras/example-kettle${path}`)).json()) as any;

// ------------------------------------------------------------------------------------------- the check

let passed = 0;
async function step(name: string, run: () => Promise<void>) {
  await run();
  passed++;
  console.log(`ok  ${name}`);
}

try {
  await eventually(async () => assert.ok((await fetch(`${base}/api/health`)).ok));
  await fetch(`${base}/api/examples/kettle`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });

  await step("a person says who they are", async () => {
    await open("#/tara/example-kettle/assets");
    assert.match(await textOf(".banner"), /recorded under the name "Unnamed"/);
    await click(".whoami-change");
    await type("Ada Example");
    await press("Enter");
    assert.equal(await textOf(".whoami-name"), "Ada Example");
  });

  await step("a new record opens, and what is typed is stored when the field is left", async () => {
    await click(".step-head button.primary", "Add asset");
    assert.match(await inPage<string>("location.hash"), /\/assets\/A05$/);
    await click(".detail .field input");
    await type("Pairing key");
    await press("Tab");
    assert.equal((await stored()).tara.assets.at(-1).name, "Pairing key");
    assert.match(await textOf(".detail .next"), /Link the asset to an item/);
    await choose("Item", "IT01");
    assert.equal((await stored()).tara.assets.at(-1).itemId, "IT01");
    assert.equal((await stored("/history"))[0].author, "Ada Example");
  });

  await step("a value on screen follows a change, and the review that covered it says so", async () => {
    await open("#/tara/example-kettle/paths/AP002");
    assert.match(await textOf(".facts"), /25/);
    await choose("Expertise", "proficient");
    assert.match(await textOf(".facts"), /22[\s\S]*Low/);
    assert.match(await textOf(".review"), /has changed since it was confirmed/);
    await open("#/tara/example-kettle/risks");
    const value = await inPage<string>(
      `[...document.querySelectorAll(".records tbody tr")].find((row) => row.innerText.startsWith("R002")).querySelector(".risk").textContent`,
    );
    assert.equal(value, "4");
    assert.match(await textOf(".route"), /to review/);
  });

  await step("a change is undone from the history", async () => {
    await open("#/tara/example-kettle/paths/AP002?panel=history");
    assert.match(await textOf(".history"), /Changed AP002: factors: expertise/);
    await click(".history li:first-child button.link", "Undo");
    assert.equal((await stored()).tara.paths[1].factors.expertise, "expert");
    assert.match(await textOf(".facts"), /25/);
  });

  await step("a refusal is shown with its reason, and nothing is removed", async () => {
    await open("#/tara/example-kettle/controls/CTL-001");
    await click(".detail .delete button.link");
    await click(".detail .delete button.danger");
    assert.match(await textOf(".banner.error"), /cannot be removed while control evidence EV-001 depends on it/);
    assert.equal((await stored()).tara.controls.length, 3);
  });

  await step("the diagram draws the architecture, and an element stays where it is dropped", async () => {
    await open("#/tara/example-kettle/architecture?show=diagram");
    assert.equal(await count(".react-flow__node"), 5);
    assert.equal(await count(".react-flow__edge"), 3);
    const before = (await stored()).tara.elements.find((e: { id: string }) => e.id === "C01");
    const at = await middleOf(".react-flow__node", "Kettle controller");
    assert.ok(at);
    await mouse("mouseMoved", at.x, at.y);
    await mouse("mousePressed", at.x, at.y);
    for (let moved = 10; moved <= 60; moved += 10) await mouse("mouseMoved", at.x + moved, at.y, true);
    await mouse("mouseReleased", at.x + 60, at.y);
    await sleep(900);
    const after = (await stored()).tara.elements.find((e: { id: string }) => e.id === "C01");
    assert.ok(after.x > before.x, "the element moved to the right");
    assert.equal(after.boundaryId, before.boundaryId, "and is still inside its trust boundary");
  });

  await step("the card of a record chosen on the diagram shows every button, made small, whole and with its fields", async () => {
    await open("#/tara/example-kettle/architecture?show=diagram");
    await click(".react-flow__node .dg-head", "Kettle controller");
    assert.match(await textOf(".map-inspector"), /C01[\s\S]*Open the record/);
    // made small it covers as little of the drawing as its head needs, and its head is one line with every button in it
    await click(".map-inspector .map-card-buttons button", "Minimise");
    const small = await inPage<{ rems: number; head: number; buttons: number }>(`(() => {
      const card = document.querySelector(".map-inspector.small");
      const head = card.querySelector(".map-small-head");
      return {
        rems: card.getBoundingClientRect().width / parseFloat(getComputedStyle(document.documentElement).fontSize),
        head: head.getBoundingClientRect().height,
        buttons: head.querySelector(".map-card-buttons").getBoundingClientRect().height,
      };
    })()`);
    assert.ok(
      small.rems >= 23.9 && small.rems <= 27.6,
      `the small card is ${small.rems.toFixed(1)}rem wide, not from 24rem to 27.5rem`,
    );
    assert.ok(small.head <= small.buttons + 2, "the head of the small card takes more than one line");
    assert.ok((await widthTakenWhenNarrow()) > 0.99, "in a narrow window the small card does not take the width");
    // the click looks at the small card before it does anything
    await click(".map-inspector .map-card-buttons button", "Expand");
    await click(".map-inspector .card-edit");
    assert.ok((await count(".map-inspector.editing .field")) > 0, "Edit shows the fields of the record");
    assert.ok((await widthTakenWhenNarrow()) > 0.99, "in a narrow window the card with its fields does not take the width");
    // moved through to its foot, the card keeps its head in sight: Done and Close stay where they were
    const moved = await inPage<{ by: number; head: number }>(`(() => {
      const card = document.querySelector(".map-inspector.editing");
      const done = card.querySelector(".detail-head .card-edit");
      const before = done.getBoundingClientRect().top;
      card.scrollTop = card.scrollHeight;
      return { by: card.scrollTop, head: Math.abs(done.getBoundingClientRect().top - before) };
    })()`);
    assert.ok(moved.by > 0, "the card with its fields is not longer than its place: this check needs one that is");
    assert.ok(moved.head <= 1, `moved through by ${moved.by}px, the card moved Done and Close by ${moved.head}px`);
    // as high as it may be, the card ends above the buttons that zoom
    const stands = () =>
      inPage<{ card: [number, number]; frame: [number, number]; zoom: number; drawing: number }>(`(() => {
        const card = document.querySelector(".map-inspector");
        const frame = card.closest(".map-canvas");
        const at = card.getBoundingClientRect();
        const around = frame.getBoundingClientRect();
        return {
          card: [Math.round(at.top), Math.round(at.bottom)],
          frame: [Math.round(around.top), Math.round(around.bottom)],
          zoom: Math.round(frame.querySelector(".react-flow__controls").getBoundingClientRect().top),
          drawing: Math.round(frame.querySelector(".react-flow").getBoundingClientRect().height),
        };
      })()`);
    const wide = await stands();
    assert.ok(wide.card[1] <= wide.zoom, `the card ends ${wide.card[1] - wide.zoom}px below the top of the buttons that zoom`);
    // in a narrow window it stands under its drawing: seen whole inside the frame, and the drawing keeps the larger part
    const narrow = await inWindow(NARROW_WINDOW, stands);
    assert.ok(
      narrow.card[0] >= narrow.frame[0] && narrow.card[1] <= narrow.frame[1] + 1 && narrow.card[1] - narrow.card[0] > 40,
      `in a window ${NARROW_WINDOW.width} wide the card stands from ${narrow.card[0]} to ${narrow.card[1]}, its frame from ${narrow.frame[0]} to ${narrow.frame[1]}`,
    );
    assert.ok(
      narrow.drawing >= narrow.card[1] - narrow.card[0],
      `in a window ${NARROW_WINDOW.width} wide the drawing is left ${narrow.drawing}px, less than the card under it`,
    );
    // looked at as it stands now, with its foot in sight
    await look();
    await click(".map-inspector .card-edit", "Done");
    assert.equal(await count(".map-inspector.editing"), 0, "Done leads back to the card as it is read");
    await click(".map-inspector .map-card-buttons button", "Close");
    assert.equal(await count(".map-inspector"), 0);
  });

  await step("the diagram ends inside the window with the buttons that zoom, also while a note stands above it", async () => {
    await open("#/tara/example-kettle/architecture?show=diagram");
    const foot = () =>
      inPage<{ canvas: number; zoom: number; height: number }>(`(() => {
        scrollTo(0, 0);
        const canvas = document.querySelector(".dg-canvas").getBoundingClientRect();
        const zoom = document.querySelector(".dg-canvas .react-flow__controls").getBoundingClientRect();
        return { canvas: Math.round(canvas.bottom - innerHeight), zoom: Math.round(zoom.bottom - innerHeight), height: canvas.height };
      })()`);
    const alone = await foot();
    assert.ok(
      alone.canvas <= 0 && alone.zoom <= 0,
      `the diagram ends ${alone.canvas}px below the window, its buttons ${alone.zoom}px`,
    );
    // the route of an attack path is said in a note above the diagram, and the diagram gives it the room
    await open("#/tara/example-kettle/architecture?show=diagram&over=AP002");
    assert.equal(await count(".dg-route-note"), 1);
    const under = await foot();
    assert.ok(
      under.canvas <= 0 && under.zoom <= 0,
      `with a note above it the diagram ends ${under.canvas}px below the window, its buttons ${under.zoom}px`,
    );
    assert.ok(under.height < alone.height, "the diagram gave the note its room");
    await look();
    await open("#/tara/example-kettle/architecture?show=diagram&over=none");
    assert.equal(await count(".dg-route-note"), 0);
    assert.equal((await foot()).height, alone.height, "the diagram takes its room back when the note goes");
    // the hint at the foot keeps clear of the buttons that zoom, also where the diagram is too narrow for it on one line
    const over = await inWindow({ width: 1100, height: WINDOW.height }, () =>
      inPage<number>(`(() => {
        const hint = document.querySelector(".dg-canvas .map-hint").getBoundingClientRect();
        const zoom = document.querySelector(".dg-canvas .react-flow__controls").getBoundingClientRect();
        const across = Math.min(hint.right, zoom.right) - Math.max(hint.left, zoom.left);
        const down = Math.min(hint.bottom, zoom.bottom) - Math.max(hint.top, zoom.top);
        return across > 0 && down > 0 ? Math.round(across) : 0;
      })()`),
    );
    assert.equal(over, 0, `in a window 1100 wide the hint lies ${over}px over the buttons that zoom`);
  });

  await step(
    "an asset that waits is placed by choosing where it goes, and the choice stands clear of the list of what waits",
    async () => {
      await open("#/tara/example-kettle/architecture?show=diagram");
      // the asset added earlier lives nowhere yet: it waits in the list at the side of the diagram
      assert.match(await textOf(".dg-tray .dg-tray-head"), /^1 asset is not placed/);
      const livesIn = async () => (await stored()).tara.assets.find((asset: { id: string }) => asset.id === "A05").elementIds;
      assert.deepEqual(await livesIn(), []);
      // pointed at, it offers to be placed. The offer goes when the pointer leaves, so it is accepted without looking first.
      await point(".dg-tray li .dg-asset", "A05");
      assert.equal(await count(".dg-offer"), 1, "pointing at the asset that waits offers nothing");
      await clickAtOnce(".dg-offer button", "Place it on the diagram");
      assert.match(await textOf(".dg-placing"), /A05[\s\S]*Choose the element or data flow it lives in/);
      // the choice of where, with the list of what waits open beside it
      await look();
      await chooseWhere("C01");
      assert.deepEqual(await livesIn(), ["C01"]);
      assert.equal(await count(".dg-tray"), 0, "nothing waits any more");
      assert.match(await textOf(".dg-done"), /A05/);
      // with a record chosen as well: the click that closes its card looks first, at the note and the card together
      await click(".react-flow__node .dg-head", "Kettle controller");
      assert.equal(await count(".map-inspector"), 1);
      await click(".map-inspector .map-card-buttons button", "Close");
      // the note of what was done takes it back: the asset waits again. The click looks first, at the note above the hint.
      await click(".dg-done button", "Undo");
      assert.deepEqual(await livesIn(), []);
      assert.equal(await count(".dg-tray"), 1);
    },
  );

  await step(
    "an asset is moved by choice: the note stands above the hint and beside the list of what waits, and with the list shut the choice stands below its head",
    async () => {
      await open("#/tara/example-kettle/architecture?show=diagram");
      const livesIn = async () => (await stored()).tara.assets.find((asset: { id: string }) => asset.id === "A02").elementIds;
      assert.deepEqual(await livesIn(), ["C01"]);
      // pointed at in its element, the asset offers to be moved. The offer goes when the pointer leaves, so it is accepted without looking first.
      await point(".react-flow__node .dg-asset", "A02");
      assert.equal(await count(".dg-offer"), 1, "pointing at an asset in its element offers nothing");
      await clickAtOnce(".dg-offer button", "Move it to another element");
      assert.match(await textOf(".dg-placing"), /A02[\s\S]*moves from C01/);
      await chooseWhere("ST01");
      assert.deepEqual(await livesIn(), ["ST01"]);
      // its card closed, the note of what was done stands above the hint, and the two beside the open list of what waits
      await click(".map-inspector .map-card-buttons button", "Close");
      const foot = await inPage<{ note: [number, number]; hint: [number, number]; list: number; left: number }>(`(() => {
      const at = (selector) => document.querySelector(selector).getBoundingClientRect();
      const note = at(".dg-foot .dg-done");
      const hint = at(".dg-foot .map-hint");
      return {
        note: [Math.round(note.top), Math.round(note.bottom)],
        hint: [Math.round(hint.top), Math.round(hint.bottom)],
        list: Math.round(at(".dg-tray").right),
        left: Math.round(Math.min(note.left, hint.left)),
      };
    })()`);
      assert.ok(
        foot.note[1] <= foot.hint[0],
        `the note stands from ${foot.note[0]} to ${foot.note[1]}, the hint from ${foot.hint[0]} to ${foot.hint[1]}`,
      );
      assert.ok(
        foot.left >= foot.list,
        `the foot of the diagram begins at ${foot.left}, under the open list of what waits, which reaches to ${foot.list}`,
      );
      // taken back; the click looks first, at the note, the hint and the list together
      await click(".dg-done button", "Undo");
      assert.deepEqual(await livesIn(), ["C01"]);
      // with the list of what waits shut, the choice of where stands clear of its head too. Looked at, then given up.
      await click(".dg-tray .dg-tray-head");
      assert.equal(await count(".dg-tray.dg-tray-shut"), 1, "the list of what waits did not shut");
      await point(".react-flow__node .dg-asset", "A02");
      assert.equal(await count(".dg-offer"), 1, "pointing at an asset in its element offers nothing");
      await clickAtOnce(".dg-offer button", "Move it to another element");
      assert.equal(await count(".dg-placing"), 1, "the choice of where did not open");
      await look();
      await click(".dg-placing button", "Cancel");
      assert.equal(await count(".dg-placing"), 0);
      assert.deepEqual(await livesIn(), ["C01"], "nothing was moved");
      // With the overview of the diagram shown at its lower left, the hint stands clear of it on however many
      // lines it takes: looked at here, and in a window 1100 wide, where the hint takes two.
      await click(".dg-check", "Overview");
      assert.equal(await count(".dg-canvas .react-flow__minimap"), 1, "the overview of the diagram is not shown");
      await look();
      await inWindow({ width: 1100, height: WINDOW.height }, look);
      await click(".dg-check", "Overview");
      assert.equal(await count(".dg-canvas .react-flow__minimap"), 0);
      // the list open again, as it was
      await click(".dg-tray .dg-tray-head");
      assert.equal(await count(".dg-tray.dg-tray-shut"), 0);
    },
  );

  await step("the report ends inside the window, also after its frame is made anew", async () => {
    await open("#/tara/example-kettle/report");
    const below = () =>
      inPage<number>(`(() => {
        scrollTo(0, 0);
        return Math.round(document.querySelector("iframe.report-frame").getBoundingClientRect().bottom - innerHeight);
      })()`);
    assert.ok((await below()) <= 0, `the report ends ${await below()}px below the window`);
    // another way of drawing the lines makes the report anew, and its frame with it
    await click(".report-actions .dg-line", "Stepped");
    assert.ok((await below()) <= 0, `drawn with other lines, the report ends ${await below()}px below the window`);
    // while the sign-off is shown there is no frame; back at the report there is a new one
    await click(".report-tools .way", "Sign-off and release");
    await click(".report-tools .way", "Report");
    assert.ok((await below()) <= 0, `after the sign-off was shown, the report ends ${await below()}px below the window`);
    // the lines as they were, for the checks that follow
    await click(".report-actions .dg-line", "Curved");
  });

  await step("a file is looked at before it is taken in, and arrives as a new draft drawn from its records", async () => {
    const file = join(scratch, "kettle.tara.json");
    await writeFile(file, await (await fetch(`${base}/api/taras/example-kettle/export`)).text());
    await open("#/");
    // Choosing a file in the browser's own dialogue cannot be scripted; Chrome is handed the file instead.
    const { root: page } = (await command("DOM.getDocument")) as { root: { nodeId: number } };
    const { nodeId } = (await command("DOM.querySelector", { nodeId: page.nodeId, selector: 'input[type="file"]' })) as {
      nodeId: number;
    };
    await command("DOM.setFileInputFiles", { nodeId, files: [file] });
    await sleep(900);
    const plan = await textOf(".import-plan");
    assert.match(
      plan,
      /It comes in as "Example TARA: a kettle you can switch on from your phone \(imported\)", EX-TARA-000-IMPORT/,
    );
    assert.match(plan, /reviews keep their references and ask to be confirmed again/);
    assert.equal(await count(".tara-card"), 1, "nothing is stored yet");
    await click(".import-plan button.primary");
    const id = (await inPage<string>("location.hash")).split("/")[2];
    assert.notEqual(id, "example-kettle");
    await open(`#/tara/${id}/architecture?show=diagram`);
    assert.equal(await count(".react-flow__node"), 5, "the diagram is drawn although nobody arranged it");
    assert.match(await textOf(".route"), /to review/);
  });

  await step("on the graph a chosen record lights up its chain and shows its card", async () => {
    await open("#/tara/example-kettle/graph");
    const all = await count(".map-canvas .map-node");
    assert.ok(all > 15, "every record is drawn");
    assert.equal(await count(".map-node.map-dim"), 0);
    await click(".map-canvas .map-node", "R003");
    assert.match(await textOf(".map-inspector"), /R003[\s\S]*Open the record[\s\S]*Rests on/);
    const dim = await count(".map-node.map-dim");
    assert.ok(dim > 0 && dim < all, "what does not belong to the record steps back");
    await click(".map-inspector button", "Show only its links");
    assert.match(await inPage<string>("location.hash"), /focus=R003/);
    assert.ok((await count(".map-canvas .map-node")) < all, "only its chain is left");
  });

  await step("a view of one record draws what belongs to it, and is left to where it was entered", async () => {
    await open("#/tara/example-kettle/damages/DS-0003");
    await click(".detail .view-signs a:last-child");
    assert.match(decodeURIComponent(await inPage<string>("location.hash")), /graph\?view=ego:DS-0003/);
    // the ego view: the record as a block that shows what it is made of, with what is linked to it around it
    assert.match(await textOf(".rv-block"), /DS-0003[\s\S]*Lost[\s\S]*Safety/);
    assert.equal(await count(".rv-stage .rv-node"), 3, "its asset, itself and the threat that leads to it");
    assert.equal(await count(".rv-caption"), 2);
    await click(".rv-buttons a", "Asset view");
    assert.match(decodeURIComponent(await inPage<string>("location.hash")), /view=asset:A03/);
    assert.ok((await count(".rv-stage .rv-node")) >= 3);
    // leaving leads back the way one came: to the ego view, and from there to the list
    await click(".rv-buttons button.primary", "Leave");
    await sleep(400);
    assert.match(decodeURIComponent(await inPage<string>("location.hash")), /view=ego:DS-0003/);
    await click(".rv-buttons button.primary", "Leave");
    await sleep(400);
    assert.match(await inPage<string>("location.hash"), /\/damages\/DS-0003$/, "back in the list it was entered from");
  });

  await step("a record is amended in its card on a drawing", async () => {
    await open("#/tara/example-kettle/graph?view=asset:A03");
    await click('.rv-stage [data-record="DS-0003"]');
    assert.match(await textOf(".map-inspector"), /DS-0003[\s\S]*Impact rating/);
    // In a narrow window the card stands under the drawing, and the two together end inside the window: the card is
    // seen whole, the drawing keeps the larger part, and no room is kept beside the drawing for a card.
    await inWindow(NARROW_WINDOW, async () => {
      const at = await inPage<{
        card: [number, number];
        drawing: [number, number];
        frame: number;
        window: number;
        beside: number;
      }>(`(() => {
        scrollTo(0, 0);
        const frame = document.querySelector(".rv-frame");
        const card = frame.querySelector(":scope > .map-inspector").getBoundingClientRect();
        const canvas = frame.querySelector(".rv-canvas");
        const drawing = canvas.getBoundingClientRect();
        const style = getComputedStyle(canvas);
        return {
          card: [Math.round(card.top), Math.round(card.bottom)],
          drawing: [Math.round(drawing.top), Math.round(drawing.bottom)],
          frame: Math.round(frame.getBoundingClientRect().bottom),
          window: innerHeight,
          beside: parseFloat(style.paddingRight) - parseFloat(style.paddingLeft),
        };
      })()`);
      const { width } = NARROW_WINDOW;
      assert.ok(
        at.card[1] <= at.window && at.frame <= at.window,
        `in a window ${width} wide the card under the view ends at ${at.card[1]} and its frame at ${at.frame}, the window at ${at.window}`,
      );
      assert.ok(
        at.card[0] >= at.drawing[1] - 1 && at.card[1] - at.card[0] > 40,
        `in a window ${width} wide the drawing stands from ${at.drawing[0]} to ${at.drawing[1]}, the card from ${at.card[0]} to ${at.card[1]}`,
      );
      assert.ok(
        at.drawing[1] - at.drawing[0] >= at.card[1] - at.card[0],
        `in a window ${width} wide the drawing is left ${at.drawing[1] - at.drawing[0]}px, less than the card under it`,
      );
      assert.equal(
        at.beside,
        0,
        `in a window ${width} wide ${at.beside}px are kept beside the drawing for a card that stands under it`,
      );
      // looked at as it stands here
      await look();
    });
    await click(".map-inspector .card-edit");
    await click(".map-inspector .check", "Availability");
    await sleep(500);
    assert.equal((await stored()).tara.damages.find((d: { id: string }) => d.id === "DS-0003").availability, true);
    assert.match(await textOf(".rv-foot"), /Settled/);
    // taken back, so that the example is as it was for the checks that follow
    await click(".map-inspector .check", "Availability");
    await sleep(500);
    assert.equal((await stored()).tara.damages.find((d: { id: string }) => d.id === "DS-0003").availability, false);
  });

  await step("a list is shown with the links of its open record beside it", async () => {
    await open("#/tara/example-kettle/threats/TS003");
    await click(".view-choice a", "Page and links");
    assert.match(await inPage<string>("location.hash"), /threats\/TS003\?show=links/);
    assert.match(await textOf(".map-pane h2"), /Linked to TS003/);
    assert.ok((await count(".map-pane .map-node")) >= 4);
    await click(".map-pane .map-node", "R003");
    assert.match(await inPage<string>("location.hash"), /\/risks\/R003/, "choosing a linked record goes to it");
  });

  await step("every screen draws", async () => {
    const screens = [
      "scope",
      "items",
      "graph?focus=R003",
      "report",
      "report?show=release",
      "risks/R001?show=links",
      "method",
      "export",
      "document",
      "treatment/R001",
      "cra/CRA-a",
      "evidence/EV-001",
      "goals",
      "references/KT-DOC-00",
    ];
    for (const screen of screens) {
      await open(`#/tara/example-kettle/${screen}`);
      assert.equal(await count("main.step h1"), 1, screen);
      await look();
    }
    await open("#/");
    assert.equal(await count(".tara-card"), 2);
    assert.equal(await count(".examples li"), 3);
    await look();
  });

  await step("nothing a person acts on was cut off, in the walk's own window or in the smallest one", async () => {
    assert.deepEqual([...cutOff.values()], []);
  });

  await step("nothing went wrong inside the page", async () => {
    assert.deepEqual(chrome.errors, []);
  });

  console.log(`The screens work: ${passed} checks passed.`);
} finally {
  server.kill();
  chrome.process.kill();
  // Chrome may still be closing its profile: try a few times, and leave the folder to the system if it stays.
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
}
