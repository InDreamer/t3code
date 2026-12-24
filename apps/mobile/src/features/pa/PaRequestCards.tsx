import {
  buildPaClarifyAnswers,
  paClarifyPrompt,
  paClarifyQuestion,
  paRequestDetail,
  paRequestTitle,
  type PaClarifyDrafts,
} from "@t3tools/client-runtime/pa/requests";
import {
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { PaPendingRequest } from "@t3tools/contracts";
import { Plural, T, useGT, Var } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ControlPill } from "../../components/ui/ControlPill";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import type { SecretTextInputHandle } from "../../components/ui/SecretTextInput.types";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { useMountedRef } from "../../lib/useMountedRef";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import type { PaSecretAnswer } from "./paBotChat";

function RequestCommand(props: { readonly command: string }) {
  const gt = useGT();
  return (
    <View className="flex-row items-start gap-2 rounded-lg border border-border-subtle bg-subtle px-3 py-2">
      <Text selectable className="min-w-0 flex-1 font-mono text-xs text-foreground">
        {props.command}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Copy command")}
        hitSlop={8}
        onPress={() => copyTextWithHaptic(props.command)}
      >
        <SymbolView name="doc.on.doc" size={13} tintColorClassName="accent-icon-subtle" />
      </Pressable>
    </View>
  );
}

function CardTitle(props: {
  readonly icon: "terminal" | "exclamationmark.shield";
  readonly title: string;
}) {
  return (
    <View className="flex-row items-center gap-2">
      <SymbolView name={props.icon} size={15} tintColorClassName="accent-warning" />
      <Text className="min-w-0 flex-1 text-sm font-t3-medium text-foreground">{props.title}</Text>
    </View>
  );
}

function RequestDetail(props: { readonly request: PaPendingRequest }) {
  const detail = paRequestDetail(props.request);
  return detail ? (
    <Text selectable className="text-xs text-foreground-muted">
      {detail}
    </Text>
  ) : null;
}

/**
 * A request card whose header and actions stay put while the middle scrolls, so a long command
 * or question never pushes the buttons out of reach.
 */
function PinnedCard(props: {
  readonly maxHeight: number;
  readonly header: ReactNode;
  readonly footer: ReactNode;
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      className="gap-2.5 overflow-hidden rounded-[20px] border border-border bg-card-alt p-4"
      style={{ maxHeight: props.maxHeight }}
    >
      {props.header}
      <ScrollView
        bounces={false}
        className="min-h-0"
        contentContainerClassName="gap-2.5 pb-1"
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        showsVerticalScrollIndicator
        style={{ flexShrink: 1 }}
      >
        {props.children}
      </ScrollView>
      {props.footer}
    </View>
  );
}

function QuestionMarkdown(props: { readonly markdown: string }) {
  const styles = useMarkdownPreviewStyles();
  return (
    <SelectableMarkdownText
      markdown={props.markdown}
      textStyle={styles.nativeTextStyle}
      onLinkPress={(href) => void tryOpenWebLink(href, "markdown-link")}
      preserveSoftBreaks
    />
  );
}

/** A command approval the running turn waits on. */
export function PaApprovalRequestCard(props: {
  readonly request: PaPendingRequest;
  readonly responding: boolean;
  readonly maxHeight: number;
  readonly onRespond: (decision: string) => void;
}) {
  const gt = useGT();
  const { request } = props;
  return (
    <PinnedCard
      testID="pa-approval-request"
      maxHeight={props.maxHeight}
      header={<CardTitle icon="terminal" title={request.title || gt("Approval required")} />}
      footer={
        <View className="flex-row flex-wrap justify-end gap-2">
          {(request.options ?? []).map((option, index) => (
            <Button
              key={option.id}
              size="compact"
              label={option.label}
              tone={option.intent === "deny" ? "secondary" : index === 0 ? "primary" : "secondary"}
              disabled={props.responding}
              onPress={() => props.onRespond(option.id)}
            />
          ))}
        </View>
      }
    >
      <RequestDetail request={request} />
      {request.command ? <RequestCommand command={request.command} /> : null}
    </PinnedCard>
  );
}

/**
 * The Bot's questions in place of the composer, laid out like Code's pending user input: an
 * option is a choice of its own and a typed answer replaces it, never both.
 */
