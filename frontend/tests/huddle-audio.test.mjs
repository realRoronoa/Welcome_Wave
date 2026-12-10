import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = ts.transpileModule(fs.readFileSync(new URL('../src/pages/useHuddleAudio.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

async function harness(options = {}) {
  const slots = [], effects = [], calls = [], events = new Map(), timers = new Map();
  let cursor = 0, timerId = 0, sdkLoads = 0;
  const track = { muted: false, closed: false, stopped: false,
    stop() { this.stopped = true; }, close() { this.closed = true; },
    async setMuted(value) { this.muted = value; } };
  const client = {
    on(name, fn) { events.set(name, fn); }, removeAllListeners() { events.clear(); },
    async join() { calls.push('rtc.join'); }, async publish() { calls.push('rtc.publish'); },
    async leave() { calls.push('rtc.leave'); }, async subscribe() { calls.push('rtc.subscribe'); },
    async renewToken(token) { calls.push(['rtc.renew', token]); },
  };
  const window = new EventTarget();
  window.setInterval = fn => { const id = ++timerId; timers.set(id, fn); return id; };
  const context = vm.createContext({ window, console, Set, clearInterval: id => timers.delete(id) });
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], v => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { fn, deps }; return slots[i].fn; },
    useEffect(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) { slots[i]?.cleanup?.(); const item = { deps }; slots[i] = item; effects.push(() => { item.cleanup = fn(); }); } },
  };
  const credentials = { app_id: 'app', channel: 'room', uid: 123, token: 'signed-token', expires_at: 3600 };
  const api = async (_path, init) => {
    const action = JSON.parse(init.body).action; calls.push(['api', action]);
    if (action === 'connect') {
      if (options.denyToken) throw new Error('Audio is not configured');
      if (options.tokenGate) return options.tokenGate.promise;
      return credentials;
    }
    return { active: action !== 'leave', participants: [] };
  };
  const synth = exports => new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
  }, { context });
  const reactModule = synth(react), apiModule = synth({ api, errorMessage: e => e.message });
  const sdk = synth({ default: {
    createClient: () => client,
    async createMicrophoneAudioTrack() {
      calls.push('mic.request');
      if (options.denyMicrophone) { const e = new Error('Permission denied'); e.name = 'NotAllowedError'; throw e; }
      return options.micGate ? options.micGate.promise : track;
    },
  } });
  await sdk.link(() => {}); await sdk.evaluate();
  const module = new vm.SourceTextModule(source, { context, importModuleDynamically: async () => { sdkLoads++; return sdk; } });
  await module.link(name => name === 'react' ? reactModule : apiModule); await module.evaluate();
  function render(projectId = 'project') {
    cursor = 0;
    const value = module.namespace.useHuddleAudio(projectId, () => {});
    while (effects.length) effects.shift()();
    return value;
  }
  const unmount = () => { for (const item of slots) item?.cleanup?.(); };
  return { render, unmount, track, client, calls, events, timers, credentials, sdkLoads: () => sdkLoads };
}

test('connects real media, receives audio, mutes, renews and cleans up', async () => {
  const h = await harness();
  await h.render().join('channel');
  let view = h.render();
  assert.equal(view.phase, 'connected'); assert.equal(view.channelId, 'channel');
  assert.ok(h.calls.indexOf('rtc.publish') < h.calls.findIndex(c => Array.isArray(c) && c[1] === 'join'));
  let played = false, stopped = false;
  await h.events.get('user-published')({ audioTrack: { play() { played = true; }, stop() { stopped = true; } } }, 'audio');
  assert.equal(played, true);
  await view.toggleMute(); assert.equal(h.track.muted, true); assert.equal(h.render().muted, true);
  h.events.get('token-privilege-will-expire')(); await tick();
  assert.ok(h.calls.some(c => Array.isArray(c) && c[0] === 'rtc.renew'));
  await h.render().leave();
  assert.equal(h.track.closed, true); assert.equal(h.track.stopped, true); assert.equal(stopped, true);
  assert.equal(h.timers.size, 0); assert.equal(h.render().channelId, null);
  assert.ok(h.calls.some(c => Array.isArray(c) && c[1] === 'leave'));
});

test('missing credentials never requests a microphone or publishes presence', async () => {
  const h = await harness({ denyToken: true }); await h.render().join('channel');
  assert.equal(h.sdkLoads(), 0); assert.ok(!h.calls.includes('mic.request'));
  assert.match(h.render().error, /not configured/); assert.equal(h.render().phase, 'idle');
});

test('denied microphone reports a useful error and never joins the room', async () => {
  const h = await harness({ denyMicrophone: true }); await h.render().join('channel');
  assert.ok(!h.calls.includes('rtc.join')); assert.match(h.render().error, /Allow microphone/);
  assert.ok(!h.calls.some(c => Array.isArray(c) && c[1] === 'join'));
});

test('cancelling while credentials load does not activate the microphone later', async () => {
  const tokenGate = deferred(); const h = await harness({ tokenGate });
  const pending = h.render().join('channel'); await tick();
  await h.render().leave(); tokenGate.resolve(h.credentials); await pending;
  assert.ok(!h.calls.includes('mic.request')); assert.equal(h.render().phase, 'idle');
});

test('unmounting during microphone permission closes a delayed track', async () => {
  const micGate = deferred(); const h = await harness({ micGate });
  const pending = h.render().join('channel'); await tick();
  h.unmount(); micGate.resolve(h.track); await pending;
  assert.equal(h.track.closed, true); assert.ok(!h.calls.includes('rtc.join'));
});

test('switching projects closes the call and removes heartbeat timers', async () => {
  const h = await harness(); await h.render().join('channel');
  h.render('other-project'); await tick();
  assert.equal(h.track.closed, true); assert.equal(h.timers.size, 0);
});
