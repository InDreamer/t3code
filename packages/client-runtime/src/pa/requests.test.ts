import type { PaPendingRequest } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  buildPaClarifyAnswers,
  paApprovalChoices,
  paClarifyPrompt,
  paRequestDetail,
  paRequestTitle,
} from "./requests.ts";

const clarify = (patch: Partial<PaPendingRequest> = {}): PaPendingRequest => ({
  requestId: "r",
  kind: "clarify",
  title: "Question",
  detail: "Which colour?",
  questions: [{ id: "q", prompt: "Which colour?", options: ["Red", "Blue"] }],
  ...patch,
});

it("shows a request's detail only when it adds to the title, command and questions", () => {
  expect(paRequestDetail(clarify())).toBeNull();
  expect(paRequestDetail(clarify({ detail: "  which   COLOUR? " }))).toBeNull();
  expect(paRequestDetail(clarify({ detail: "Pick for the logo" }))).toBe("Pick for the logo");
  const approval: PaPendingRequest = {
    requestId: "a",
    kind: "approval",
    title: "Run command",
    detail: "rm -rf build",
    command: "rm -rf build",
  };
  expect(paRequestDetail(approval)).toBeNull();
  expect(paRequestDetail({ ...approval, detail: "Run command" })).toBeNull();
  expect(paRequestDetail({ ...approval, detail: "Cleans the build" })).toBe("Cleans the build");
  expect(
    paClarifyPrompt(clarify({ questions: [{ id: "q", prompt: " " }] }), { id: "q", prompt: "" }),
  ).toBe("Which colour?");
});

it("keeps a chosen option apart from a typed answer, which overrides it", () => {
  const request = clarify({
    questions: [
      { id: "q", prompt: "Which colour?", options: ["Red", "Blue"] },
      { id: "m", prompt: "Which sizes?", options: ["S", "M"], multiSelect: true },
    ],
  });
  expect(buildPaClarifyAnswers(request, {})).toBeNull();
  expect(
    buildPaClarifyAnswers(request, {
      q: { selectedOptionValues: ["Blue"] },
      m: { selectedOptionValues: ["S", "M"] },
    }),
  ).toEqual({ q: "Blue", m: ["S", "M"] });
  expect(
    buildPaClarifyAnswers(request, {
      q: { selectedOptionValues: ["Blue"], customAnswer: "Green" },
      m: {},
    }),
  ).toEqual({ q: "Green", m: [] });
});

it("drops a title that only repeats the question shown below it", () => {
  expect(paRequestTitle(clarify())).toBe("Question");
  expect(paRequestTitle(clarify({ title: " which colour? " }))).toBeNull();
  expect(paRequestTitle(clarify({ title: "" }))).toBeNull();
});

it("submits an already answered batch without replaying stale local drafts", () => {
  expect(
    buildPaClarifyAnswers(clarify({ questions: [] }), { q: { selectedOptionValues: [] } }),
  ).toEqual({});
});

it("leads with one decline and one accept and leaves wider approvals secondary", () => {
  const choices = paApprovalChoices({
    requestId: "a",
    kind: "approval",
    title: "Run command",
    detail: "",
    options: [
      { id: "once", label: "Allow once", intent: "allow" },
      { id: "always", label: "Always allow", intent: "allow" },
      { id: "deny", label: "Deny", intent: "deny" },
    ],
  });
  expect(choices.map(({ id, role }) => [id, role])).toEqual([
    ["once", "accept"],
    ["always", "more"],
    ["deny", "decline"],
  ]);
});
