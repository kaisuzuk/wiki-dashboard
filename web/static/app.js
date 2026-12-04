const status = document.getElementById("status");

try {
  const res = await fetch("/api/health");
  const data = await res.json();
  status.textContent = `接続OK（v${data.version}／Wiki ${data.wikiConfigured ? "指定あり" : "未指定"}）`;
  status.className = "ok";
} catch (e) {
  status.textContent = `接続できない：${e}`;
  status.className = "ng";
}
