import { describe, expect, it } from "vite-plus/test";

import { resolvePaComposerSendMode } from "./composer.ts";

const base = {
  running: true,
  draft: "also check the tests",
  isClientCommand: false,
  hasOpenRequests: false,
  canQueue: true,
  canSteer: true,
  followUpBehavior: "steer",
} as const;

describe("PA composer send mode", () => {
  it("sends or queues a ready attachment without a caption and blocks incomplete uploads", () => {
    const imageOnly = { ...base, draft: "", hasAttachments: true };
    expect(resolvePaComposerSendMode(imageOnly)).toBe("queue");
    expect(resolvePaComposerSendMode({ ...imageOnly, running: false })).toBe("send");
    expect(resolvePaComposerSendMode({ ...imageOnly, attachmentsBlocked: true })).toBe("blocked");
    expect(resolvePaComposerSendMode({ ...imageOnly, draft: "/stop", isClientCommand: true })).toBe(
      "queue",
    );
  });

  it("follows the follow-up setting and its alternate while a turn runs", () => {
    const queueFirst = { ...base, followUpBehavior: "queue" } as const;
    expect(resolvePaComposerSendMode(base)).toBe("steer");
    expect(resolvePaComposerSendMode({ ...base, alternateModifier: true })).toBe("queue");
    expect(resolvePaComposerSendMode(queueFirst)).toBe("queue");
    expect(resolvePaComposerSendMode({ ...queueFirst, alternateModifier: true })).toBe("steer");
    expect(resolvePaComposerSendMode({ ...base, running: false })).toBe("send");
  });

  it("sends commands instead of steering or queueing them", () => {
    expect(resolvePaComposerSendMode({ ...base, draft: "/stop", isClientCommand: true })).toBe(
      "send",
    );
    expect(resolvePaComposerSendMode({ ...base, draft: "  /usage" })).toBe("send");
  });

  it("falls back to what the engine supports and takes nothing while the turn waits on an answer", () => {
    expect(resolvePaComposerSendMode({ ...base, canSteer: false })).toBe("queue");
    expect(resolvePaComposerSendMode({ ...base, canQueue: false, followUpBehavior: "queue" })).toBe(
      "steer",
    );
    expect(resolvePaComposerSendMode({ ...base, canQueue: false, canSteer: false })).toBe(
      "blocked",
    );
    expect(resolvePaComposerSendMode({ ...base, canQueue: false, draft: "/usage" })).toBe(
      "blocked",
    );
    expect(resolvePaComposerSendMode({ ...base, hasOpenRequests: true })).toBe("blocked");
  });
});
