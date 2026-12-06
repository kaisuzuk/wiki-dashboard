/** 作業記録を画面のどこからでも始める・終える（子セッションを作る・閉じるとき）。右サイドバーはファイルの変更通知で読み直す。 */
import { api, ConflictError } from "./api";
import { baseTitle, dailyPath, hhmm, newDaily, relatedLink, running, startEntry, stopEntry, ymd, type StopInput } from "./worklog";

const TEMPLATE = "_templates/daily.md";

export async function changeToday(change: (text: string) => string): Promise<boolean> {
  const path = dailyPath(new Date());
  for (let i = 0; i < 3; i++) {
    let cur = await api.readOrNull(path);
    const base = cur?.hash ?? null;
    if (!cur) {
      const tpl = await api.readOrNull(TEMPLATE).catch(() => null);
      cur = { path, text: newDaily(tpl?.text ?? null, ymd(new Date())), hash: "", mtime: 0 };
    }
    const text = change(cur.text);
    if (text === cur.text && base !== null) return true;
    try {
      await api.write(path, text, base);
      return true;
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
    }
  }
  return false;
}

/** 作業を記録し始める（記録中の作業は同じ時刻で終える） */
export function startWork(title: string, related: string | null): Promise<boolean> {
  const path = dailyPath(new Date());
  return changeToday((t) => startEntry(t, hhmm(new Date()), { title, meeting: false, related: related ? relatedLink(path, related) : null }));
}

/** 記録中の作業がこの作業名なら終える（中断なら作業名に「（中断）」を付ける） */
export function stopWork(title: string, input: StopInput): Promise<boolean> {
  return changeToday((t) => {
    const cur = running(t);
    return cur && baseTitle(cur.title) === baseTitle(title.replace(/\s+/g, " ").trim()) ? stopEntry(t, hhmm(new Date()), input) : t;
  });
}
