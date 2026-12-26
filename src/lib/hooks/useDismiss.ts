"use client";

import { useEffect, type RefObject } from "react";

/** 開いている一覧を、Escape、欄外のクリック、欄外へのフォーカス移動で閉じる。 */
export function useDismiss(
  containerRef: RefObject<HTMLElement | null>,
  isOpen: boolean,
  onDismiss: () => void
): void {
  useEffect(() => {
    if (!isOpen) return;

    function handleOutside(event: Event) {
      if (!containerRef.current?.contains(event.target as Node)) onDismiss();
    }
    function handleKeyDown(event: KeyboardEvent) {
      // 日本語の変換を取り消す Escape では閉じない。
      if (event.key === "Escape" && !event.isComposing) onDismiss();
    }

    document.addEventListener("pointerdown", handleOutside);
    document.addEventListener("focusin", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handleOutside);
      document.removeEventListener("focusin", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [containerRef, isOpen, onDismiss]);
}
