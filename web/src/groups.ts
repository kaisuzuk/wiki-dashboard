/**
 * エディターグループ（VSCode と同じ形の左右の分割）。
 * 左（0）はいつもあり、決まったタブ（Wiki はホーム、子セッションは概要）を持つ。右（1）は分割したときだけある。
 * どちらのグループも自分のタブの段を持ち、選んでいる側（focus）にノートを開く。
 */
export type Group = 0 | 1;

export type Groups = {
  /** 左のタブと、そこで表示しているもの（決まったタブのときは home） */
  tabs: string[];
  active: string;
  /** 右のタブ（分割していなければ undefined） */
  tabs2?: string[];
  active2?: string;
  /** 選んでいるグループ */
  focus?: Group;
};

export const isSplit = (v: Groups) => !!v.tabs2?.length;
export const focusOf = (v: Groups): Group => (isSplit(v) && v.focus === 1 ? 1 : 0);
export const tabsOf = (v: Groups, g: Group) => (g === 1 ? (v.tabs2 ?? []) : v.tabs);
export const activeOf = (v: Groups, g: Group) => (g === 1 ? (v.active2 ?? "") : v.active);
/** 選んでいるグループで表示しているもの */
export const focusedActive = (v: Groups) => activeOf(v, focusOf(v));

function put<V extends Groups>(v: V, g: Group, tabs: string[], active: string): V {
  return g === 1 ? { ...v, tabs2: tabs, active2: active } : { ...v, tabs, active };
}

/** 右が空になったら分割を解く */
function settle<V extends Groups>(v: V): V {
  if (v.tabs2 !== undefined && v.tabs2.length === 0) {
    const { tabs2: _t, active2: _a, ...rest } = v;
    return { ...rest, focus: 0 } as V;
  }
  return v;
}

/** タブを外したあとに表示するもの：外したタブの位置の隣（左のグループで残りがなければ決まったタブ） */
function after(tabs: string[], removedAt: number, fallback: string) {
  return tabs[Math.min(removedAt, tabs.length - 1)] ?? fallback;
}

export function focusGroup<V extends Groups>(v: V, g: Group): V {
  if (g === 1 && !isSplit(v)) return v;
  return v.focus === g ? v : { ...v, focus: g };
}

/** グループのタブを表示する（ないタブなら足す） */
export function show<V extends Groups>(v: V, g: Group, id: string, home: string): V {
  const tabs = tabsOf(v, g);
  const next = g === 0 && id === home ? tabs : tabs.includes(id) ? tabs : [...tabs, id];
  return { ...put(v, g, next, id), focus: g };
}

/** 選んでいるグループに開く */
export function open<V extends Groups>(v: V, id: string, home: string): V {
  return show(v, focusOf(v), id, home);
}

/** match に当てはまるタブがあれば id に置き換えてそこで表示し、なければ選んでいるグループに開く */
export function replaceOrOpen<V extends Groups>(v: V, id: string, match: (tab: string) => boolean, home: string): V {
  for (const g of (isSplit(v) ? [focusOf(v), (1 - focusOf(v)) as Group] : [0 as Group])) {
    const tabs = tabsOf(v, g);
    const same = tabs.find(match);
    if (same !== undefined) return show(put(v, g, tabs.map((t) => (t === same ? id : t)), activeOf(v, g)), g, id, home);
  }
  return open(v, id, home);
}

/**
 * グループのタブを閉じる。右の最後のタブを閉じると分割を解き、
 * 分割中に左の最後のタブ（決まったタブを除く）を閉じると、右のタブを左に移して1つに戻す。
 */
export function close<V extends Groups>(v: V, g: Group, id: string, home: string): V {
  const tabs = tabsOf(v, g);
  const i = tabs.indexOf(id);
  if (i < 0) return v;
  const rest = tabs.filter((t) => t !== id);
  const active = activeOf(v, g) === id ? after(rest, i, g === 0 ? home : "") : activeOf(v, g);
  if (g === 0 && rest.length === 0 && isSplit(v)) {
    const { tabs2: _t, active2: _a, ...others } = v;
    return { ...others, tabs: v.tabs2!, active: v.active2!, focus: 0 } as V;
  }
  return settle({ ...put(v, g, rest, active), focus: g === 1 && rest.length === 0 ? 0 : v.focus });
}

/** どのグループからも閉じる（確認が済んだ比較タブなど） */
export function closeEverywhere<V extends Groups>(v: V, id: string, home: string): V {
  let next = close(v, 1, id, home);
  next = close(next, 0, id, home);
  return next;
}

/** タブの名前を付け替える（ファイルの名前を変えたとき）。付け替えた先が同じグループに重なれば1つにする */
export function renameTabs<V extends Groups>(v: V, fn: (tab: string) => string): V {
  const map = (tabs: string[]) => [...new Set(tabs.map(fn))];
  let next = put(v, 0, map(v.tabs), fn(v.active));
  if (v.tabs2) next = put(next, 1, map(v.tabs2), fn(v.active2 ?? ""));
  return next;
}

