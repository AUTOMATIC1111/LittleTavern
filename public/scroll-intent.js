const BOTTOM_THRESHOLD = 8;
export const SCROLL_TO_BOTTOM_DISTANCE = 120;
const UP_INPUT_WINDOW = 300;
const PROGRAMMATIC_WINDOW = 400;
const UP_KEYS = new Set(['PageUp', 'ArrowUp', 'Home']);

function time() {
  return performance.now();
}

export function createScrollIntent() {
  let element = null;
  let listeners = null;
  let previousTop = null;
  let previousHeight = null;
  let lastUpInputAt = -Infinity;
  let programmaticTop = null;
  let programmaticAt = -Infinity;
  let pointerDown = false;
  let pointerY = 0;
  let touchY = null;
  let onUpIntent = null;

  function notePossibleUpInput() {
    lastUpInputAt = time();
  }

  function noteUpInput() {
    notePossibleUpInput();
    if (onUpIntent) onUpIntent();
  }

  function isOnScrollbar(event) {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    return event.clientX >= rect.left + element.clientWidth;
  }

  function onWheel(event) {
    if (event.deltaY < 0) noteUpInput();
  }

  function onTouchStart(event) {
    touchY = event.touches?.[0]?.clientY ?? null;
  }

  function onTouchMove(event) {
    const y = event.touches?.[0]?.clientY;
    if (typeof y !== 'number') return;
    if (touchY !== null && y > touchY) noteUpInput();
    touchY = y;
  }

  function onPointerDown(event) {
    if (event.button !== 0) return;
    pointerDown = true;
    pointerY = event.clientY;
    if (isOnScrollbar(event)) notePossibleUpInput();
  }

  function onPointerMove(event) {
    if (!pointerDown || (event.buttons & 1) === 0) {
      pointerDown = false;
      return;
    }
    if (event.pointerType === 'touch') return;
    if (event.clientY < pointerY) noteUpInput();
    pointerY = event.clientY;
  }

  function onPointerUp() {
    pointerDown = false;
  }

  function onKeyDown(event) {
    if (UP_KEYS.has(event.key) || (event.key === ' ' && event.shiftKey)) noteUpInput();
  }

  function isProgrammatic(top) {
    if (programmaticTop === null) return false;
    if (time() - programmaticAt > PROGRAMMATIC_WINDOW) {
      programmaticTop = null;
      return false;
    }
    if (Math.abs(top - programmaticTop) <= 1) {
      programmaticTop = null;
      return true;
    }
    return false;
  }

  return {
    attach(target) {
      if (element === target) return;
      this.detach();
      element = target;
      previousTop = null;
      previousHeight = null;
      lastUpInputAt = -Infinity;
      programmaticTop = null;
      pointerDown = false;
      touchY = null;
      listeners = [
        ['wheel', onWheel],
        ['touchstart', onTouchStart],
        ['touchmove', onTouchMove],
        ['pointerdown', onPointerDown],
        ['pointermove', onPointerMove],
        ['pointerup', onPointerUp],
        ['pointercancel', onPointerUp],
        ['keydown', onKeyDown]
      ];
      for (const [name, handler] of listeners) {
        target.addEventListener(name, handler, { passive: true, capture: true });
      }
    },
    detach() {
      if (!element || !listeners) return;
      for (const [name, handler] of listeners) element.removeEventListener(name, handler, true);
      element = null;
      listeners = null;
    },
    setUpIntentHandler(handler) {
      onUpIntent = typeof handler === 'function' ? handler : null;
    },
    noteProgrammatic(top) {
      programmaticTop = top;
      programmaticAt = time();
    },
    classify(target) {
      const top = target.scrollTop;
      const height = target.scrollHeight;
      const oldTop = previousTop;
      const oldHeight = previousHeight;
      const topChanged = oldTop === null || Math.abs(top - oldTop) > 0.5;
      previousTop = top;
      previousHeight = height;
      if (!topChanged) return 'ignore';
      if (isProgrammatic(top)) return 'programmatic';
      const distance = height - top - target.clientHeight;
      if (distance <= BOTTOM_THRESHOLD) return 'follow';
      const movedUp = oldTop !== null && top < oldTop - 0.5;
      const heightChanged = oldHeight !== null && oldHeight !== height;
      // Treat an upward jump that also changes height as a layout shift; mark unfollow only after recent scroll-up input or an upward jump with unchanged height.
      if (movedUp && (time() - lastUpInputAt <= UP_INPUT_WINDOW || !heightChanged)) return 'unfollow';
      return 'ignore';
    }
  };
}

export const scrollIntent = createScrollIntent();
