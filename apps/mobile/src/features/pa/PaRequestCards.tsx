import {
  paApprovalChoices,
  paPendingUserInput,
  paRequestDetail,
  buildPaClarifyAnswers,
  type PaClarifyDrafts,
} from "@t3tools/client-runtime/pa/requests";
import {
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentId, PaPendingRequest } from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useLayoutEffect, useRef, useState } from "react";
import { Keyboard, Platform, View } from "react-native";
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { useMountedRef } from "../../lib/useMountedRef";
import { ApprovalCard, ApprovalDetail } from "../threads/PendingApprovalCard";
import { PendingUserInputCard } from "../threads/PendingUserInputCard";
import { USER_INPUT_TOGGLE_TIMING } from "../threads/pendingUserInputLayout";
import { SecretRequestFields, SecretRequestFrame } from "../threads/SecretRequestForm";
import type { PaSecretAnswer } from "./paBotChat";

const ANSWER_MAX_LENGTH = 16_000;

/** A Bot's approval in Code's approval card, as tall as the room above the composer allows. */
export function PaApprovalRequestCard(props: {
  readonly request: PaPendingRequest;
  readonly responding: boolean;
  readonly canOperate: boolean;
  readonly maxHeight: DerivedValue<number>;
  readonly onRespond: (decision: string) => void;
}) {
  const gt = useGT();
  const { request, maxHeight } = props;
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: maxHeight.value, flexGrow: 0 }));
  const detail = paRequestDetail(request);
  const text = request.command ?? detail;
  return (
    <Animated.ScrollView
      style={heightStyle}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      <ApprovalCard
        title={request.title || gt("Command")}
        detail={text ? <ApprovalDetail text={text} /> : null}
        reason={request.command ? detail : null}
        choices={paApprovalChoices(request)}
        disabled={props.responding}
        canOperateThread={props.canOperate}
        onChoose={props.onRespond}
      />
    </Animated.ScrollView>
  );
}

/** A Bot's questions in Code's question card, with the same collapse and floating-control motion. */
export function PaClarifyRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly request: PaPendingRequest;
  readonly responding: boolean;
  readonly canOperate: boolean;
  readonly drafts: PaClarifyDrafts;
  readonly maxHeight: DerivedValue<number>;
  /** Where this card's parent starts below the floating controls' anchor. */
  readonly topInset: number;
  /** How far the open iOS card rises above that anchor. */
  readonly lift: SharedValue<number>;
  /** Room the open iOS card covers beyond its own layout; 0 while collapsed. */
  readonly onCoverageChange: (coverage: number) => void;
  readonly onInputFocusChange: (focused: boolean) => void;
  readonly onDraftChange: (questionId: string, draft: PendingUserInputDraftAnswer) => void;
  readonly onSubmit: () => void;
  /** Present while the turn runs and can be interrupted. */
  readonly onStop?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { request, drafts, lift, topInset, onCoverageChange } = props;
  const pending = paPendingUserInput(request, (number) => gt("Question {number}", { number }));
  const [motion, setMotion] = useState<"fresh" | "collapsed" | "expanded">("fresh");
  const collapsed = motion === "collapsed";
  const cardCoverage = useSharedValue(0);
  const cardTop = useSharedValue(0);
  // A new request starts expanded at once; only a toggle animates.
  const cardProgress = useDerivedValue<number>(
    () =>
      motion === "fresh" ? 1 : withTiming(motion === "collapsed" ? 0 : 1, USER_INPUT_TOGGLE_TIMING),
    [motion],
  );
  // On Android the card's own layout already includes its height.
  const overlaps = Platform.OS === "ios";
  useAnimatedReaction(
    () =>
      overlaps
        ? Math.max(0, cardProgress.value * cardCoverage.value - cardTop.value - topInset)
        : 0,
    (value) => {
      lift.set(value);
    },
    [overlaps, topInset],
  );
  useAnimatedReaction(
    () => (overlaps && !collapsed ? cardCoverage.value : 0),
    (value, previous) => {
      if (value !== previous) runOnJS(onCoverageChange)(value);
    },
    [overlaps, collapsed, onCoverageChange],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an answered question gives its room and the floating controls' lift back when it unmounts
  useLayoutEffect(
    () => () => {
      lift.set(0);
      onCoverageChange(0);
    },
    [lift, onCoverageChange],
  );
  return (
    <PendingUserInputCard
      environmentId={props.environmentId}
      threadId={null}
      workspaceRoot={null}
      answerMaxLength={ANSWER_MAX_LENGTH}
      canOperateThread={props.canOperate}
      pendingUserInput={pending}
      maxHeight={props.maxHeight}
      collapsed={collapsed}
      onToggleCollapsed={() => {
        if (!collapsed) Keyboard.dismiss();
        setMotion(collapsed ? "expanded" : "collapsed");
      }}
      {...(props.onStop ? { onStopThread: props.onStop } : {})}
      cardProgress={cardProgress}
      cardCoverage={cardCoverage}
      onLayout={(event) => cardTop.set(event.nativeEvent.layout.y)}
      onInputFocusChange={props.onInputFocusChange}
      drafts={{ ...drafts }}
      answers={buildPaClarifyAnswers(request, drafts)}
      respondingUserInputId={props.responding ? pending.requestId : null}
      onSelectOption={(_requestId, question, value) =>
        props.onDraftChange(
          question.id,
          togglePendingUserInputOptionSelection(question, drafts[question.id], value),
        )
      }
      onChangeCustomAnswer={(_requestId, questionId, customAnswer) => {
        const question = pending.questions.find((item) => item.id === questionId);
        if (!question) return;
        props.onDraftChange(
          questionId,
          setPendingUserInputCustomAnswer(question, drafts[questionId], customAnswer),
        );
      }}
      onSubmit={async () => props.onSubmit()}
      onDismiss={async () => undefined}
    />
  );
}

/**
 * A credential prompt in Code's secret request card. The typed values live only here: they are
 * cleared before the answer is sent and come back only if it fails. Nothing logs or echoes them.
 */
export function PaSecretRequestCard(props: {
  readonly request: PaPendingRequest;
  readonly responding: boolean;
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
  const labelled = fields.length > 1;
  const title = props.request.title || gt("The bot needs a credential");
  return (
    <SecretRequestFrame
      title={title}
      reason={paRequestDetail(props.request)}
      submitLabel={gt("Submit")}
      canSubmit={canSubmit(values)}
      submitting={busy}
      note={
        props.request.sideEffectNotice ??
        gt("Only this bot receives your answer. It stays out of the conversation.")
      }
      onSubmit={() => submit(values)}
      onDecline={() => void send({ type: "skip" })}
    >
      {props.request.command ? <ApprovalDetail text={props.request.command} /> : null}
      <SecretRequestFields
        title={title}
        labelled={labelled}
        inputs={fields.map((field) => ({
          key: field.id,
          label: field.label,
          placeholder: field.placeholder ?? field.label,
          secret: field.secret !== false,
        }))}
        values={values}
        disabled={busy}
        maxLength={ANSWER_MAX_LENGTH}
        onChange={setValues}
        onSubmit={submit}
      />
    </SecretRequestFrame>
  );
}

export function PaSecretRequestDenied() {
  return (
    <View className="mb-3 rounded-[20px] border border-border bg-card-alt p-4">
      <Text className="text-sm text-foreground-muted">
        <T>
          You need permission to operate this chat and manage providers to answer this credential
          request.
        </T>
      </Text>
    </View>
  );
}
