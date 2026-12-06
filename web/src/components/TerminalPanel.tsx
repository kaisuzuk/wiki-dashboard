import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { termApi, type TermState } from "../api";

/** 見えているターミナルに入力を移す合図 */
export const TERM_FOCUS = "wikidash:term-focus";

const THEME = {
    background: "#0f1a30",
    foreground: "#e4e9f2",
    cursor: "#f0b44c",
    selectionBackground: "#3a4f7a",
    black: "#1b2540",
    brightBlack: "#5f6b7e",
};

type Props = {
    open: boolean;
    height: number;
    active: string | null;
    /** 子セッションでは、そのセッションのターミナルだけを出す。なければ Wiki のターミナル（子セッション以外） */
    only?: string[];
    onActive: (id: string) => void;
    onHeight: (h: number) => void;
    onClose: () => void;
    /** ターミナルの右に並べるもの（AI の作業） */
    side?: ComponentChildren;
};

/** 下部パネル：設定ファイルで決めたコマンド（Claude Code・Copilot CLI など）のターミナルをタブで切り替える */
export function TerminalPanel({
    open,
    height,
    active,
    only,
    onActive,
    onHeight,
    onClose,
    side,
}: Props) {
    const [items, setItems] = useState<TermState[]>([]);
    const [opened, setOpened] = useState<string[]>([]); // 一度でも開いたタブ（つないだままにする）
    const [confirm, setConfirm] = useState(false);
    const handles = useRef(new Map<string, TermHandle>());

    const onlyKey = only?.join(",") ?? "";
    useEffect(() => {
        termApi.list().then(setItems, () => undefined);
    }, [onlyKey]);

    const shown = items.filter((t) =>
        only ? only.includes(t.id) : !t.id.startsWith("s-"),
    );
    const current = shown.find((t) => t.id === active) ?? shown[0];
    useEffect(() => {
        if (open && current && !opened.includes(current.id))
            setOpened((o) => [...o, current.id]);
    }, [open, current?.id]);
    useEffect(() => setConfirm(false), [current?.id]);
    useEffect(() => {
        if (!confirm) return;
        const t = setTimeout(() => setConfirm(false), 4000);
        return () => clearTimeout(t);
    }, [confirm]);

    const onState = (st: TermState) =>
        setItems((list) => list.map((t) => (t.id === st.id ? st : t)));

    const drag = (e: PointerEvent) => {
        e.preventDefault();
        const startY = e.clientY;
        const startH = height;
        const move = (ev: PointerEvent) =>
            onHeight(
                Math.round(
                    Math.max(
                        140,
                        Math.min(
                            window.innerHeight - 200,
                            startH + startY - ev.clientY,
                        ),
                    ),
                ),
            );
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    };

    const restart = () => {
        if (!current) return;
        if (current.running && !confirm) return setConfirm(true);
        setConfirm(false);
        handles.current
            .get(current.id)
            ?.send(current.running ? "restart" : "start");
    };

    return (
        <section
            class="term-panel"
            style={{
                height: `${height}px`,
                display: open ? undefined : "none",
            }}
        >
            <div
                class="term-grip"
                onPointerDown={drag}
                title="ドラッグで高さを変える"
            />
            <div class="term-main">
                <header class="term-head">
                    <nav class="term-tabs">
                        {shown.map((t) => (
                            <button
                                key={t.id}
                                class={`term-tab${t.id === current?.id ? " on" : ""}`}
                                onClick={() => onActive(t.id)}
                            >
                                <span class={`term-dot ${dot(t)}`} />
                                {t.name}
                            </button>
                        ))}
                    </nav>
                    <span class="fill" />
                    {current && (
                        <span class="term-status">{statusText(current)}</span>
                    )}
                    {current?.available && (
                        <button
                            class={`term-btn${confirm ? " warn" : ""}`}
                            onClick={restart}
                        >
                            {current.running
                                ? confirm
                                    ? "もう一度押すと終了して起動し直す"
                                    : "起動し直す"
                                : "起動する"}
                        </button>
                    )}
                    <button class="term-btn" onClick={onClose} title="Ctrl+`">
                        閉じる
                    </button>
                </header>
                <div class="term-body">
                    {items.map((t) =>
                        opened.includes(t.id) ? (
                            <TermView
                                key={t.id}
                                state={t}
                                visible={open && t.id === current?.id}
                                onState={onState}
                                register={(h) =>
                                    h
                                        ? handles.current.set(t.id, h)
                                        : handles.current.delete(t.id)
                                }
                                onStart={() =>
                                    handles.current.get(t.id)?.send("start")
                                }
                            />
                        ) : null,
                    )}
                    {items.length === 0 && (
                        <p class="term-note">
                            ターミナルの設定を読み込めない。サーバーにつながっているか確かめる。
                        </p>
                    )}
                </div>
            </div>
            {side}
        </section>
    );
}

