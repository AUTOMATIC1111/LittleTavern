const MODE_CLASS = 'message-massdelete-mode';
const SOURCE = 'delete';
const ACTIVITY = 'message-massdelete';

export function rangeBounds(index, lastIndex) {
  if (!Number.isInteger(index) || index < 0) return null;
  if (!Number.isInteger(lastIndex) || lastIndex < 0) return null;
  return { start: Math.max(0, Math.min(index, lastIndex)), end: lastIndex };
}

export function withoutRange(messages, start, end) {
  return messages.filter((message, index) => index < start || index > end);
}

export async function deleteMessagesFrom(api, index) {
  const messages = api.messages.get();
  const bounds = rangeBounds(index, messages.length - 1);
  if (!bounds) return 0;
  const next = withoutRange(messages, bounds.start, bounds.end);
  const removed = messages.length - next.length;
  if (removed <= 0) return 0;
  api.activity.begin(ACTIVITY);
  try {
    await api.messages.replace(next, { source: SOURCE, resetReasoning: true });
    return removed;
  } catch (error) {
    api.ui.notify(error.message);
    return 0;
  } finally {
    api.activity.end(ACTIVITY);
  }
}

function messageHit(target) {
  const element = target && typeof target.closest === 'function'
    ? target.closest('[data-message-index]')
    : null;
  if (!element) return null;
  const container = element.closest('.messages');
  if (!container) return null;
  const index = Number(element.getAttribute('data-message-index'));
  return Number.isInteger(index) ? { index, container } : null;
}

export function setup(api) {
  let active = false;
  let hoverIndex = null;
  let overlay = null;
  let box = null;
  let marks = [];
  let frame = 0;
  let pointerX = null;
  let pointerY = null;

  function scheduleRender() {
    if (!active || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }

  function clearOverlay() {
    if (box) box.style.display = 'none';
    for (const mark of marks) mark.style.display = 'none';
  }

  function ensureMark(count) {
    while (marks.length < count) {
      const mark = document.createElement('div');
      mark.className = 'message-massdelete-x';
      mark.textContent = '×';
      overlay.appendChild(mark);
      marks.push(mark);
    }
    while (marks.length > count) {
      const mark = marks.pop();
      mark.remove();
    }
  }

  function render() {
    if (!active || !overlay) return;
    const messages = api.messages.get();
    const lastIndex = messages.length - 1;
    const container = document.querySelector('.messages');
    if (!container || lastIndex < 0 || hoverIndex === null) {
      clearOverlay();
      return;
    }

    const elements = container.querySelectorAll('[data-message-index]');
    const rects = new Map();
    for (const element of elements) {
      const index = Number(element.getAttribute('data-message-index'));
      if (!Number.isInteger(index)) continue;
      rects.set(index, element.getBoundingClientRect());
    }

    const start = Math.max(0, Math.min(hoverIndex, lastIndex));
    const firstRect = rects.get(start);
    const lastRect = rects.get(lastIndex);
    if (!firstRect || !lastRect) {
      clearOverlay();
      return;
    }

    const containerRect = container.getBoundingClientRect();
    overlay.style.top = `${containerRect.top}px`;
    overlay.style.left = `${containerRect.left}px`;
    overlay.style.width = `${containerRect.width}px`;
    overlay.style.height = `${containerRect.height}px`;

    const left = Math.min(firstRect.left, lastRect.left) - containerRect.left;
    const right = Math.max(firstRect.right, lastRect.right) - containerRect.left;
    const top = firstRect.top - containerRect.top;
    const bottom = lastRect.bottom - containerRect.top;

    box.style.display = 'block';
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${Math.max(0, right - left)}px`;
    box.style.height = `${Math.max(0, bottom - top)}px`;

    const count = lastIndex - start + 1;
    ensureMark(count);
    for (let offset = 0; offset < count; offset += 1) {
      const mark = marks[offset];
      const rect = rects.get(start + offset);
      if (!rect) {
        mark.style.display = 'none';
        continue;
      }
      const size = Math.max(34, Math.min(96, Math.min(rect.width * 0.35, rect.height * 0.75)));
      mark.style.display = 'flex';
      mark.style.width = `${size}px`;
      mark.style.height = `${size}px`;
      mark.style.fontSize = `${size * 1.8}px`;
      mark.style.left = `${rect.left + rect.width / 2 - containerRect.left}px`;
      mark.style.top = `${rect.top + rect.height / 2 - containerRect.top}px`;
    }
  }

  function updateHoverAt(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (typeof document.elementFromPoint !== 'function') return;
    const hit = messageHit(document.elementFromPoint(x, y));
    const index = hit ? hit.index : null;
    if (index === hoverIndex) return;
    hoverIndex = index;
    scheduleRender();
  }

  function onPointerMove(event) {
    pointerX = event.clientX;
    pointerY = event.clientY;
    updateHoverAt(pointerX, pointerY);
  }

  function onScroll() {
    updateHoverAt(pointerX, pointerY);
    scheduleRender();
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') stop();
  }

  function onClick(event) {
    if (!active) return;
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const hit = messageHit(event.target);
    if (!hit) {
      stop();
      return;
    }
    const index = hit.index;
    stop();
    deleteMessagesFrom(api, index);
  }

  function start() {
    if (active || api.activity.isBusy()) return;
    if (api.messages.get().length === 0) return;
    active = true;
    hoverIndex = null;
    pointerX = null;
    pointerY = null;
    document.body.classList.add(MODE_CLASS);
    overlay = document.createElement('div');
    overlay.className = 'message-massdelete-overlay';
    document.body.appendChild(overlay);
    box = document.createElement('div');
    box.className = 'message-massdelete-box';
    box.style.display = 'none';
    overlay.appendChild(box);
    marks = [];
    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    scheduleRender();
  }

  function stop() {
    if (!active) return;
    active = false;
    hoverIndex = null;
    pointerX = null;
    pointerY = null;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    document.removeEventListener('pointermove', onPointerMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll);
    document.body.classList.remove(MODE_CLASS);
    if (overlay) overlay.remove();
    overlay = null;
    box = null;
    marks = [];
  }

  const StartButton = {
    template: `
      <button type="button" class="message-action message-massdelete-button" title="Mass delete messages" aria-label="Mass delete messages" @click.stop="start">
        <span class="icon icon-massdelete" aria-hidden="true"></span>
      </button>
    `,
    methods: {
      start() {
        start();
      }
    }
  };

  const disposers = [
    api.ui.registerActionButton({
      id: 'message-massdelete.start',
      component: StartButton,
      scope: 'last',
      menu: true,
      defaultPlacement: 'chatboxMenu',
      label: 'Mass delete',
      description: 'Selects a range of messages to delete in one action.',
      icon: 'icon-massdelete',
      order: 120
    }),
    api.events.on('chatOpened', () => stop()),
    api.events.on('chatClosed', () => stop()),
    api.events.on('messagesChanged', () => stop()),
    api.events.on('generationStarted', () => stop())
  ];

  return () => {
    stop();
    for (const dispose of disposers) dispose();
  };
}
