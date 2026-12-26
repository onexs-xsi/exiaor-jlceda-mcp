"use strict";

const assert = require("node:assert/strict");
const vm = require("node:vm");

// Implement only the DOM operations used by the page. Each fixture owns its
// window, simulated clipboard, selected target and scheduled responses.
class Element {
  constructor(tag) {
    this.localName = tag;
    this.tagName = tag.toUpperCase();
    this.dataset = Object.create(null);
    this.className = "";
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.value = "";
    this.ownText = "";
  }
  get isConnected() { return this.localName === "document" || Boolean(this.parentNode?.isConnected); }
  get textContent() { return this.ownText + this.children.map(c => c.textContent).join(""); }
  set textContent(value) { this.replaceChildren(); this.ownText = String(value); }
  contains(node) { return this === node || this.children.some(c => c.contains(node)); }
  append(...children) {
    for (const child of children) {
      child.parentNode = this;
      this.children.push(child);
      if (this.localName === "select" && this.children.length === 1) this.value = child.value;
    }
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.ownText = "";
    this.append(...children);
  }
  focus() {}
  scrollIntoView() {}
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(fn);
  }
  async fire(event = "click") {
    assert.ok(this.isConnected, "event target must still be mounted");
    assert.ok(!this.disabled, "event target must be enabled");
    for (const fn of this.listeners.get(event) || []) await fn({preventDefault() {}});
    await settle();
  }
}
const settle = () => new Promise(resolve => setImmediate(resolve));
function findAll(root, predicate) {
  const matches = [];
  function visit(node) {
    if (predicate(node)) matches.push(node);
    node.children.forEach(visit);
  }
  visit(root);
  return matches;
}
function one(root, predicate, label) {
  const found = findAll(root, predicate);
  assert.equal(found.length, 1, label);
  return found[0];
}
const hasClass = cls => n => n.className.split(" ").includes(cls);
const cls = (root, name) => one(root, hasClass(name), name);
const named = (root, name) => one(root, n => n.localName === "button" &&
  (n.attributes.get("aria-label") || n.textContent) === name, name);
function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, no) => {resolve = ok; reject = no;});
  return {promise, resolve, reject};
}
function createDom(source, filename, {onCopy, copyFails = false} = {}) {
  const documentNode = new Element("document"), root = new Element("main");
  documentNode.append(root);
  const textNode = str => {const n = new Element("#text"); n.textContent = str; return n;};
  const clipboard = [];
  const selection = {selected:null,removeAllRanges() {this.selected = null;},addRange(r) {this.selected = r.selected;}};
  const document = {
    createElement:t => new Element(t), createTextNode:textNode,
    createRange:() => ({selectNodeContents(n) {this.selected = n;}}),
    importNode:() => new Element("svg"),
  };
  const window = {getSelection:() => selection};
  const runtime = vm.createContext({
    window, document,
    DOMParser:class {parseFromString() {return {querySelector:() => new Element("svg")};}},
    navigator:{clipboard:{async writeText(text) {
      if (onCopy) await onCopy(text);
      if (copyFails) throw new Error("clipboard unavailable");
      clipboard.push(text);
    }}},
  });
  vm.runInContext(source, runtime, {filename});
  return {root, documentNode, window, selection, clipboard};
}

module.exports = {createDom, settle, findAll, one, hasClass, cls, named, deferred};
