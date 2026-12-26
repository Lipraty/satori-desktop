// Reka keeps the surface mounted for its exit. CSS inert takes effect on the next
// frame, too late for an Enter key immediately after Escape.
export function releaseFocus(event: Event) {
  const focused = document.activeElement
  if (focused instanceof HTMLElement && (event.currentTarget as HTMLElement).contains(focused)) focused.blur()
}
