const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const COMMENT_NODE = 8;

const renderedContent = new WeakMap();

function morphAttributes(existing, incoming) {
  for (const attribute of Array.from(existing.attributes)) {
    if (!incoming.hasAttribute(attribute.name)) existing.removeAttribute(attribute.name);
  }
  for (const attribute of Array.from(incoming.attributes)) {
    if (existing.getAttribute(attribute.name) !== attribute.value) {
      existing.setAttribute(attribute.name, attribute.value);
    }
  }
}

function morphNode(existing, incoming) {
  if (existing.nodeType !== incoming.nodeType) {
    existing.replaceWith(incoming);
    return incoming;
  }
  if (existing.nodeType === TEXT_NODE || existing.nodeType === COMMENT_NODE) {
    if (existing.nodeValue !== incoming.nodeValue) existing.nodeValue = incoming.nodeValue;
    return existing;
  }
  if (existing.nodeType !== ELEMENT_NODE || existing.tagName !== incoming.tagName) {
    existing.replaceWith(incoming);
    return incoming;
  }
  const existingSlot = existing.getAttribute('data-inline-tool-slot');
  const incomingSlot = incoming.getAttribute('data-inline-tool-slot');
  if (existingSlot || incomingSlot) {
    if (existingSlot && existingSlot === incomingSlot) return existing;
    existing.replaceWith(incoming);
    return incoming;
  }
  morphAttributes(existing, incoming);
  morphChildren(existing, incoming);
  return existing;
}

export function morphChildren(existingParent, incomingParent) {
  const existingChildren = Array.from(existingParent.childNodes);
  const incomingChildren = Array.from(incomingParent.childNodes);
  const shared = Math.min(existingChildren.length, incomingChildren.length);
  for (let index = 0; index < shared; index += 1) {
    morphNode(existingChildren[index], incomingChildren[index]);
  }
  for (let index = shared; index < existingChildren.length; index += 1) {
    existingChildren[index].remove();
  }
  for (let index = shared; index < incomingChildren.length; index += 1) {
    existingParent.appendChild(incomingChildren[index]);
  }
}

export function applyMarkdownHtml(element, html) {
  const value = String(html ?? '');
  const previous = renderedContent.get(element);
  if (previous === value) return;
  if (previous === undefined) {
    element.innerHTML = value;
  } else {
    const template = element.ownerDocument.createElement('template');
    template.innerHTML = value;
    morphChildren(element, template.content);
  }
  renderedContent.set(element, value);
}

export const markdownHtmlDirective = {
  mounted(element, binding) {
    applyMarkdownHtml(element, binding.value);
  },
  updated(element, binding) {
    applyMarkdownHtml(element, binding.value);
  }
};
