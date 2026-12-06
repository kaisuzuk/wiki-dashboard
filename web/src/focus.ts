/** 出てきた入力欄に一度だけカーソルを入れる（`ref={autoFocus}`）。HTML の autofocus はページを開いたときの最初の1つにしか効かない。 */
const done = new WeakSet<Element>();

export function autoFocus(el: HTMLElement | null) {
  if (!el || done.has(el)) return;
  done.add(el);
  requestAnimationFrame(() => el.focus({ preventScroll: true }));
}
