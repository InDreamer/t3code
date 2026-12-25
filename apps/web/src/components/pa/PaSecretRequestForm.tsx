import type { PaPendingRequest } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";

import { paRequestDetail } from "@t3tools/client-runtime/pa/requests";

import { ApprovalText } from "../chat/ApprovalText";
import { SecretRequestField } from "../chat/SecretRequestField";
import { Button } from "../ui/button";

export type PaSecretAnswer =
  | { readonly type: "submit"; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "skip" };

/**
 * A credential prompt (sudo, an API key, a vault unlock, code or login), drawn like Code's secret
 * request card. The typed values live
 * only in this form: they are cleared before the answer is sent and come back only if it fails.
 */
export function PaSecretRequestForm({
  req,
  responding,
  onAnswer,
}: {
  readonly req: PaPendingRequest;
  readonly responding: boolean;
  /** Resolves `true` once the engine took the answer. */
  readonly onAnswer: (answer: PaSecretAnswer) => Promise<boolean>;
}) {
  const gt = useGT();
  const formId = useId();
  const noticeId = useId();
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  // Enter and a click can both submit before a render.
  const inFlight = useRef(false);
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending credential reply can outlive its form
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const fields = req.fields ?? [];
  const busy = responding || submitting;
  const canSubmit =
    fields.length > 0 &&
    fields.every((field) => field.required !== true || (values[field.id] ?? "").length > 0);

  const send = async (answer: PaSecretAnswer) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    // A password field that leaves the page with text in it can prompt to save a login.
    setValues({});
    const accepted = await onAnswer(answer).finally(() => {
      inFlight.current = false;
      if (mounted.current) setSubmitting(false);
    });
    if (mounted.current && !accepted && answer.type === "submit") setValues(answer.values);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || busy) return;
    void send({ type: "submit", values });
  };

  const inputId = (index: number) => `${formId}-${index}`;
  const single = fields.length === 1;

  const detail = paRequestDetail(req);

  const title = req.title || gt("The bot needs a credential");
  const inputs = fields.map((field, index) => (
    <SecretRequestField
      maxLength={16000}
      key={field.id}
      id={inputId(index)}
      input={{
        key: field.id,
        label: field.label,
        placeholder: field.placeholder ?? "",
        secret: field.secret !== false,
      }}
      // A single input is labelled by the card title.
      label={single ? undefined : field.label}
      value={values[field.id] ?? ""}
      disabled={busy}
      invalid={false}
      describedBy={noticeId}
      onChange={(value) => setValues((current) => ({ ...current, [field.id]: value }))}
    />
  ));
  const submitButton = (
    <Button type="submit" disabled={busy || !canSubmit}>
      <T context="verb, submits answers">Submit</T>
    </Button>
  );

  return (
    <form
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
      data-pa-request="secret"
      onSubmit={onSubmit}
      autoComplete="off"
    >
      <div className="flex min-w-0 flex-col gap-1">
        {single ? (
          <label htmlFor={inputId(0)} className="text-sm font-medium text-foreground">
            {title}
          </label>
        ) : (
          <p className="text-sm font-medium text-foreground">{title}</p>
        )}
        {detail ? (
          <p className="text-sm whitespace-pre-wrap wrap-anywhere text-muted-foreground">
            {detail}
          </p>
        ) : null}
        {req.command ? <ApprovalText text={req.command} /> : null}
      </div>
      {single ? (
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">{inputs}</div>
          {submitButton}
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-2.5">{inputs}</div>
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p
          id={noticeId}
          className="flex min-w-0 grow basis-52 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
          {req.sideEffectNotice ??
            gt("Only this bot receives your answer. It stays out of the conversation.")}
        </p>
        <div className="ms-auto flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void send({ type: "skip" })}
          >
            <T>Decline</T>
          </Button>
          {single ? null : submitButton}
        </div>
      </div>
    </form>
  );
}
