function actionableButton(target: EventTarget | null) {
  const button = target instanceof Element ? target.closest<HTMLButtonElement>('button') : null;
  return button && !button.matches(':disabled,[aria-disabled="true"],[role="slider"],[role="separator"]')
    ? button
    : null;
}

export function installButtonFeedback() {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const subscriptions = new AbortController();
  const {signal} = subscriptions;
  const active = new Map<HTMLButtonElement, Animation>();
  let markedChoice: HTMLButtonElement | null = null;
  let heldChoice: {button: HTMLButtonElement; pointerId: number; animation: Animation} | undefined;

  function clearChoice() {
    markedChoice?.removeAttribute('data-choice-pointer');
    markedChoice = null;
  }

  function reset() {
    clearChoice();
    heldChoice?.animation.cancel();
    heldChoice = undefined;
    for (const animation of active.values()) animation.cancel();
    active.clear();
  }

  function rebound(button: HTMLButtonElement, offset = 0) {
    active.get(button)?.cancel();
    const animation = button.animate([
      {translate: `0 ${offset}px`, easing: 'ease-out'},
      {translate: '0 2px', offset: .2, easing: 'cubic-bezier(.2,.8,.25,1)'},
      {translate: '0 0'},
    ], {duration: 190, composite: 'add'});
    active.set(button, animation);
    const clearAnimation = () => {
      if (active.get(button) === animation) active.delete(button);
    };
    void animation.finished.then(clearAnimation, clearAnimation);
  }

  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    clearChoice();
    heldChoice?.animation.cancel();
    heldChoice = undefined;
    const button = actionableButton(event.target);
    if (reducedMotion.matches || !button?.classList.contains('plan-choice')) return;
    if (button.getAttribute('aria-pressed') === 'false') {
      markedChoice = button;
      button.dataset.choicePointer = '';
    }
    active.get(button)?.cancel();
    const animation = button.animate([{translate: '0 0'}, {translate: '0 2px'}], {
      duration: 55, easing: 'ease-out', fill: 'forwards', composite: 'add',
    });
    heldChoice = {button, pointerId: event.pointerId, animation};
  }, {capture: true, signal});

  window.addEventListener('pointerup', event => {
    if (heldChoice?.pointerId !== event.pointerId) return;
    const {button, animation} = heldChoice;
    const offset = (animation.effect?.getComputedTiming().progress ?? 0) * 2;
    animation.cancel();
    heldChoice = undefined;
    if (!reducedMotion.matches && button.isConnected) rebound(button, offset);
  }, {capture: true, signal});

  document.addEventListener('click', event => {
    if (!event.isTrusted) return;
    if (reducedMotion.matches) {
      reset();
      return;
    }
    const button = actionableButton(event.target);
    if (!button || (event.detail > 0 && button.classList.contains('plan-choice') && active.has(button))) return;
    rebound(button);
  }, {capture: true, signal});

  document.addEventListener('keydown', clearChoice, {capture: true, signal});
  document.addEventListener('pointercancel', reset, {capture: true, signal});
  document.addEventListener('visibilitychange', reset, {signal});
  window.addEventListener('blur', reset, {signal});
  reducedMotion.addEventListener('change', reset, {signal});
  return () => {
    subscriptions.abort();
    reset();
  };
}
