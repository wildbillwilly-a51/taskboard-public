"use client";

import { useEffect, useRef, type RefObject } from "react";

// Inline pickers have no native dialog backdrop. Consume an outside gesture
// before an enclosing workspace sees it, and leave native modal children alone.
export function usePopoverOutsideDismiss(
  ref: RefObject<HTMLElement | null>,
  anchor: RefObject<HTMLElement | null>,
  close: () => void,
  enabled: boolean,
) {
  const latest = useRef(close);
  useEffect(() => { latest.current = close; }, [close]);
  useEffect(() => {
    if (!enabled) return;
    const outside = (event: MouseEvent) => {
      const surface = ref.current;
      const target = event.target;
      return surface && target instanceof Node && !document.querySelector("dialog:modal") &&
        !surface.contains(target) && !anchor.current?.contains(target);
    };
    const pointerDown = (event: PointerEvent) => { if (outside(event)) event.stopPropagation(); };
    const click = (event: MouseEvent) => {
      if (!outside(event)) return;
      event.stopPropagation(); event.preventDefault(); latest.current();
    };
    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("click", click, true);
    return () => { document.removeEventListener("pointerdown", pointerDown, true); document.removeEventListener("click", click, true); };
  }, [enabled, ref, anchor]);
}

const modalSurfaces = new Set<HTMLDialogElement>();

// Capture outside gestures before the workspace's dismissal listener. Native
// dialog backdrops do not receive clicks in a reserved scrollbar gutter.
export function useModalOutsideDismiss(ref: RefObject<HTMLDialogElement | null>, close: () => void, enabled = true) {
  const latest = useRef(close);
  useEffect(() => { latest.current = close; }, [close]);
  useEffect(() => {
    const dialog = ref.current;
    if (!enabled || !dialog) return;
    modalSurfaces.add(dialog);
    const focusedModal = () => document.activeElement?.closest("dialog:modal") ?? null;
    const latestModal = () => [...modalSurfaces].findLast(surface => surface.matches(":modal"));
    let pointerModal: Element | null = null;
    const outside = (event: MouseEvent, gestureModal: Element | null) => {
      const element = ref.current;
      if (!element?.matches(":modal")) return false;
      const target = event.target;
      const hitModal = target instanceof Element ? target.closest("dialog:modal") : null;
      const activeModal = hitModal ?? gestureModal ?? focusedModal() ?? latestModal();
      if (activeModal && activeModal !== element) return false;
      const rect = element.getBoundingClientRect();
      return !(target instanceof Node && element.contains(target)) || target === element &&
        (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
    };
    const pointerDown = (event: PointerEvent) => {
      // A click in the scrollbar gutter can blur the dialog before click fires.
      pointerModal = focusedModal() ?? latestModal() ?? null;
      if (outside(event, pointerModal)) event.stopPropagation();
    };
    const click = (event: MouseEvent) => {
      const dismiss = outside(event, pointerModal);
      pointerModal = null;
      if (!dismiss) return;
      event.stopPropagation(); event.preventDefault(); latest.current();
    };
    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("click", click, true);
    return () => {
      modalSurfaces.delete(dialog);
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("click", click, true);
    };
  }, [enabled, ref]);
}