/** 当てはまるタブをどのグループからも閉じる（ファイルを消したとき） */
export function closeWhere<V extends Groups>(v: V, match: (tab: string) => boolean, home: string): V {
  let next = v;
  for (const t of [...v.tabs, ...(v.tabs2 ?? [])].filter((t) => t !== home && match(t))) next = closeEverywhere(next, t, home);
  return next;
}

/**
 * タブを動かす。同じグループなら並べ替え、別のグループならそちらへ移す（右がなければ分割する）。
 * index はタブの段のどこに入れるか（省略すると最後）。
 */
export function move<V extends Groups>(v: V, id: string, from: Group, to: Group, home: string, index?: number): V {
  if (from === 0 && id === home) return v;
  const src = tabsOf(v, from);
  if (!src.includes(id)) return v;
  if (from === to) {
    const without = src.filter((t) => t !== id);
    const at = index === undefined ? without.length : Math.max(0, Math.min(index - (src.indexOf(id) < index ? 1 : 0), without.length));
    return { ...put(v, to, [...without.slice(0, at), id, ...without.slice(at)], id), focus: to };
  }
  const i = src.indexOf(id);
  const rest = src.filter((t) => t !== id);
  let next = put(v, from, rest, activeOf(v, from) === id ? after(rest, i, from === 0 ? home : "") : activeOf(v, from));
  const dst = tabsOf(next, to).filter((t) => t !== id);
  const at = index === undefined ? dst.length : Math.max(0, Math.min(index, dst.length));
  next = { ...put(next, to, [...dst.slice(0, at), id, ...dst.slice(at)], id), focus: to };
  // 右の最後のタブを左へ移したら分割を解く
  return settle(next);
}

/** 今のタブを隣のグループにも開く（分割していなければ右に分割する）。決まったタブは分割しない */
export function splitActive<V extends Groups>(v: V, home: string): V {
  const g = focusOf(v);
  const id = activeOf(v, g);
  if (!id || (g === 0 && id === home)) return v;
  const other: Group = isSplit(v) ? ((1 - g) as Group) : 1;
  return show(v, other, id, home);
}

/** 前の形（右に1つだけ表示する secondary）を読む */
export function migrate<V extends Groups & { secondary?: string }>(v: V): V {
  if (!("secondary" in v)) return v;
  const { secondary, ...rest } = v;
  if (!secondary) return rest as V;
  return { ...rest, tabs: v.tabs.filter((t) => t !== secondary), tabs2: [secondary], active2: secondary, focus: 0 } as V;
}

/** グループのタブの並び（左は決まったタブが先頭） */
export const orderOf = (v: Groups, g: Group, home: string) => (g === 0 ? [home, ...v.tabs.filter((t) => t !== home)] : tabsOf(v, g));

/** 選んでいるグループで、隣のタブ（dir：1 で右、-1 で左。端からは反対の端へ） */
export function cycle<V extends Groups>(v: V, dir: 1 | -1, home: string): V {
  const g = focusOf(v);
  const list = orderOf(v, g, home);
  if (list.length < 2) return v;
  const i = list.indexOf(activeOf(v, g));
  return show(v, g, list[(i + dir + list.length) % list.length], home);
}

/** 選んでいるグループの n 番目（1 から）のタブ。範囲を越えたら最後のタブ */
export function nth<V extends Groups>(v: V, n: number, home: string): V {
  const g = focusOf(v);
  const list = orderOf(v, g, home);
  if (!list.length) return v;
  return show(v, g, list[Math.min(n, list.length) - 1], home);
}

/** 今のタブを同じグループの中で左右に1つずらす（決まったタブより左へは動かさない） */
export function shift<V extends Groups>(v: V, dir: 1 | -1, home: string): V {
  const g = focusOf(v);
  const id = activeOf(v, g);
  const tabs = tabsOf(v, g);
  const i = tabs.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= tabs.length) return v;
  const next = [...tabs];
  [next[i], next[j]] = [next[j], next[i]];
  return put(v, g, next, id);
}

/** 今のタブを右（dir 1）か左（-1）のグループへ移す。右がなければ分割する */
export function toSide<V extends Groups>(v: V, dir: 1 | -1, home: string): V {
  const g = focusOf(v);
  const to: Group = dir === 1 ? 1 : 0;
  const id = activeOf(v, g);
  if (g === to || !id || (g === 0 && id === home)) return v;
  return move(v, id, g, to, home);
}

/** 選んでいるグループのタブをすべて閉じる（右なら分割を解き、分割中の左なら右のタブを左に移す） */
export function closeAll<V extends Groups>(v: V, home: string): V {
  const { tabs2, active2, ...rest } = v;
  if (!isSplit(v)) return { ...v, tabs: [], active: home };
  if (focusOf(v) === 1) return { ...rest, focus: 0 } as V;
  return { ...rest, tabs: tabs2!, active: active2!, focus: 0 } as V;
}
