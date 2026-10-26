/**
 * Shared predicates for global keyboard shortcuts. A shortcut that fires on a bare key (`G`,
 * `Escape`) must stay out of the way of text entry, of widgets that own the key (dialogs, menus,
 * media controls) and of IME composition.
 */

/** Elements that take typed text, natively or through an ARIA role. */
const EDITABLE_SELECTOR =
  "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=combobox]";

/** Widgets that own Escape and focus while they are open. */
const OVERLAY_SELECTOR = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]";

/** Media controls use Escape (leave fullscreen) and arrow keys themselves. */
const MEDIA_SELECTOR = "video, audio";

function closest(target: EventTarget | null, selector: string): boolean {
  return target instanceof Element && target.closest(selector) !== null;
}

/** True when the key event targets something the user types into (or a widget that does). */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return closest(target, EDITABLE_SELECTOR);
}

/** True when the target sits inside a dialog, alert dialog, menu or listbox. */
export function isInsideOverlay(target: EventTarget | null): boolean {
  return closest(target, OVERLAY_SELECTOR);
}

/** True when the target is a native media element, whose controls own the keyboard. */
export function isMediaTarget(target: EventTarget | null): boolean {
  return closest(target, MEDIA_SELECTOR);
}

/**
 * True while an IME composition is in progress. Browsers report the confirming key press with
 * `isComposing`, and some (Safari) with the legacy `keyCode` 229 instead.
 */
export function isImeComposing(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return event.isComposing === true || event.keyCode === 229;
}

/** True when a modifier that makes a bare-key shortcut a different shortcut is held. */
export function hasCommandModifier(event: {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): boolean {
  return event.ctrlKey || event.metaKey || event.altKey;
}
