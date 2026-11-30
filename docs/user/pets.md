# Pets

P3 Code ships two pets: Romeo, a small animated cat, and Koi, a koi drawn in the Koi
theme's dots and glyphs. The pet follows your theme (Koi with the Koi theme, Romeo with
every other) until you pick one. It is on by default and watches every thread you have,
in every connected environment: it waves (the koi surfaces) when any thread or subagent
needs your approval or an answer, swims or runs while agents work, jumps when one
finishes, and reacts to failures. Needs you wins over everything else.

When another thread needs you or finishes, a small bubble above the pet names it, like
"Diana needs you". Click it to open that thread. One bubble shows at a time, the rest
queue, and each fades after a few seconds; the thread you are looking at never gets
one. While a thread still needs you, clicking the pet opens it too. The bubble takes
the place of the in-app toast for those events; sounds and desktop notifications follow
your notification settings.

The pet sits in the empty space beside the chat, never over messages or the composer,
and steps aside when the window is too narrow for it (then the in-app toast is used).
Drag it to put it anywhere; P3 remembers the spot. You can also focus it and use the
arrow keys.

Open **Settings → Customize → Pets** to turn the pet off, change its size, choose a pet
or go back to matching the theme, put a moved pet back, or install another `.t3pet`
package. Animations pause in hidden windows and respect reduced motion.

Pets and preferences are saved on this device and persist across P3 updates.
Each browser profile/origin has its own settings. They are not synced to your
remote server. Clearing this app's browser storage removes them. The native mobile
app does not display pets; the web and desktop clients do.
