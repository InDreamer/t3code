# Remote screen

See your Mac's screen and use its mouse and keyboard from another device, for the moments when an agent needs a hand with something outside T3 Code: a system dialog, an app to check, a file to drag.

The Mac needs macOS 14 or later and the T3 Code desktop app. Other computers can view, but cannot be controlled.

## Turn it on

1. On the Mac, open **Settings → Sharing & access** and turn on **Remote screen**. It is off by default.
2. macOS asks for two permissions, **Screen & System Audio Recording** and **Accessibility**. The setting lists what is missing; choose **Ask on the Mac** and turn on T3 Code in the pane that opens. Do this while you are at the Mac: nobody can answer for you from a distance.
3. On the other device, open the command palette and choose **Open the screen of** your Mac, or use **Open** next to the setting. On a phone, both are also under **Settings → Environments** in that Mac's entry.

A device you paired before this feature existed has no permission for it. Pair it again, and check **View and control the screen** under **Permissions** if you chose them yourself.

## Use it

- **Mouse and keyboard**: Click, drag, scroll, and type as usual. Characters arrive as you typed them, whatever keyboard layout the Mac uses.
- **Shortcuts your own computer keeps**: Your browser or system takes some keys, such as ⌘W and ⌘Tab, for itself. Press them from the **Shortcuts** menu instead.
- **Zoom**: Pinch on a trackpad or touchscreen, or hold Control and scroll. **Reset zoom** shows everything again.
- **What to show**: Choose a display, or one window, from the menu that names what you see now. One window is easier to read on a phone. It comes to the front when you click or type, and its menus show only when you view the whole screen. If the window closes, you are back at the whole screen.
- **Clipboard**: Text you copy on the Mac while you watch is copied on this device too. Press ⌘V (Ctrl+V on other systems) to paste what you copied here. Whichever copy is newer is pasted. Text that a password manager marks as secret stays on the Mac.

On a phone or tablet:

- **Tap** mode: Tap to click, and tap twice to double-click. Swipe to scroll. Hold until the phone buzzes, then drag, or let go for a right click.
- **Trackpad** mode: Slide a finger anywhere to move the pointer, and tap to click where it is. Two fingers scroll, and a two-finger tap is a right click. Tap, then hold and slide to drag. The button with the mode's name switches between the two.
- **Keys**: Tap ⌃, ⌥, ⇧, or ⌘ to hold it for the next key or click. ⌘ and then C on the keyboard copies.
- **Paste from this device**: In the shortcuts menu (the lightning bolt). It pastes your phone's text on the Mac.
- **Turn the phone sideways** for a larger picture. It turns even though the rest of the app stays upright.

The picture is video where the browser can play it, which needs an `https` address, `localhost`, or the app. Elsewhere it is a series of photos, and uses more data. The picture gets smaller and coarser on a slow connection to keep up with what is happening now. It never plays back old pictures. If the connection drops, it reconnects by itself, and lets go of any key or button you were holding.

## Who can use it

Whoever sees your screen can do everything you can, so treat the devices you pair accordingly.

- Only your own paired devices can open it. [Guest links](./guest-links.md), [linked environments](./remote-access.md#link-another-environment), and agents never can.
- One device at a time. Opening it on another device takes over.
- A locked Mac shows nothing and ignores input. You cannot unlock it from here.
- macOS shows its screen recording indicator in the menu bar while someone is watching. Stopping it there disconnects the viewer.

Turning the setting off disconnects a viewer at once. Administrators can keep it off with a [managed policy](./managed-policy.md#settings).
