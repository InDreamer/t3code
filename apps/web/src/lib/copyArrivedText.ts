import { msg } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { m } from "~/i18n/messages";

/**
 * Copies text that something remote put on its own clipboard. Browsers may refuse a write that
 * arrives after the key press; a toast button is a fresh gesture.
 */
export async function copyArrivedText(text: string, title: string) {
  try {
    await writeTextToClipboard(text);
  } catch {
    const id = toastManager.add({
      type: "info",
      title,
      actionProps: {
        children: m(msg("Copy", { $context: "verb, copies text to the clipboard" })),
        onClick: () => {
          toastManager.close(id);
          void writeTextToClipboard(text).catch(() => undefined);
        },
      },
    });
  }
}
