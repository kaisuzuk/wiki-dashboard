import { useEffect, useMemo, useState } from "preact/hooks";
import { api, lintApi, type LintIssue } from "./api";
import { events } from "./events";
import { addDays, DAYS, nextUp, readItems, triage, type HomeFile, type Item } from "./home";
import { baseTitle, dailyPath, relatedPaths, running, ymd } from "./worklog";

const WATCH = /^(1_daily|2_projects|3_tasks|4_incidents|5_notes)\//;

/** ホームの材料（タスク・案件・Daily・形式の検査）を読み、ファイルが変わったら読み直す。ホームと右サイドバーの次の一手で使う */
export function useHomeData() {
  const [files, setFiles] = useState<HomeFile[] | null>(null);
  const [lint, setLint] = useState<LintIssue[]>([]);
  const [error, setError] = useState(false);
  const [today, setToday] = useState(() => ymd(new Date()));

  useEffect(() => {
    let timer: number | undefined;
    const load = () => (
      lintApi.all().then(setLint, () => undefined),
      api.home(addDays(ymd(new Date()), -DAYS.dailyLookback)).then(
        (r) => (setFiles(r.files), setError(false), setToday(ymd(new Date()))),
        () => setError(true),
      ));
    load();
    const off = events.on((ev) => {
      if (ev.type === "files" && ev.changes.some((c) => WATCH.test(c.path))) {
        clearTimeout(timer);
        timer = window.setTimeout(load, 300);
      }
    });
    const tick = setInterval(() => setToday(ymd(new Date())), 60_000);
    return () => (off(), clearTimeout(timer), clearInterval(tick));
  }, []);

  const items = useMemo(() => (files ? readItems(files, today) : []), [files, today]);
  const t = useMemo(() => triage(items, today), [items, today]);
  // 記録中の作業（次の一手には出さない）
  const rec = useMemo(() => {
    const path = dailyPath(new Date(`${today}T12:00:00`));
    const f = files?.find((x) => x.path === path);
    const b = f ? running(f.text) : null;
    return b ? { title: baseTitle(b.title), related: relatedPaths(b.related, path) } : null;
  }, [files, today]);
  const next = useMemo(() => {
    const skip = (i: Item) => !!rec && (rec.title === i.title || rec.related.includes(i.path));
    return nextUp(t.today, today, skip);
  }, [t, today, rec]);
  return { files, lint, error, today, items, t, next };
}
