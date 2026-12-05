import { externalWrite, readText, editOnOneDrive, resolveOneDrive } from "./mock";

import "../src/main";

const DAILY = "1_daily/2026-W49/2026-12-04.md";
const MEMO = "5_notes/設計メモ.md";
let count = 0;

const actions: [string, () => void][] = [
  [
    "AI が今日の Daily に追記する",
    () => {
      count += 1;
      const block = `\n### 13:${String(10 + count).padStart(2, "0")}〜14:00 AI が書いた作業 ${count}\n\n- 関連: なし\n- 進捗: 子セッションの結果を反映\n- 残課題: 未記入\n`;
      externalWrite(DAILY, readText(DAILY).replace("\n## 下書き（M365 Copilot日報）", `${block}\n## 下書き（M365 Copilot日報）`));
    },
  ],
  [
    "AI が設計メモの最後に1行足す（編集中に試す）",
    () => externalWrite(MEMO, `${readText(MEMO).trimEnd()}\n\nAI が追記した行 ${++count}\n`),
  ],
  [
    "AI が設計メモの見出しを書き換える（同じブロックを編集中に試す）",
    () => externalWrite(MEMO, readText(MEMO).replace(/^## 画面構成.*$/m, `## 画面構成（AI が変更 ${++count}）`)),
  ],
  ["AI が 5_notes にノートを作る", () => externalWrite(`5_notes/AIのメモ${++count}.md`, `# AIのメモ ${count}\n\n子セッションが作成したノート。\n`)],
  ["OneDrive 側を直接編集する（写すのを止める例）", () => editOnOneDrive("5_notes/設計メモ.md")],
  ["OneDrive 側の状態を元に戻す", () => resolveOneDrive()],
];

function panel() {
  const el = document.createElement("div");
  el.className = "demo-panel";
  el.innerHTML = `<div class="demo-title">デモ操作 <button class="demo-hide" title="たたむ">–</button></div><p class="demo-note">サーバーの代わりにブラウザ内のサンプル Wiki を使う。OneDrive への写しは最後の変更の5秒後。</p>`;
  for (const [label, fn] of actions) {
    const b = document.createElement("button");
    b.className = "demo-btn";
    b.textContent = label;
    b.onclick = fn;
    el.appendChild(b);
  }
  el.querySelector(".demo-hide")!.addEventListener("click", () => el.classList.toggle("folded"));
  document.body.appendChild(el);
}

const style = document.createElement("style");
style.textContent = `
.demo-panel{position:fixed;left:56px;bottom:36px;width:300px;background:#fff;border:2px solid #2f5bd3;border-radius:10px;padding:10px 12px;box-shadow:0 8px 24px rgba(20,33,61,.2);z-index:10;display:flex;flex-direction:column;gap:6px;font-size:13px}
.demo-panel.folded>:not(.demo-title){display:none}
.demo-title{font-weight:700;color:#2f5bd3;display:flex;justify-content:space-between}
.demo-note{margin:0;color:#5f6b7e;font-size:12px}
.demo-btn{text-align:left;padding:6px 8px;border-radius:6px;background:#eef1f6}
.demo-btn:hover{background:#dce7ff}`;
document.head.appendChild(style);

panel();