function dot(t: TermState) {
    if (!t.available) return "missing";
    return t.running ? "run" : "stop";
}

function statusText(t: TermState) {
    if (!t.available) return `${t.command} が見つからない`;
    if (t.running) return "動作中";
    if (t.error) return `起動できない（${t.error}）`;
    if (t.started) return `終了（コード ${t.exitCode ?? "不明"}）`;
    return "未起動";
}

type TermHandle = { send: (t: "start" | "restart") => void };

type ViewProps = {
    state: TermState;
    visible: boolean;
    onState: (s: TermState) => void;
    register: (h: TermHandle | null) => void;
    onStart: () => void;
};

function TermView({ state, visible, onState, register, onStart }: ViewProps) {
    const box = useRef<HTMLDivElement>(null);
    const fitRef = useRef<() => void>(() => undefined);
    const [online, setOnline] = useState(true);

    useEffect(() => {
        const term = new Terminal({
            fontFamily:
                '"Cascadia Mono", Menlo, Consolas, "BIZ UDGothic", "MS Gothic", monospace',
            fontSize: 13,
            lineHeight: 1.15,
            cursorBlink: true,
            scrollback: 5000,
            theme: THEME,
            macOptionIsMeta: true,
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(box.current!);
        import("@xterm/addon-webgl")
            .then(({ WebglAddon }) => {
                const gl = new WebglAddon();
                gl.onContextLoss(() => gl.dispose());
                term.loadAddon(gl);
            })
            .catch(() => undefined); // WebGL が使えなければ標準の描画のまま
        term.attachCustomKeyEventHandler((e) => !(e.ctrlKey && e.key === "`")); // パネルの開閉に使う

        let ws: WebSocket | null = null;
        let closed = false;
        let retry = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const send = (msg: object) =>
            ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

        const connect = () => {
            const sock = new WebSocket(
                termApi.url(state.id, term.cols, term.rows),
            );
            sock.binaryType = "arraybuffer";
            ws = sock;
            sock.onopen = () => {
                retry = 0;
                setOnline(true);
                term.reset(); // サーバーがこれまでの出力を送り直す
            };
            sock.onmessage = (ev) => {
                if (typeof ev.data === "string") {
                    const m = JSON.parse(ev.data);
                    if (m.t === "state") {
                        const { t: _t, ...st } = m;
                        onState(st as TermState);
                    }
                } else {
                    term.write(new Uint8Array(ev.data));
                }
            };
            sock.onclose = () => {
                if (closed) return;
                setOnline(false);
                timer = setTimeout(connect, Math.min(5000, 500 * 2 ** retry++)); // サーバーの再起動を待ってつなぎ直す
            };
        };

        const doFit = () => {
            if (!box.current || box.current.offsetWidth === 0) return;
            const { cols, rows } = term;
            fit.fit();
            if (term.cols !== cols || term.rows !== rows)
                send({ t: "resize", cols: term.cols, rows: term.rows });
        };
        fitRef.current = () => {
            doFit();
            term.focus();
        };
        doFit();
        connect();
        const dataSub = term.onData((d) => send({ t: "in", d }));
        const ro = new ResizeObserver(() => doFit());
        ro.observe(box.current!);
        register({
            send: (t) => send({ t, cols: term.cols, rows: term.rows }),
        });

        return () => {
            closed = true;
            clearTimeout(timer);
            register(null);
            ro.disconnect();
            dataSub.dispose();
            ws?.close();
            term.dispose();
        };
    }, [state.id]);

    useEffect(() => {
        if (!visible) return;
        requestAnimationFrame(() => fitRef.current());
        // ほかの画面の「〇〇と話す」から、見えているターミナルに入力を移す
        const focus = () => requestAnimationFrame(() => fitRef.current());
        window.addEventListener(TERM_FOCUS, focus);
        return () => window.removeEventListener(TERM_FOCUS, focus);
    }, [visible]);

    const exited = state.available && !state.running && state.started;
    return (
        <div
            class="term-view"
            style={{ display: visible ? undefined : "none" }}
        >
            <div class="term-xterm" ref={box} />
            {!state.available && (
                <div class="term-note">
                    <p>
                        <code>{state.command}</code>{" "}
                        が見つからない。インストールするか、設定ファイル（
                        <code>~/.config/wikidash/config.toml</code>
                        ）にフルパスを書いてサーバーを起動し直す。
                    </p>
                    <pre>{`[[terminal]]\nname = "${state.name}"\ncommand = ["/フルパス/${state.command}"]`}</pre>
                </div>
            )}
            {exited && (
                <div class="term-exit">
                    {state.error
                        ? `起動できない（${state.error}）`
                        : `終了した（コード ${state.exitCode ?? "不明"}）`}
                    <button class="term-btn primary" onClick={onStart}>
                        起動する
                    </button>
                </div>
            )}
            {!online && (
                <div class="term-exit">サーバーにつなぎ直しています…</div>
            )}
        </div>
    );
}
