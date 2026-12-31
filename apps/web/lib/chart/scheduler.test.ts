import { test } from "node:test";
import assert from "node:assert/strict";
import { FrameScheduler, intervalFor, tierOf } from "./scheduler.ts";

function fakeEnv() {
  let t = 0;
  const frames: (() => void)[] = [];
  const timers: { at: number; cb: () => void }[] = [];
  return {
    env: {
      now: () => t,
      frame: (cb: () => void) => frames.push(cb),
      later: (cb: () => void, ms: number) => {
        const x = { at: t + ms, cb };
        timers.push(x);
        return x;
      },
      clearLater: (id: unknown) => {
        const i = timers.indexOf(id as (typeof timers)[number]);
        if (i >= 0) timers.splice(i, 1);
      },
    },
    /** Runs the frames queued so far. */
    frame() {
      const now = frames.splice(0);
      now.forEach((f) => f());
    },
    advance(ms: number, cost = 0) {
      t += ms;
      for (const x of timers.filter((x) => x.at <= t)) {
        timers.splice(timers.indexOf(x), 1);
        x.cb();
      }
      void cost;
    },
    spend(ms: number) {
      t += ms;
    },
  };
}

test("tiers: the hidden tab and off-screen panes sleep, the active pane has focus", () => {
  assert.equal(tierOf({ active: true, onScreen: true, pageHidden: false }), "focus");
  assert.equal(tierOf({ active: false, onScreen: true, pageHidden: false }), "visible");
  assert.equal(tierOf({ active: true, onScreen: false, pageHidden: false }), "asleep");
  assert.equal(tierOf({ active: true, onScreen: true, pageHidden: true }), "asleep");
});

test("other panes slow down as a frame of chart work gets expensive; focus never does", () => {
  assert.equal(intervalFor("visible", 1), 0);
  assert.equal(intervalFor("visible", 5), 250);
  assert.equal(intervalFor("visible", 12), 1000);
  assert.equal(intervalFor("focus", 50), 0);
  assert.equal(intervalFor("asleep", 0), Infinity);
});

test("ticks between two frames are merged into one redraw with the newest state", () => {
  const f = fakeEnv();
  const s = new FrameScheduler(f.env);
  s.setPane("a", { active: true, onScreen: true });
  const drawn: number[] = [];
  for (const v of [1, 2, 3]) s.request("a", "main", () => drawn.push(v));
  f.frame();
  assert.deepEqual(drawn, [3]);
  const st = s.takeStats();
  assert.equal(st.requested, 3);
  assert.equal(st.merged, 2);
  assert.equal(st.drawn, 1);
});

test("an off-screen pane waits, then catches up once when it comes back", () => {
  const f = fakeEnv();
  const s = new FrameScheduler(f.env);
  s.setPane("a", { active: true, onScreen: false });
  let runs = 0;
  s.request("a", "main", () => runs++);
  s.request("a", "main", () => runs++);
  f.frame();
  assert.equal(runs, 0);
  s.setPane("a", { active: true, onScreen: true });
  f.frame();
  assert.equal(runs, 1);
});

test("a hidden tab stops all redraws until it shows again", () => {
  const f = fakeEnv();
  const s = new FrameScheduler(f.env);
  s.setPane("a", { active: true, onScreen: true });
  s.setPageHidden(true);
  let runs = 0;
  s.request("a", "main", () => runs++);
  f.frame();
  assert.equal(runs, 0);
  assert.equal(s.takeStats().asleep, 1);
  s.setPageHidden(false);
  f.frame();
  assert.equal(runs, 1);
});

test("under load a background pane redraws on its slower pace, the focus pane every frame", () => {
  const f = fakeEnv();
  const s = new FrameScheduler(f.env);
  s.load = 20; // expensive frames
  s.setPane("focus", { active: true, onScreen: true });
  s.setPane("bg", { active: false, onScreen: true });
  const runs = { focus: 0, bg: 0 };
  const tick = () => {
    s.request("focus", "main", () => runs.focus++);
    s.request("bg", "main", () => ((runs.bg++), f.spend(10)));
  };
  tick();
  f.frame(); // both draw once: neither has drawn before
  for (let i = 0; i < 10; i++) {
    f.advance(50);
    tick();
    f.frame();
  }
  assert.equal(runs.focus, 11);
  assert.ok(runs.bg <= 4, `background drew ${runs.bg} times`);
  f.advance(1000);
  f.frame();
  assert.ok(runs.bg >= 3, "the background pane catches up on its own timer");
});

test("with smart refresh off every update is drawn at once", () => {
  const f = fakeEnv();
  const s = new FrameScheduler(f.env);
  s.smart = false;
  s.setPane("a", { active: false, onScreen: false });
  let runs = 0;
  s.request("a", "main", () => runs++);
  s.request("a", "main", () => runs++);
  assert.equal(runs, 2);
});

test("a failing redraw doesn't stop the others", () => {
  const f = fakeEnv();
  const s = new FrameScheduler(f.env);
  s.setPane("a", { active: true, onScreen: true });
  let ok = 0;
  const err = console.error;
  console.error = () => {};
  s.request("a", "one", () => {
    throw new Error("boom");
  });
  s.request("a", "two", () => ok++);
  f.frame();
  console.error = err;
  assert.equal(ok, 1);
});
