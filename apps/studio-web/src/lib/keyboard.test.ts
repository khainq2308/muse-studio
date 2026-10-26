import { describe, expect, it } from "vitest";
import {
  hasCommandModifier,
  isEditableTarget,
  isImeComposing,
  isInsideOverlay,
  isMediaTarget,
} from "@/lib/keyboard";

function mount(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

describe("isEditableTarget", () => {
  it("recognises native fields and ARIA text widgets", () => {
    const root = mount(
      `<input id="a"><textarea id="b"></textarea><select id="c"></select>
       <div id="d" role="textbox"></div><div id="e" role="combobox"><span id="f"></span></div>
       <button id="g"></button>`,
    );
    for (const id of ["a", "b", "c", "d", "e", "f"]) {
      expect(isEditableTarget(root.querySelector(`#${id}`)), id).toBe(true);
    }
    expect(isEditableTarget(root.querySelector("#g"))).toBe(false);
    root.remove();
  });

  it("treats contenteditable as editable unless it is explicitly false", () => {
    const root = mount(
      `<div id="a" contenteditable="true"></div><div id="b" contenteditable="false"></div>`,
    );
    expect(isEditableTarget(root.querySelector("#a"))).toBe(true);
    expect(isEditableTarget(root.querySelector("#b"))).toBe(false);
    root.remove();
  });

  it("is false for non-element targets", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(document)).toBe(false);
    expect(isEditableTarget(window)).toBe(false);
  });
});

describe("isInsideOverlay / isMediaTarget", () => {
  it("detects dialogs, menus, listboxes and media", () => {
    const root = mount(
      `<div role="dialog"><button id="a"></button></div>
       <div role="alertdialog"><button id="b"></button></div>
       <div role="menu"><button id="c"></button></div>
       <div role="listbox"><button id="d"></button></div>
       <video id="e" controls></video><audio id="f"></audio><button id="g"></button>`,
    );
    for (const id of ["a", "b", "c", "d"]) {
      expect(isInsideOverlay(root.querySelector(`#${id}`)), id).toBe(true);
    }
    expect(isInsideOverlay(root.querySelector("#g"))).toBe(false);
    expect(isMediaTarget(root.querySelector("#e"))).toBe(true);
    expect(isMediaTarget(root.querySelector("#f"))).toBe(true);
    expect(isMediaTarget(root.querySelector("#g"))).toBe(false);
    root.remove();
  });
});

describe("isImeComposing", () => {
  it("honours isComposing and the legacy 229 key code", () => {
    expect(isImeComposing({ isComposing: true })).toBe(true);
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
    expect(isImeComposing({ isComposing: false, keyCode: 27 })).toBe(false);
    expect(isImeComposing({})).toBe(false);
  });
});

describe("hasCommandModifier", () => {
  it("ignores Shift but flags ctrl, meta and alt", () => {
    expect(hasCommandModifier({ ctrlKey: false, metaKey: false, altKey: false })).toBe(false);
    expect(hasCommandModifier({ ctrlKey: true, metaKey: false, altKey: false })).toBe(true);
    expect(hasCommandModifier({ ctrlKey: false, metaKey: true, altKey: false })).toBe(true);
    expect(hasCommandModifier({ ctrlKey: false, metaKey: false, altKey: true })).toBe(true);
  });
});
