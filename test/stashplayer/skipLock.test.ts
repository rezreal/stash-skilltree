import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP_LOCK_CLASS, SKIP_LOCK_CSS, SKIP_LOCK_STYLE_ID, lockSkipButtons, type SkipLockEnv } from "../../src/stashplayer/skipLock.ts";
import type { VideoHandle } from "../../src/stashplayer/videoHandle.ts";

function fakeEnv() {
  const nodes: { id: string; textContent: string | null }[] = [];
  const env: SkipLockEnv = {
    document: {
      getElementById: (id) => nodes.find((n) => n.id === id) ?? null,
      createElement: () => ({ id: "", textContent: null }),
      head: { appendChild: (n) => nodes.push(n as { id: string; textContent: string | null }) },
    },
  };
  return { env, nodes };
}

function fakeContainer() {
  const classes = new Set<string>();
  return { classes, classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } };
}

function fakeHandle(first: ReturnType<typeof fakeContainer> | null) {
  const state = { container: first };
  const listeners = new Set<() => void>();
  const subscribe = (cb: () => void) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  };
  const handle = {
    container: () => state.container,
    onEvent: (_name: string, cb: () => void) => subscribe(cb),
    onContainerChange: subscribe,
  } as unknown as VideoHandle;
  const replace = (next: ReturnType<typeof fakeContainer> | null) => {
    state.container = next;
    [...listeners].forEach((f) => f());
  };
  return { handle, listeners, replace };
}

test("class and one style on lock, everything released on unlock", () => {
  const f = fakeEnv();
  const c = fakeContainer();
  const h = fakeHandle(c);
  const release = lockSkipButtons(h.handle, f.env);
  assert.ok(c.classes.has(SKIP_LOCK_CLASS));
  release();
  assert.ok(!c.classes.has(SKIP_LOCK_CLASS));
  assert.equal(h.listeners.size, 0);
  lockSkipButtons(h.handle, f.env)();
  assert.deepEqual(f.nodes.map((n) => n.id), [SKIP_LOCK_STYLE_ID]);
});

test("the lock follows a replaced container", () => {
  const a = fakeContainer();
  const b = fakeContainer();
  const h = fakeHandle(a);
  const release = lockSkipButtons(h.handle, fakeEnv().env);
  h.replace(b);
  assert.ok(!a.classes.has(SKIP_LOCK_CLASS));
  assert.ok(b.classes.has(SKIP_LOCK_CLASS));
  release();
  assert.ok(!b.classes.has(SKIP_LOCK_CLASS));
});

test("a container that shows up late is locked too", () => {
  const h = fakeHandle(null);
  lockSkipButtons(h.handle, fakeEnv().env);
  const c = fakeContainer();
  h.replace(c);
  assert.ok(c.classes.has(SKIP_LOCK_CLASS));
});

test("only under the lock class, and never the 10 s buttons", () => {
  const selectors = [...SKIP_LOCK_CSS.matchAll(/^(.+?)\s*\{/gm)].map((m) => m[1]);
  assert.deepEqual(selectors, [`.video-js.${SKIP_LOCK_CLASS} .vjs-skip-button`]);
});
