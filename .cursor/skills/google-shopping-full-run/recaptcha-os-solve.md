# How we solve reCAPTCHA on this Mac (2026-09-17)

User taught this on regular Google Chrome (`/sorry/` and `google.com/recaptcha/api2/demo`). Use it every time you can see the Chrome window. Do not plan for minutes.

## Click tool

- Rebuild if missing: `swiftc .cursor/skills/google-shopping-full-run/click.swift -o /tmp/clickbin`
- Call with **two separate numbers**: `/tmp/clickbin 184 562` (not a quoted `"184 562"`).
- `/tmp/parser-shell-hid-click` does **not** tick the box. Puppeteer `#recaptcha-anchor` click often does nothing on this teaching Chrome.
- `screencapture -x` is **Retina 2×** (3840×2160). Click **points** = screenshot_pixel / 2.
- Always: `osascript -e 'tell application "Google Chrome" to activate'` (or Chrome for Testing), then click.

## Sequence (every challenge)

1. Screenshot. If you see **I’m not a robot**, click the **empty square** (hollow ~52px dark ring, white inside). Not the label text. Not Red/Green radios on the demo form.
2. Wait ~1s. Screenshot again. Read **this** prompt only.
3. Click tiles that show the object:
   - **4×4 split of one photo:** every square with the object, including wheel/handlebar slivers and the rider if they sit on the vehicle. Skip empty sky/grass/road.
   - **3×3 separate photos:** only images that match. **Cars ≠ buses.** Traffic lights = hanging/pole signals, not random streets.
4. Wait **2 seconds**. Screenshot. Click any new matching tiles if Google replaced them.
5. Click **VERIFY** (blue footer of the *challenge popup*, ~550,756 on this layout — re-find if the window moved). Do not click Surfshark Pause.
6. Screenshot. Green check = done. New grid / “Please try again” = solve **that** prompt. “Try again later” / no checkbox = hard IP block, switch US VPN + refresh Chrome.

## Finding coords fast

- Checkbox: scan for a ~52px hollow square in the widget, center in pixels, divide by 2.
- Tiles: white-gap runs on the photo (3 or 4 columns/rows). Center of each cell → `/4` from `(x0+x1, y0+y1)` when using 2× screenshots.
- VERIFY: bright blue `(r<90, b>190)` in the popup footer band (y ~1450–1580 px), not the VPN window.

## Google Shopping crawl

Same clicks on **Google Chrome for Testing** (not only the demo tab):

```bash
osascript -e 'tell application "Google Chrome for Testing" to activate'
```

If that process name fails, use `System Events` process `"Google Chrome for Testing"`. Worker `CAPTCHA_OS_SOLVE` (default on when `HEADLESS=0`) dumps `/tmp/google-shopping-captcha/visible.png` and **waits** — it will not Puppeteer-click tiles or Verify. You click the window with `/tmp/clickbin` like the demo.

Do not write `solution.json` as the main path while OS solve is on. Do not move the window in a loop. Worker must **not** `element.screenshot()` tiles every few seconds — that scrolls the iframe and **shakes** Chrome so OS clicks miss.

## Live proof this session
- Bicycle 4×4 → five tiles → Verify → next challenge.
- Demo motorcycles 4×4 → tiles + 2s + Verify → green check.
- Demo cars 3×3 (not the bus) → Verify → try again → traffic lights 3×3 → Verify → green check.
