import type { EnvironmentId } from "@t3tools/contracts";
import type { ComponentProps } from "react";
import { Platform, View } from "react-native";
import { FadeIn, ReduceMotion } from "react-native-reanimated";

import { ComposerAttachmentThumbnail } from "../../components/ComposerAttachmentStrip";
import { COMPOSER_TRANSITION_DURATION_MS } from "../../components/ComposerSurface";
import { AppText as Text } from "../../components/ui/AppText";
import type { DraftComposerAttachment } from "../../lib/composerImages";

type ThumbnailProps = ComponentProps<typeof ComposerAttachmentThumbnail>;

export const COMPOSER_ATTACHMENT_ENTERING =
  Platform.OS === "android"
    ? FadeIn.duration(160)
    : FadeIn.delay(COMPOSER_TRANSITION_DURATION_MS).duration(160).reduceMotion(ReduceMotion.System);

/** A resting composer's attachments, in its one row; the full strip shows while typing. */
export function CompactComposerAttachments(props: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly rowWidth: number;
  readonly onPressPreview: ThumbnailProps["onPressPreview"];
  readonly onPressVideo?: ThumbnailProps["onPressVideo"];
}) {
  const limit = props.rowWidth >= 500 ? 3 : 1;
  if (props.attachments.length === 0) return null;
  return (
    <View className="h-[44px] shrink-0 flex-row items-center gap-1 pl-1">
      {props.attachments.slice(0, limit).map((attachment) => (
        <ComposerAttachmentThumbnail
          environmentId={props.environmentId}
          key={attachment.id}
          attachment={attachment}
          size={30}
          borderRadius={8}
          compact
          onPressPreview={props.onPressPreview}
          onPressVideo={props.onPressVideo}
        />
      ))}
      {props.attachments.length > limit ? (
        <View className="size-[30px] items-center justify-center rounded-lg bg-subtle-strong">
          <Text className="text-foreground-muted text-2xs font-t3-bold">
            +{props.attachments.length - limit}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
