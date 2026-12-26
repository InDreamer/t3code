// @effect-diagnostics globalTimers:off - This DOM code runs in a browser or WebView without an Effect runtime.
import type { RemoteScreenEvent, RemoteScreenInput, RemoteScreenSource } from "@t3tools/contracts";

import { REMOTE_SCREEN_CLIPBOARD_MAX_LENGTH } from "@t3tools/contracts/remote-screen-frame";

import type { DeviceHubAccess } from "../device/hubAccess.ts";
import { createRemoteScreenPainter } from "./painter.ts";
import {
  createRemoteScreenStream,
  type RemoteScreenEnd,
  type RemoteScreenStream,
} from "./stream.ts";
import { type RemoteScreenTouchMode, TouchGestures } from "./touchGestures.ts";
import { supportsRemoteScreenVideo } from "./videoDecoder.ts";
import {
  clampView,
  FIT_VIEW,
  followPointer,
  keepPictureSize,
  pictureOrigin,
  pictureSize,
  pinchView,
  type Point,
  type Size,
  toFraction,
  type View,
} from "./view.ts";

export type RemoteScreenModifier = "alt" | "control" | "meta" | "shift";
const MODIFIER_BITS: Record<RemoteScreenModifier, number> = {
  alt: 1,
  control: 2,
  meta: 4,
  shift: 8,
};

export interface RemoteScreenKey {
  /** DOM `KeyboardEvent.code` and `KeyboardEvent.key`. */
  readonly code: string;
  readonly key: string;
  readonly modifiers?: ReadonlyArray<RemoteScreenModifier>;
}

export interface RemoteScreenViewerOptions {
  readonly container: HTMLElement;
  readonly labels: { readonly screen: string; readonly keyboard: string };
  readonly touchMode: RemoteScreenTouchMode;
  /** `live` once a picture is on screen; `connecting` keeps the last picture up, but stale. */
  readonly onStatus: (status: "connecting" | "live") => void;
  readonly onEvent: (event: RemoteScreenEvent) => void;
  readonly onEnd: (reason: RemoteScreenEnd) => void;
  /** Asked before every new connection; null means "not now", and it is asked again. */
  readonly getAccess: () => Promise<DeviceHubAccess | null>;
  /** Modifiers armed for the next key or click. */
  readonly onModifiers?: (modifiers: ReadonlyArray<RemoteScreenModifier>) => void;
  readonly onHeld?: () => void;
  /** Someone copied text on the Mac. */
  readonly onClipboard?: (text: string) => void;
}

export interface RemoteScreenViewer {
  readonly setSource: (source: RemoteScreenSource) => void;
  readonly setTouchMode: (mode: RemoteScreenTouchMode) => void;
  readonly pressKey: (key: RemoteScreenKey) => void;
  /** Puts `text` on the Mac's clipboard and presses ⌘V there. */
  readonly paste: (text: string) => void;
  readonly toggleModifier: (modifier: RemoteScreenModifier) => void;
  readonly fit: () => void;
  readonly focusKeyboard: () => void;
  readonly blurKeyboard: () => void;
  readonly stop: () => void;
}

// A sentinel makes Backspace fire input; Gboard's keydown supplies only keyCode 229.
const SENTINEL = "\u200b";
const MULTI_CLICK_MS = 500;
const MULTI_CLICK_PX = 4;
const WHEEL_LINE_PX = 16;
const TRACKPAD_GAIN = 1.5;
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 10_000;
const MIN_PICTURE_WIDTH = 1280;

type PointerInput = Extract<RemoteScreenInput, { type: "pointer" }>;
type WheelInput = Extract<RemoteScreenInput, { type: "wheel" }>;

const buttonOf = (button: number): PointerInput["button"] | null =>
  button === 0 ? "left" : button === 1 ? "middle" : button === 2 ? "right" : null;

const isPaste = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) &&
  !event.altKey &&
  !event.shiftKey &&
  event.key.toLowerCase() === "v";

