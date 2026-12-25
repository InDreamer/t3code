import type { RemoteScreenSession } from "@t3tools/client-runtime/remote-screen/session";
import type { RemoteScreenSource } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../ui/menu";

const keyOf = (source: RemoteScreenSource) => `${source.kind}:${source.id}`;

/** Chooses between the Mac's displays and one of its windows. */
export function RemoteScreenSourceMenu({
  session,
  disabled,
  onChange,
  onClosed,
}: {
  readonly session: RemoteScreenSession;
  readonly disabled: boolean;
  readonly onChange: (source: RemoteScreenSource) => void;
  readonly onClosed: () => void;
}) {
  const gt = useGT();
  const { displays, windows, source } = session;
  if (displays.length < 2 && windows.length === 0) return null;
  const displayName = (name: string) =>
    displays.length > 1 && name !== "" ? name : gt("Whole screen");
  const shown =
    source?.kind === "window"
      ? windows.find((window) => window.id === source.id)?.app
      : displays.find((display) => display.id === source?.id)?.name;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            title={gt("Choose what to show")}
            className="max-w-48"
          />
        }
      >
        <span className="truncate">
          {source?.kind === "window" ? (shown ?? gt("Window")) : displayName(shown ?? "")}
        </span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="max-w-96" finalFocus={() => (onClosed(), false)}>
        <MenuRadioGroup
          value={source === null ? null : keyOf(source)}
          onValueChange={(key: string) => {
            const [kind, id] = key.split(":");
            onChange({ kind: kind === "window" ? "window" : "display", id: Number(id) });
          }}
        >
          {displays.map((display) => (
            <MenuRadioItem
              key={display.id}
              value={keyOf({ kind: "display", id: display.id })}
              closeOnClick
            >
              {displayName(display.name)}
            </MenuRadioItem>
          ))}
          {windows.length > 0 ? (
            <MenuGroup>
              <MenuGroupLabel>
                <T>One window</T>
              </MenuGroupLabel>
              {windows.map((window) => (
                <MenuRadioItem
                  key={window.id}
                  value={keyOf({ kind: "window", id: window.id })}
                  closeOnClick
                >
                  <span className="flex min-w-0 items-center">
                    <MenuItemLabel>{window.title || window.app}</MenuItemLabel>
                    {window.title === "" ? null : <MenuItemDetail>{window.app}</MenuItemDetail>}
                  </span>
                </MenuRadioItem>
              ))}
            </MenuGroup>
          ) : null}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
