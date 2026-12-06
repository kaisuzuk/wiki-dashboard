import { describe, expect, it } from "vitest";
import { previewUrl } from "./BrowserPane";

const dashboard = new URL("http://localhost:8765/");

describe("ブラウザペインのURL", () => {
  it("ローカルで動く別のアプリを開ける", () => {
    expect(previewUrl("localhost:5173/slides", dashboard)).toBe("http://localhost:5173/slides");
    expect(previewUrl("https://127.0.0.1:3000/", dashboard)).toBe("https://127.0.0.1:3000/");
  });

  it("外部サイト、認証情報つきURL、ダッシュボード自身を除く", () => {
    for (const url of ["https://example.com", "file:///tmp/x", "http://localhost.example.com:3000",
      "http://name:secret@localhost:3000", "http://localhost:8765/", "http://127.0.0.1:8765/api/home"]) {
      expect(previewUrl(url, dashboard)).toBeNull();
    }
  });
});
