import { test } from 'node:test';
import assert from 'node:assert/strict';
import { morphChildren } from '../public/markdown-dom.js';

class FakeText {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.parentNode = null;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  replaceWith(node) {
    replaceNode(this, node);
  }
}

class FakeElement {
  constructor(tagName, attributes = {}) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.attributes = Object.entries(attributes).map(([name, value]) => ({ name, value }));
    this.childNodes = [];
    this.parentNode = null;
  }

  getAttribute(name) {
    const attribute = this.attributes.find(item => item.name === name);
    return attribute ? attribute.value : null;
  }

  hasAttribute(name) {
    return this.attributes.some(item => item.name === name);
  }

  setAttribute(name, value) {
    const attribute = this.attributes.find(item => item.name === name);
    if (attribute) attribute.value = String(value);
    else this.attributes.push({ name, value: String(value) });
  }

  removeAttribute(name) {
    this.attributes = this.attributes.filter(item => item.name !== name);
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child) {
    this.childNodes = this.childNodes.filter(item => item !== child);
    child.parentNode = null;
    return child;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  replaceWith(node) {
    replaceNode(this, node);
  }
}

function replaceNode(existing, incoming) {
  const parent = existing.parentNode;
  if (!parent) return;
  const index = parent.childNodes.indexOf(existing);
  if (incoming.parentNode) incoming.parentNode.removeChild(incoming);
  parent.childNodes[index] = incoming;
  incoming.parentNode = parent;
  existing.parentNode = null;
}

function buildImagePreview(fullsize, active) {
  const wrap = new FakeElement('span', { class: `message-image markdown-asset-image-wrap${fullsize ? ' fullsize' : ''}`, 'data-asset-uri': 'embeded://assets/other/image/a.png' });
  const button = new FakeElement('button', { class: `message-image-fullsize${fullsize ? ' active' : ''}`, title: fullsize ? 'Show smaller' : 'Show full size' });
  const image = new FakeElement('img', { src: '/api/characters/iris/images/a.png', alt: 'a' });
  button.appendChild(image);
  const action = new FakeElement('button', { class: `message-image-model${active ? ' active' : ''}`, title: active ? 'Visible to model; click to hide.' : 'Hidden from model; click to show.' });
  wrap.appendChild(button);
  wrap.appendChild(action);
  return { wrap, button, image, action };
}

function wrapParent(node) {
  const parent = new FakeElement('div');
  parent.appendChild(node);
  return parent;
}

test('morphing markdown keeps the image node while updating image controls', () => {
  const existing = buildImagePreview(false, false);
  const incoming = buildImagePreview(true, true);
  const root = new FakeElement('div');
  root.appendChild(existing.wrap);

  morphChildren(root, wrapParent(incoming.wrap));

  const updatedWrap = root.childNodes[0];
  assert.equal(updatedWrap, existing.wrap);
  assert.equal(updatedWrap.getAttribute('class'), 'message-image markdown-asset-image-wrap fullsize');
  const updatedOpen = updatedWrap.childNodes[0];
  assert.equal(updatedOpen.getAttribute('class'), 'message-image-fullsize active');
  assert.equal(updatedOpen.getAttribute('title'), 'Show smaller');
  assert.equal(updatedOpen.childNodes[0], existing.image);
  assert.equal(updatedOpen.childNodes[0].getAttribute('src'), '/api/characters/iris/images/a.png');
  const updatedModel = updatedWrap.childNodes[1];
  assert.equal(updatedModel.getAttribute('class'), 'message-image-model active');
});

test('morphing markdown keeps matching slot markers and replaces changed slots', () => {
  const existingBody = new FakeElement('div');
  const existingSlot = new FakeElement('span', { class: 'inline-tool-slot', 'data-inline-tool-slot': 'body-0' });
  existingSlot.appendChild(new FakeText('mounted'));
  existingBody.appendChild(existingSlot);

  const incomingBody = new FakeElement('div');
  const matchingSlot = new FakeElement('span', { class: 'inline-tool-slot changed', 'data-inline-tool-slot': 'body-0' });
  matchingSlot.appendChild(new FakeText('fresh'));
  incomingBody.appendChild(matchingSlot);

  morphChildren(existingBody, incomingBody);

  assert.equal(existingBody.childNodes[0], existingSlot);
  assert.equal(existingBody.childNodes[0].childNodes[0].nodeValue, 'mounted');

  const replacementParent = new FakeElement('div');
  const replacementSlot = new FakeElement('span', { class: 'inline-tool-slot', 'data-inline-tool-slot': 'body-1' });
  replacementParent.appendChild(replacementSlot);
  morphChildren(existingBody, replacementParent);

  assert.notEqual(existingBody.childNodes[0], existingSlot);
  assert.equal(existingBody.childNodes[0].getAttribute('data-inline-tool-slot'), 'body-1');
});

test('morphing markdown updates text and adds or removes nodes', () => {
  const existing = new FakeElement('div');
  const first = new FakeElement('p');
  first.appendChild(new FakeText('Before'));
  existing.appendChild(first);
  const extra = new FakeElement('p');
  existing.appendChild(extra);

  const incoming = new FakeElement('div');
  const nextFirst = new FakeElement('p');
  nextFirst.appendChild(new FakeText('After'));
  incoming.appendChild(nextFirst);
  const added = new FakeElement('p');
  added.appendChild(new FakeText('New'));
  incoming.appendChild(added);

  morphChildren(existing, incoming);

  assert.equal(existing.childNodes.length, 2);
  assert.equal(existing.childNodes[0], first);
  assert.equal(existing.childNodes[0].childNodes[0].nodeValue, 'After');
  assert.equal(existing.childNodes[1], extra);
  assert.equal(existing.childNodes[1].childNodes[0].nodeValue, 'New');
});
