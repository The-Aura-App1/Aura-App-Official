// Marks the page as scrolling (html.is-scrolling) until it has been still for
// a moment. index.css pauses the shapes moving inside the scenery drawings meanwhile, so phones put their effort
// into a smooth scroll.
export default function startScrollCalm() {
  const root = document.documentElement;
  let timer = null;
  const settle = () => { root.classList.remove('is-scrolling'); timer = null; };
  window.addEventListener('scroll', () => {
    if (!timer) root.classList.add('is-scrolling');
    else clearTimeout(timer);
    timer = setTimeout(settle, 220);
  }, { passive: true, capture: true });
  startTypingCalm(root);
}

// Marks the page as typing (html.is-typing) while a text field has focus, so
// the scenery holds still and the phone spends its effort on the keyboard
// (typing on the sign-in page lagged on an iPhone 15 Pro, 2026-12-08). Once
// per focus, not per key: pausing at each tap made taps slower (see index.css).
const TYPED = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit]):not([type=file]):not([type=color]), textarea, [contenteditable=""], [contenteditable=true]';
function startTypingCalm(root) {
  const update = () => {
    const el = document.activeElement;
    root.classList.toggle('is-typing', !!el?.matches?.(TYPED));
  };
  document.addEventListener('focusin', update);
  // focusout fires before the next field gets focus: look once it has
  document.addEventListener('focusout', () => setTimeout(update, 0));
}