export function PaClarifyRequestCard(props: {
  readonly request: PaPendingRequest;
  readonly responding: boolean;
  readonly canOperate: boolean;
  readonly drafts: PaClarifyDrafts;
  readonly maxHeight: number;
  readonly onDraftChange: (questionId: string, draft: PendingUserInputDraftAnswer) => void;
  readonly onSubmit: () => void;
  /** Present while the turn runs and can be interrupted. */
  readonly onStop?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const { request } = props;
  const questions = request.questions ?? [];
  const count = questions.length;
  const disabled = props.responding || !props.canOperate;
  const answers = buildPaClarifyAnswers(request, props.drafts);
  const title = paRequestTitle(request);
  const stop = props.onStop ? (
    <ControlPill
      accessibilityLabel={gt("Stop", { $context: "verb, stops the thread" })}
      icon="stop.fill"
      variant="danger"
      className="h-9 w-9"
      disabled={!props.canOperate}
      onPress={props.onStop}
    />
  ) : null;
  const eyebrow = (
    <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
      <T>User input needed</T>
    </Text>
  );

  if (collapsed) {
    return (
      <View
        testID="pa-clarify-request"
        className="flex-row items-center gap-2 rounded-full border border-border bg-card-alt py-1.5 pl-4 pr-1.5"
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt(
            "{count, plural, one {Expand user input, {count} question} other {Expand user input, {count} questions}}",
            { count },
          )}
          onPress={() => setCollapsed(false)}
          className="min-h-10 flex-1 flex-row items-center gap-2 active:opacity-70"
        >
          {eyebrow}
          <Text className="font-sans text-xs text-foreground-muted">
            <T>
              <Plural
                n={count}
                one={
                  <>
                    <Var>{count}</Var> question
                  </>
                }
                other={
                  <>
                    <Var>{count}</Var> questions
                  </>
                }
              />
            </T>
          </Text>
          <View className="flex-1" />
          <SymbolView
            name="chevron.up"
            size={12}
            tintColorClassName="accent-icon-subtle"
            type="monochrome"
          />
        </Pressable>
        {stop}
      </View>
    );
  }

  return (
    <PinnedCard
      testID="pa-clarify-request"
      maxHeight={props.maxHeight}
      header={
        <View className="flex-row items-start gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Collapse user input")}
            onPress={() => setCollapsed(true)}
            className="flex-1 flex-row items-start gap-2"
          >
            <View className="flex-1 gap-2.5">
              {eyebrow}
              <Text className="font-t3-bold text-lg text-foreground">
                {title ?? <T>Fill in the pending answers</T>}
              </Text>
            </View>
            <View className="h-8 w-8 items-center justify-center rounded-full bg-subtle-strong">
              <SymbolView
                name="chevron.down"
                size={13}
                tintColorClassName="accent-icon-subtle"
                type="monochrome"
              />
            </View>
          </Pressable>
          {stop}
        </View>
      }
      footer={
        <>
          <Button
            label={gt("Submit answers")}
            fullWidth
            tone={answers ? "primary" : "secondary"}
            disabled={disabled || answers === null}
            onPress={props.onSubmit}
          />
          {!props.canOperate ? (
            <Text className="font-sans text-xs text-foreground-tertiary">
              <T>This connection cannot submit answers.</T>
            </Text>
          ) : null}
        </>
      }
    >
      <RequestDetail request={request} />
      {questions.map((question, index) => {
        const shape = paClarifyQuestion(question);
        const draft = props.drafts[question.id];
        const options = question.options ?? [];
        return (
          <View key={question.id} className="gap-2 pt-1">
            <Text className="font-t3-bold text-xs uppercase tracking-[1px] text-foreground-muted">
              {gt("Question {number}", { number: index + 1 })}
            </Text>
            <QuestionMarkdown markdown={paClarifyPrompt(request, question)} />
            {options.length ? (
              <View className="gap-2">
                {options.map((option) => {
                  const selected = isPendingUserInputOptionSelected(shape, draft, option);
                  return (
                    <Pressable
                      key={option}
                      accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                      accessibilityLabel={option}
                      accessibilityState={{ checked: selected, disabled }}
                      disabled={disabled}
                      onPress={() =>
                        props.onDraftChange(
                          question.id,
                          togglePendingUserInputOptionSelection(shape, draft, option),
                        )
                      }
                      className={cn(
                        "min-h-12 w-full flex-row items-center gap-2.5 rounded-2xl border px-3.5 py-3",
                        selected ? "border-primary bg-primary/10" : "border-border bg-input",
                      )}
                    >
                      <SymbolView
                        name={
                          selected
                            ? question.multiSelect
                              ? "checkmark.circle.fill"
                              : "circle.inset.filled"
                            : "circle"
                        }
                        size={16}
                        tintColorClassName={selected ? "accent-primary" : "accent-icon-subtle"}
                      />
                      <Text
                        className={cn(
                          "min-w-0 flex-1 font-t3-bold text-sm",
                          selected ? "text-foreground" : "text-foreground-secondary",
                        )}
                      >
                        {option}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            <TextInput
              accessibilityLabel={gt("Custom answer")}
              placeholder={options.length ? gt("Or type a custom answer") : gt("Type your answer")}
              placeholderTextColorClassName="accent-foreground-muted"
              editable={!disabled}
              multiline
              maxLength={16000}
              value={draft?.customAnswer ?? ""}
              onChangeText={(value) =>
                props.onDraftChange(
                  question.id,
                  setPendingUserInputCustomAnswer(shape, draft, value),
                )
              }
              className="min-h-12 rounded-2xl border border-input-border bg-input px-3.5 py-3 text-sm text-foreground"
            />
          </View>
        );
      })}
    </PinnedCard>
  );
}

/**
 * A credential prompt. The typed values live only in this form: they are cleared before the
 * answer is sent and come back only if it fails. Nothing here logs or echoes them.
 */
export function PaSecretRequestCard(props: {
  readonly request: PaPendingRequest;
  readonly responding: boolean;
  readonly maxHeight: number;
  /** Resolves true once the engine took the answer. */
  readonly onAnswer: (answer: PaSecretAnswer) => Promise<boolean>;
}) {
  const gt = useGT();
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const mounted = useMountedRef();
  const inFlight = useRef(false);
  const fields = props.request.fields ?? [];
  const busy = props.responding || submitting;
  const inputRefs = useRef<Array<SecretTextInputHandle | null>>([]);
  const canSubmit = (answers: Readonly<Record<string, string>>) =>
    fields.length > 0 &&
    fields.every((field) => field.required !== true || (answers[field.id] ?? "").length > 0);
  const send = async (answer: PaSecretAnswer) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setValues({});
    const accepted = await props.onAnswer(answer).finally(() => {
      inFlight.current = false;
      if (mounted.current) setSubmitting(false);
    });
    if (mounted.current && !accepted && answer.type === "submit") setValues(answer.values);
  };
  const submit = (answers: Readonly<Record<string, string>>) => {
    if (canSubmit(answers) && !busy) void send({ type: "submit", values: answers });
  };
  return (
    <PinnedCard
      testID="pa-secret-request"
      maxHeight={props.maxHeight}
      header={
        <CardTitle
          icon="exclamationmark.shield"
          title={props.request.title || gt("The bot needs a credential")}
        />
      }
      footer={
        <>
          <View className="flex-row items-center gap-1.5">
            <SymbolView name="checkmark.circle" size={13} tintColorClassName="accent-icon-subtle" />
            <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
              {props.request.sideEffectNotice ??
                gt("Only this bot receives your answer. It stays out of the conversation.")}
            </Text>
          </View>
          <View className="flex-row justify-end gap-2">
            <Button
              size="compact"
              tone="text"
              label={gt("Skip")}
              disabled={busy}
              onPress={() => void send({ type: "skip" })}
            />
            <Button
              size="compact"
              label={gt("Submit")}
              disabled={busy || !canSubmit(values)}
              onPress={() => submit(values)}
            />
          </View>
        </>
      }
    >
      <RequestDetail request={props.request} />
      {props.request.command ? <RequestCommand command={props.request.command} /> : null}
      {fields.map((field, index) => (
        <View key={field.id} className="gap-1">
          {fields.length > 1 ? (
            <Text className="text-xs font-t3-medium text-foreground-muted">{field.label}</Text>
          ) : null}
          <SecretTextInput
            accessibilityLabel={field.label}
            placeholder={field.placeholder ?? field.label}
            value={values[field.id] ?? ""}
            secret={field.secret !== false}
            maxLength={16000}
            editable={!busy}
            returnKeyType={index < fields.length - 1 ? "next" : "done"}
            onChangeText={(value) => setValues((current) => ({ ...current, [field.id]: value }))}
            onMount={(handle) => {
              inputRefs.current[index] = handle;
            }}
            onSubmitEditing={(value) => {
              if (index === fields.length - 1) submit({ ...values, [field.id]: value });
              else inputRefs.current[index + 1]?.focus();
            }}
          />
        </View>
      ))}
    </PinnedCard>
  );
}

export function PaSecretRequestDenied() {
  return (
    <View className="rounded-2xl border border-border bg-card p-3.5">
      <Text className="text-sm text-foreground-muted">
        <T>
          You need permission to operate this chat and manage providers to answer this credential
          request.
        </T>
      </Text>
    </View>
  );
}