/** Shows a Mac's screen in `container` and turns input there into the Mac's own. */
export function createRemoteScreenViewer(options: RemoteScreenViewerOptions): RemoteScreenViewer {
  const { container } = options;
  // Fingers also land on the bars around the picture, most of an upright phone.
  const surface = document.createElement("div");
  Object.assign(surface.style, {
    position: "absolute",
    inset: "0",
    touchAction: "none",
    userSelect: "none",
    webkitUserSelect: "none",
    webkitTouchCallout: "none",
  });
  const canvas = document.createElement("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", options.labels.screen);
  Object.assign(canvas.style, {
    position: "absolute",
    left: "0",
    top: "0",
    transformOrigin: "0 0",
  });
  surface.append(canvas);
  // Focus must not scroll the page, and 16px keeps iOS from zooming in on it.
  const input = document.createElement("textarea");
  input.setAttribute("aria-label", options.labels.keyboard);
  input.setAttribute("autocorrect", "off");
  input.autocapitalize = "off";
  input.autocomplete = "off";
  input.spellcheck = false;
  Object.assign(input.style, {
    position: "absolute",
    left: "0",
    top: "0",
    width: "1px",
    height: "1px",
    padding: "0",
    border: "0",
    opacity: "0",
    resize: "none",
    fontSize: "16px",
    pointerEvents: "none",
  });
  container.append(surface, input);

  let stopped = false;
  let live = false;
  let stream: RemoteScreenStream | null = null;
  let source: RemoteScreenSource | null = null;
  /** What the user picked, asked for again after a reconnect. */
  let picked: RemoteScreenSource | null = null;
  /** The Mac's own size of what is shown, in points. */
  let screen: Size | null = null;
  let box: Size = { width: container.clientWidth, height: container.clientHeight };
  let view: View = FIT_VIEW;
  /** Where trackpad gestures act. */
  let pointer: Point = { x: 0.5, y: 0.5 };
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Only the latest attempt may connect: the page can hide and show while access loads. */
  let attempt = 0;
  /** The server ended it for a reason only the user can change. */
  let ended = false;
  let video = false;
  let videoSupported = false;

  const setLive = (next: boolean) => {
    if (live === next) return;
    live = next;
    options.onStatus(next ? "live" : "connecting");
  };

  // MARK: Picture

  const picture = (): Size | null =>
    canvas.width > 0 && canvas.height > 0 && live
      ? { width: canvas.width, height: canvas.height }
      : null;

  const layout = () => {
    if (canvas.width === 0 || box.width === 0 || box.height === 0) return;
    const drawn = { width: canvas.width, height: canvas.height };
    view = clampView(box, drawn, view);
    const size = pictureSize(box, drawn, view.zoom);
    const origin = pictureOrigin(box, drawn, view);
    canvas.style.transform = `translate3d(${origin.x}px, ${origin.y}px, 0) scale(${size.width / drawn.width})`;
  };

  const painter = createRemoteScreenPainter(canvas, {
    onResize: layout,
    onDrawn: (sequence) => {
      failures = 0;
      setLive(true);
      stream?.drawn(sequence);
    },
    onVideoFailed: () => useVideo(false),
  });

  const useVideo = (next: boolean) => {
    video = next;
    stream?.send({ type: "codec", codec: next ? "h264" : "jpeg" });
  };

  const touchScreen = matchMedia("(pointer: coarse)").matches;
  const resizeObserver = new ResizeObserver(() => {
    const previous = box;
    box = { width: container.clientWidth, height: container.clientHeight };
    // Only a software keyboard changes the height alone. Sideways it leaves a strip, where the
    // whole picture would be too small to read: keep its size, and show what is typed into.
    if (touchScreen && canvas.width > 0 && previous.width === box.width) {
      view = keepPictureSize(
        previous,
        box,
        { width: canvas.width, height: canvas.height },
        view,
        pointer,
      );
    }
    layout();
  });
  resizeObserver.observe(container);

  // MARK: Connection

  const send = (message: RemoteScreenInput) => (live ? (stream?.send(message) ?? false) : false);

  const disconnect = () => {
    attempt++;
    releaseInput();
    stream?.stop();
    stream = null;
    painter.disconnected();
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    setLive(false);
  };

  const retrySoon = () => {
    const delay = Math.min(RETRY_MIN_MS * 2 ** failures++, RETRY_MAX_MS);
    retryTimer = setTimeout(connect, delay);
  };

  const connect = () => {
    disconnect();
    if (stopped || document.hidden) return;
    const current = attempt;
    void options.getAccess().then((access) => {
      if (current !== attempt) return;
      if (access === null) retrySoon();
      else open(access);
    });
  };

  const open = (access: DeviceHubAccess) => {
    const pixels = Math.max(box.width, box.height) * (window.devicePixelRatio || 1);
    const next = createRemoteScreenStream(
      { access, maxWidth: Math.max(MIN_PICTURE_WIDTH, pixels) },
      {
        onFrame: painter.paint,
        onEvent: (event) => {
          if (event.type === "clipboard") {
            copiedThere = true;
            if (event.text !== null) {
              sharedText = event.text;
              options.onClipboard?.(event.text);
            }
          }
          if (event.type === "source") {
            const changed = source?.id !== event.id || source.kind !== event.kind;
            source = { kind: event.kind, id: event.id };
            screen = { width: event.width, height: event.height };
            if (changed) view = FIT_VIEW;
          }
          options.onEvent(event);
        },
        onConnectedChange: (connected) => {
          if (!connected) {
            painter.disconnected();
            releaseInput();
            setLive(false);
            return;
          }
          if (video) next.send({ type: "codec", codec: "h264" });
          if (picked !== null) next.send({ type: "source", source: picked });
        },
        onFrozen: () => {
          video = false;
        },
        onEnd: (reason) => {
          ended = true;
          disconnect();
          options.onEnd(reason);
        },
        onUnauthorized: () => {
          disconnect();
          retrySoon();
        },
      },
    );
    stream = next;
  };

  // Nobody watches a hidden page, so the Mac stops capturing until it shows again.
  const onVisibility = () => {
    if (document.hidden) disconnect();
    else if (!ended) {
      // iOS takes the decoder from an app in the background, which says nothing about H.264 here.
      video = videoSupported;
      connect();
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  // MARK: Pointer

  let armed = 0;
  const armedModifiers = () =>
    (Object.keys(MODIFIER_BITS) as RemoteScreenModifier[]).filter(
      (modifier) => (armed & MODIFIER_BITS[modifier]) !== 0,
    );
  const disarm = () => {
    if (armed === 0) return;
    armed = 0;
    options.onModifiers?.([]);
  };
  const modifiersOf = (event: {
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly shiftKey: boolean;
  }) =>
    armed |
    (event.altKey ? 1 : 0) |
    (event.ctrlKey ? 2 : 0) |
    (event.metaKey ? 4 : 0) |
    (event.shiftKey ? 8 : 0);

  let pendingMove: PointerInput | null = null;
  let pendingWheel: WheelInput | null = null;
  let flushRequest: number | null = null;
  const flush = () => {
    if (flushRequest !== null) cancelAnimationFrame(flushRequest);
    flushRequest = null;
    if (pendingMove !== null) send(pendingMove);
    if (pendingWheel !== null) send(pendingWheel);
    pendingMove = pendingWheel = null;
  };
  const flushSoon = () => {
    flushRequest ??= requestAnimationFrame(flush);
  };

  const localPoint = (event: { readonly clientX: number; readonly clientY: number }): Point => {
    const rect = container.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const fraction = (at: Point, outside: "ignore" | "nearest") => {
    const drawn = picture();
    return drawn === null ? null : toFraction(box, drawn, view, at, outside);
  };

  const point = (
    action: PointerInput["action"],
    at: Point,
    button: PointerInput["button"] = "left",
    clicks = 1,
    modifiers = armed,
  ) => {
    const message: PointerInput = { type: "pointer", action, ...at, button, clicks, modifiers };
    pointer = at;
    if (action === "move") {
      pendingMove = message;
      flushSoon();
      return;
    }
    flush();
    send(message);
  };

  const scroll = (at: Point, deltaX: number, deltaY: number, modifiers = armed) => {
    pendingWheel = {
      type: "wheel",
      ...at,
      deltaX: (pendingWheel?.deltaX ?? 0) + deltaX,
      deltaY: (pendingWheel?.deltaY ?? 0) + deltaY,
      modifiers,
    };
    flushSoon();
  };

  /** Points of the Mac's screen per CSS pixel of the picture. */
  const pointsPerPixel = () => {
    const drawn = picture();
    if (drawn === null || screen === null) return 1;
    return screen.width / pictureSize(box, drawn, view.zoom).width;
  };

  const mouse = {
    buttons: 0,
    clicks: 1,
    last: null as { button: string; time: number; x: number; y: number } | null,
  };
  const onMouseDown = (event: PointerEvent, bit: number, button: PointerInput["button"]) => {
    const at = fraction(localPoint(event), mouse.buttons === 0 ? "ignore" : "nearest");
    if (at === null) return;
    const last = mouse.last;
    const again =
      last?.button === button &&
      event.timeStamp - last.time < MULTI_CLICK_MS &&
      Math.hypot(event.clientX - last.x, event.clientY - last.y) < MULTI_CLICK_PX;
    mouse.clicks = again ? (mouse.clicks % 3) + 1 : 1;
    mouse.last = { button, time: event.timeStamp, x: event.clientX, y: event.clientY };
    mouse.buttons |= bit;
    point("down", at, button, mouse.clicks, modifiersOf(event));
    disarm();
  };
  /** Extra buttons pressed or released while one is held arrive as moves. */
  const syncMouseButtons = (event: PointerEvent, buttons: number) => {
    for (const [bit, button] of [
      [1, "left"],
      [2, "right"],
      [4, "middle"],
    ] as const) {
      const held = (mouse.buttons & bit) !== 0;
      if (held === ((buttons & bit) !== 0)) continue;
      if (!held) onMouseDown(event, bit, button);
      else {
        mouse.buttons &= ~bit;
        const at = fraction(localPoint(event), "nearest");
        if (at) point("up", at, button, mouse.clicks, modifiersOf(event));
      }
    }
  };

  const dragging = { start: null as Point | null };
  const gestures = new TouchGestures(options.touchMode, {
    click: (at, button, count) => {
      const target = touchMode === "trackpad" ? pointer : fraction(at, "ignore");
      if (target === null) return;
      point("down", target, button, count);
      point("up", target, button, count);
      disarm();
    },
    drag: (phase, at, dx, dy) => {
      if (phase === "start") {
        dragging.start = touchMode === "trackpad" ? pointer : fraction(at, "ignore");
        if (dragging.start) point("down", dragging.start);
        return;
      }
      if (dragging.start === null) return;
      if (phase === "move") {
        if (touchMode === "trackpad") movePointer(dx, dy);
        else point("move", fraction(at, "nearest") ?? pointer);
        return;
      }
      dragging.start = null;
      point("up", pointer);
      disarm();
    },
    movePointer: (dx, dy) => movePointer(dx, dy),
    scroll: (at, dx, dy) => {
      const target = touchMode === "trackpad" ? pointer : fraction(at, "ignore");
      const scale = pointsPerPixel();
      if (target) scroll(target, -dx * scale, -dy * scale);
    },
    pinch: (focal, factor, dx, dy) => {
      const drawn = picture();
      if (drawn === null) return;
      view = pinchView(box, drawn, view, { focal, factor, dx, dy });
      layout();
    },
    held: () => options.onHeld?.(),
  });
  let touchMode = options.touchMode;
  const movePointer = (dx: number, dy: number) => {
    const drawn = picture();
    if (drawn === null) return;
    const size = pictureSize(box, drawn, view.zoom);
    const clamp = (value: number) => Math.min(Math.max(value, 0), 1);
    point("move", {
      x: clamp(pointer.x + (dx * TRACKPAD_GAIN) / size.width),
      y: clamp(pointer.y + (dy * TRACKPAD_GAIN) / size.height),
    });
    view = followPointer(box, drawn, view, pointer);
    layout();
  };

  const onPointerDown = (event: PointerEvent) => {
    event.preventDefault();
    surface.setPointerCapture(event.pointerId);
    if (event.pointerType === "touch") {
      gestures.down(event.pointerId, localPoint(event), event.timeStamp);
      return;
    }
    input.focus({ preventScroll: true });
    const button = buttonOf(event.button);
    if (button !== null) onMouseDown(event, event.buttons & 7, button);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      gestures.move(event.pointerId, localPoint(event));
      return;
    }
    syncMouseButtons(event, mouse.buttons === 0 ? 0 : event.buttons);
    const at = fraction(localPoint(event), mouse.buttons === 0 ? "ignore" : "nearest");
    if (at) point("move", at, "left", 1, modifiersOf(event));
  };
  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === "touch") gestures.up(event.pointerId, event.timeStamp);
    else syncMouseButtons(event, event.buttons);
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (event.pointerType === "touch") gestures.cancel();
    else syncMouseButtons(event, 0);
  };
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const drawn = picture();
    if (drawn === null) return;
    // A trackpad pinch arrives as a wheel with Control held.
    if (event.ctrlKey) {
      view = pinchView(box, drawn, view, {
        focal: localPoint(event),
        factor: Math.exp(-event.deltaY / 100),
        dx: 0,
        dy: 0,
      });
      layout();
      return;
    }
    const at = fraction(localPoint(event), "ignore");
    if (at === null) return;
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? WHEEL_LINE_PX
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? box.height
          : 1;
    scroll(at, event.deltaX * unit, event.deltaY * unit, modifiersOf(event));
  };

  // MARK: Keyboard

  const heldKeys = new Map<string, string>();
  let keyHandled = false;
  const key = (action: "down" | "up", code: string, name: string, modifiers: number) =>
    send({ type: "key", action, code, key: name, modifiers });
  const releaseKeys = () => {
    for (const [code, name] of heldKeys) key("up", code, name, 0);
    heldKeys.clear();
  };
  const typeText = (text: string) => {
    if (text.length === 0) return;
    // Armed Command plus "c" typed on a phone is the shortcut, not a letter.
    if (armed !== 0 && [...text].length === 1) {
      pressKey({
        code: "",
        key: (armed & MODIFIER_BITS.shift) === 0 ? text : text.toUpperCase(),
      });
      return;
    }
    for (let start = 0; start < text.length; start += 10_000) {
      send({ type: "text", text: text.slice(start, start + 10_000) });
    }
  };
  const resetInput = () => {
    input.value = SENTINEL;
    input.setSelectionRange(SENTINEL.length, SENTINEL.length);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    keyHandled = false;
    if (event.isComposing || event.keyCode === 229 || event.key === "Unidentified") return;
    // Pasting starts with this device's clipboard, which only the browser's own paste may read.
    if (isPaste(event)) return;
    // Browsers send no keyup for keys released while Command is down.
    if (event.key === "Meta") releaseKeys();
    if (["Meta", "Control", "Alt", "Shift", "Dead", "Process"].includes(event.key)) return;
    event.preventDefault();
    // The page's own shortcuts listen further out.
    event.stopPropagation();
    keyHandled = true;
    // An edit in the same task is that key again; a later one is dictation or an emoji picker.
    setTimeout(() => (keyHandled = false));
    const modifiers = modifiersOf(event);
    if ((modifiers & (MODIFIER_BITS.control | MODIFIER_BITS.meta)) === 0) {
      heldKeys.set(event.code, event.key);
    }
    key("down", event.code, event.key, modifiers);
    disarm();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    const name = heldKeys.get(event.code);
    if (name === undefined) return;
    heldKeys.delete(event.code);
    key("up", event.code, name, modifiersOf(event));
  };
  const onInput = (event: Event) => {
    if (event instanceof InputEvent && event.isComposing) return;
    // Some Android keyboards edit the field even when keydown was prevented.
    const inputType = event instanceof InputEvent ? event.inputType : "";
    if (keyHandled) keyHandled = false;
    else if (inputType === "deleteContentBackward")
      pressKey({ code: "Backspace", key: "Backspace" });
    else typeText(input.value.replace(SENTINEL, ""));
    resetInput();
  };
  const onCompositionEnd = (event: CompositionEvent) => {
    typeText(event.data.replace(SENTINEL, ""));
    resetInput();
  };
  const pressKey = (pressed: RemoteScreenKey) => {
    const modifiers = (pressed.modifiers ?? []).reduce(
      (bits, modifier) => bits | MODIFIER_BITS[modifier],
      armed,
    );
    key("down", pressed.code, pressed.key, modifiers);
    key("up", pressed.code, pressed.key, modifiers);
    disarm();
  };

  // The newest copy wins, wherever it was made. The Mac's own may be richer than text.
  let copiedThere = false;
  let sharedText: string | null = null;
  const paste = (text: string) => {
    if (text.length > REMOTE_SCREEN_CLIPBOARD_MAX_LENGTH) return;
    if (text.length > 0 && send({ type: "clipboard", text })) {
      sharedText = text;
      copiedThere = false;
    }
    pressKey({ code: "KeyV", key: "v", modifiers: ["meta"] });
  };
  const onPaste = (event: ClipboardEvent) => {
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain") ?? "";
    paste(copiedThere || text === sharedText ? "" : text);
  };
  // Whoever leaves may copy something elsewhere and come back with it.
  const onLeave = () => {
    copiedThere = false;
  };

  const releaseInput = () => {
    gestures.cancel();
    pendingMove = pendingWheel = null;
    flush();
    if (mouse.buttons !== 0) {
      for (const [bit, button] of [
        [1, "left"],
        [2, "right"],
        [4, "middle"],
      ] as const) {
        if ((mouse.buttons & bit) !== 0) point("up", pointer, button);
      }
      mouse.buttons = 0;
    }
    releaseKeys();
    disarm();
  };

  const preventDefault = (event: Event) => event.preventDefault();
  surface.addEventListener("pointerdown", onPointerDown);
  surface.addEventListener("pointermove", onPointerMove);
  surface.addEventListener("pointerup", onPointerUp);
  surface.addEventListener("pointercancel", onPointerCancel);
  surface.addEventListener("wheel", onWheel, { passive: false });
  surface.addEventListener("mousedown", preventDefault);
  surface.addEventListener("contextmenu", preventDefault);
  input.addEventListener("keydown", onKeyDown);
  input.addEventListener("keyup", onKeyUp);
  input.addEventListener("input", onInput);
  input.addEventListener("compositionend", onCompositionEnd);
  input.addEventListener("focus", resetInput);
  input.addEventListener("blur", releaseKeys);
  // Copying the field would put its sentinel on this device's clipboard.
  input.addEventListener("copy", preventDefault);
  input.addEventListener("cut", preventDefault);
  input.addEventListener("paste", onPaste);
  window.addEventListener("blur", onLeave);
  resetInput();
  options.onStatus("connecting");
  connect();
  void supportsRemoteScreenVideo().then((supported) => {
    videoSupported = supported;
    if (supported && !stopped) useVideo(true);
  });

  return {
    setSource: (next) => {
      picked = next;
      send({ type: "source", source: next });
    },
    setTouchMode: (mode) => {
      touchMode = mode;
      gestures.setMode(mode);
    },
    pressKey,
    paste,
    toggleModifier: (modifier) => {
      armed ^= MODIFIER_BITS[modifier];
      options.onModifiers?.(armedModifiers());
    },
    fit: () => {
      view = FIT_VIEW;
      layout();
    },
    focusKeyboard: () => input.focus({ preventScroll: true }),
    blurKeyboard: () => input.blur(),
    stop: () => {
      stopped = true;
      disconnect();
      painter.stop();
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onLeave);
      surface.remove();
      input.remove();
    },
  };
}
