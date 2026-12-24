import type { PaPendingRequest } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { KeyRoundIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";

import { paRequestDetail } from "@t3tools/client-runtime/pa/requests";

import { cn } from "~/lib/utils";
import { SecretRequestField } from "../chat/SecretRequestField";
import { Button } from "../ui/button";
import {
  PA_REQUEST_BODY,
  PA_REQUEST_CARD,
  PA_REQUEST_FOOTER,
  PaRequestCommand,
} from "./PaRequestPanel";

export type PaSecretAnswer =
  | { readonly type: "submit"; readonly values: Readonly<Record<string, string>> }
  | { readonly type: "skip" };

/**
 * A credential prompt (sudo, an API key, a vault unlock, code or login). The typed values live
 * only in this form: they are cleared before the answer is sent and come back only if it fails.
 */
export function PaSecretRequestForm({
  req,
  responding,
  className,
  onAnswer,
}: {
  readonly req: PaPendingRequest;
  readonly responding: boolean;
  readonly className?: string;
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

  return (
    <form
      className={cn(PA_REQUEST_CARD, className)}
      data-pa-request="secret"
      onSubmit={onSubmit}
      autoComplete="off"
    >
      <div className="flex shrink-0 items-center gap-2 px-3.5 pt-3 pb-2 text-sm font-medium text-foreground">
        <KeyRoundIcon className="size-4 shrink-0 text-warning" />
        {single ? (
          <label htmlFor={inputId(0)} className="min-w-0 break-words">
            {req.title || gt("The bot needs a credential")}
          </label>
        ) : (
          <span className="min-w-0 break-words">
            {req.title || gt("The bot needs a credential")}
          </span>
        )}
      </div>

      <div className={PA_REQUEST_BODY}>
        {detail ? (
          <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
            {detail}
          </p>
        ) : null}

        {req.command ? <PaRequestCommand command={req.command} /> : null}

        <div className="flex min-w-0 flex-col gap-2">
          {fields.map((field, index) => (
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
          ))}
        </div>
      </div>

      <div className={cn(PA_REQUEST_FOOTER, "justify-between")}>
        <p
          id={noticeId}
          className="flex min-w-0 grow basis-52 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">
            {req.sideEffectNotice ??
              gt("Only this bot receives your answer. It stays out of the conversation.")}
          </span>
        </p>
        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void send({ type: "skip" })}
          >
            <T>Skip</T>
          </Button>
          <Button type="submit" size="xs" disabled={busy || !canSubmit}>
            <T>Submit</T>
          </Button>
        </div>
      </div>
    </form>
  );
}
