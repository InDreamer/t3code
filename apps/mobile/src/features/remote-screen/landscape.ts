import { requireNativeModule } from "expo";

/** Lets a phone turn sideways while one screen shows. Builds from before this cannot. */
export function allowLandscape(allowed: boolean) {
  const { allowLandscape: allow } = requireNativeModule<{
    allowLandscape?: (allowed: boolean) => Promise<void>;
  }>("T3NativeControls");
  void allow?.(allowed);
}
