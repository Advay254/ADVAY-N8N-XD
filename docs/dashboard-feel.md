# Dashboard design and feel

## Design system

Every colour, size, curve and duration lives in `public/assets/css/tokens.css`, for light and dark. No other file contains a raw colour value. Dark mode follows the device setting.

`public/assets/css/polish.css` adds the finish on top of the component and shell styles: press feedback, the switch, tabs, overlays, toasts and the phone tab bar. `public/assets/js/shared/feel.js` adds haptics, staggered arrivals, exit animations and the sliding navigation pill.

## Motion rules

- Ease-out for things that arrive, ease-in-out for things that move, no bounce on everyday controls.
- Press scales to 0.97 and is not tweened while held.
- Menus and popovers start at 0.95 and grow from their trigger. Dropdowns take 150 to 250 ms.
- Lists settle with a 30 ms stagger. Exits are about 20 percent shorter than entrances.
- Reduced motion turns every animation into an instant change.

## Phones

Below 768 px the navigation becomes a bottom tab bar within thumb reach, and dialogs rise from the bottom as sheets.

## Haptics

Android and most phones use the Vibration API. iPhone Safari has no such API, so a native switch tap is used instead, which works on recent iOS versions only during a real touch. It is best effort. To turn haptics off in one browser, set `localStorage.setItem('advix-haptics', 'off')`.
