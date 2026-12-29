// Run with node --test tests/web_chats.test.mjs. No network, credentials or browser required.
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const client = readFileSync(new URL("../web/aether.js", import.meta.url), "utf8")
  .replace(/^import .* from "\/vendor\/.*";$/gm, "");
const alice = "5000000001", bob = "5000000002";

function element() {
  return {
    value: "", children: [], classList: { add() {}, remove() {} },
    set innerHTML(html) { this.children = []; this.html = html; },
    addEventListener(event, handler) { this[event] = handler; },
    appendChild(child) { this.children.push(child); },
  };
}

function app(saved = {}) {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const tab = Object.assign(element(), { dataset: { view: "chats" } });
  const storage = new Map([["aeth.chats", JSON.stringify(saved)]]);
  const requests = [];
  const context = vm.createContext({
    document: {
      getElementById: $, createElement: element,
      querySelectorAll: selector => selector === ".tab" ? [tab] : [],
    },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    location: { origin: "https://offline.invalid" },
    TextEncoder, btoa, crypto: webcrypto,
    fetch(url, { body }) {
      assert.equal(url, "https://offline.invalid/api/mail");
      return new Promise((resolve, reject) => requests.push({
        ...JSON.parse(body), fail: reject, reply: status => resolve({ status, json: async () => ({}) }),
      }));
    },
  });
  // Replace browser-only sealing with an opaque test payload before triggering UI events.
  vm.runInContext(client + `
    me = { number: "5000000000" };
    sealToNumber = async peer => "fixture-" + peer;
  `, context);
  return {
    $, tab, requests, storage,
    chats: () => JSON.parse(storage.get("aeth.chats") || "{}"),
    start(peer) { $("peer-num").value = peer; $("btn-start").click(); },
    send(text) { $("msg").value = text; return $("btn-send").click(); },
    receive(from, text) { context.handleEnvelope({ from }, { kind: "message", text }); },
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("switching chats during a send keeps the original recipient and status", async () => {
  const { start, send, requests, chats } = app();
  start(alice);
  const sent = send("hi");
  start(bob);
  await flush();
  assert.equal(requests[0].box, alice);
  assert.equal(requests[0].blob, "fixture-" + alice);
  requests[0].reply(201);
  await sent;
  assert.equal(chats()[alice][0].state, "sent");
  assert.deepEqual(chats()[bob], []);
});

test("out-of-order responses update only their own send, even after a reply", async () => {
  const { start, send, requests, chats, receive } = app();
  start(alice);
  const first = send("repeat");
  const second = send("repeat");
  await flush();
  receive(alice, "reply");
  requests[1].reply(201);
  await second;
  assert.deepEqual(chats()[alice].map(m => m.state), ["sending", "sent", undefined]);
  requests[0].reply(503);
  await first;
  assert.deepEqual(chats()[alice].map(m => m.state), ["failed", "sent", undefined]);
});

test("a rejected request persists failure and a late response cannot undo a wipe", async () => {
  const { start, send, requests, chats, storage } = app();
  start(alice);
  const first = send("one");
  await flush();
  requests[0].fail(new Error("offline"));
  await first;
  assert.equal(chats()[alice][0].state, "failed");
  const second = send("two");
  await flush();
  storage.clear();
  requests[1].reply(201);
  await second;
  assert.equal(storage.has("aeth.chats"), false);
});

test("Chats restores saved history, keeps drafts private and refreshes after Back", () => {
  const { $, tab, start, receive } = app({ [alice]: [{ dir: "in", text: "hello", ts: 1 }] });
  tab.click();
  assert.equal($("conv-list").children.length, 1);
  $("conv-list").children[0].click();
  $("msg").value = "draft";
  start(bob);
  assert.equal($("msg").value, "");
  $("btn-back").click();
  receive(bob, "new message");
  assert.match($("conv-list").children[0].html, /new message/);
  start(alice);
  assert.equal($("msg").value, "draft");
});
