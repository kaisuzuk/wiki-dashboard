import { useEffect } from "preact/hooks";
import { revealInDom } from "../domFind";
import { onReveal, takeReveal } from "../search";

/** 読むだけの表示で、全文検索の結果から開いたときにその行へ移る（ready は本文を出したら true） */
export function useReveal(path: string, root: { current: HTMLElement | null }, ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    const go = () => {
      const r = takeReveal(path);
      if (r && root.current) requestAnimationFrame(() => root.current && revealInDom(root.current, r.line, r.text));
    };
    go();
    return onReveal(go);
  }, [path, ready]);
}
