# Research notes — golf ball physics off the clubface

**Date:** 2026-12-29 · **Purpose:** refine the brief's shot-outcome rules with real strike-location physics, and calibrate club numbers. Each section ends with how the finding maps into the game (see `PLAN.md` §6).

---

## 1. Horizontal strike position — toe vs heel (gear effect + bulge)

Findings:

- **Toe strikes twist the face open.** The ball **starts slightly right** (for a right-handed golfer) and **gear-effect spin curves it left** — a draw, becoming a hook as the strike moves further out.
  - *"Toe hits cause the clubface to open and the ball to hook more / fade less."* — Adam Young, [Gear Effect – What Is It?](https://www.adamyounggolf.com/gear-effect/)
  - *"That's why a toe hit with a driver tends to hook. For all the same reasons, a heel hit with a driver tends to slice."* — Dave Tutelman, [All about Gear Effect](https://tutelman.com/golf/ballflight/gearEffect.php)
  - *"Launch monitor data show that toe strikes with a square clubface and path result in a hook the majority of times."* — [USGTF, Clubface Contact](https://usgtf.com/clubface-contact-the-forgotten-aspect-of-the-ball-flight-laws)
  - *"The ball will start a little to the right (for a right-handed golfer) due to the twisting open."* — [GolfMonthly, What Is Gear Effect?](https://golfmonthly.com/gear/what-is-gear-effect-in-golf)
- **Heel strikes close the face.** The ball **starts slightly left** (face bulge/roll aims the heel region left) and **slices right**.
  - *"The ball leaves the face left of the target … due to the bulge, but the gear effect provides a slice spin to the ball."* — [Hireko Golf, Understanding the Principles of Gear Effect](https://hirekogolf.com/understanding-the-principles-of-gear-effect)
  - *"Heel hits cause the clubface to close and the ball to slice more / draw less."* — Adam Young (above)
- **Hosel contact (extreme heel) = shank.** The hosel is round, so the ball glances off sharply right, low and short.
  - *"The hosel is round, so the ball flies off in an unexpected direction."* — [GoGolf, Fat Shots, Topped Shots and Shanks](https://gogolf.co.id/en/gogolf-news/golf-term-fat-thin-shank-en)

**Game mapping (decision #1 — research-accurate):**
crosshair **left** (toe) → starts **right** up to ~8°, curves **left** → HOOK band at `x < −62%`.
crosshair **right** (heel) → starts **left** up to ~8°, curves **right** → SLICE band at `x > 62%`; `x > 88%` = SHANK: hard right (~25–35°), low, very little distance.
(The brief originally mapped crosshair-left to a slice — the opposite curve. The user chose the research-accurate mapping on 2026-12-29; the signs remain configurable.)

## 2. Vertical strike position — high vs low on the face

Findings:

- **High on the face** (crosshair below centre): the head twists and **effectively adds loft** — **higher launch, less spin**; on irons these strikes are "dead" and shorter, on drivers they're actually efficient.
  - *"High-face strikes tilt the loft up at impact, reducing backspin and launching the ball higher, whereas low-face strikes increase spin and flatten the trajectory."* — [GolfMonthly, What Is The Best Driver Mishit?](https://golfmonthly.com/features/what-is-the-best-driver-mishit-we-tested-every-part-of-the-clubface-to-find-out)
- **Low on the face** (crosshair above centre): **lower launch, more spin**; at the leading edge it's a **thin** shot — very low trajectory, and thin shots often **run out long**.
  - *"Striking low on the face … creates more backspin on the ball, as well as lower launch."* — [Adam Young, Vertical Gearing](https://adamyounggolf.com/vertical-gearing)
  - *"A thin shot … produces a low flight with limited spin."* — [SpineAlign, Common Golf Swing Errors](https://spinealigngolf.com/golf-knowledge/golf-terms/shot-errors)
  - *"Blading the ball … usually results in a shot whose trajectory is very low, whose distance can be greater than intended."* — [Dan Hansen, Mis-Hit Tip Sheets](https://danhansengolf.com/2013/05/22/mis-hit-tip-sheets)
- **Topped shot**: struck with the lower edge of the face at/above the ball's equator — the ball **rolls with a low trajectory**.
  - *"Top … struck with the lower edge of the clubface, causing the ball to roll with a low trajectory."* — [GolfSidekick, What are the shots called in golf?](https://golfsidekick.com/knowledge/what-are-the-shots-called-in-golf)
- **Fat / chunk** (ground first, crosshair at the bottom rim): the turf strips club speed — **steep, lands well short**, typically pops up; distance loss is severe.
  - *"A fat shot is when the club hits the ground before the ball. The turf takes speed off … massive loss of distance."* — [Teeo, Fat and thin shots](https://teeo.io/blog/fat-and-thin-golf-shots)
  - *"Hitting fat is when you hit the ground first with your club and then hit the ball. A fat shot usually falls short of its intended target."* — [Under Armour Playbooks](https://www.underarmour.com/en-us/t/playbooks/golf/top-golf-shots-you-need-to-know/)

**Game mapping:** answers the brief's open question ("lower (bottom) of centre … not sure what should happen to the height"):
crosshair **down** (high-face contact) → **apex up to ~115%** with **reduced carry** and little roll; at the bottom rim → CHUNK, severity-based shape (mild: steep pop-up, very short; rim-level: low dribble) — decision #5.
crosshair **up** (low-face contact) → **apex down to ~45%**, reduced carry, **long roll** (runner); deeper → TOP (mostly roll, tiny apex); at the top rim → MISS (whiff, 0 m).

## 3. Calibration numbers (TrackMan PGA Tour averages)

- **7-iron:** 92 mph club speed, 123 mph ball speed, **16.1° launch**, 7,124 rpm spin, **~176 yd (161 m) carry**, apex **~30–34 yd (28–31 m)**, 51° land angle. — [SmashFactorLab TrackMan tour averages](https://smashfactorlab.com/trackman-tour-averages), [Parennial Golf apex data](https://parennialgolf.com/blog/height-apex), [ProYardages 7-iron data](https://proyardages.com/clubs/7-iron/)
- **Driver:** **282 yd (258 m) carry**, 10.4° launch, apex ~32 yd (~29 m). — [Mawlytics PGA Tour distances](https://mawlytics.com/blog/pga-tour-distances)
- **LPGA 7-iron** (a gentler reference): 143 yd (131 m) carry, 18.5° launch, apex 26 yd (24 m). — [LaunchMonitorHQ](https://launchmonitorhq.com/guides/trackman-pga-tour-averages)

**Game defaults:** 7 Iron `maxCarryM: 160`, `maxApexM: 30` — deliberately a touch under "tour perfect". Future clubs: driver ~255 m / 30 m; putter ~15 m / 0.3 m.

**Solver note:** the game uses a vacuum parabola solved from carry+apex (`θ = atan(4A/C)`), which gives ~37° launch for the 7-iron vs the real ~16° (real balls ride spin-lift). Cartoon-acceptable; revisit with light drag+lift if arcs look too loopy in playtesting.

## 4. Style reference — Normal Golf Game (Luke Muscat)

A 2025 indie golf sim by the creator of Jetpack Joyride/Fruit Ninja; 98% positive on Steam. Look we take from it: **flat, low-poly cartoon shapes, bold simple colours, minimal clean UI, whimsical tone**. Our translation: toon-shaded pastel green with mowing stripes fading into a black void, white dimpled ball, chunky rounded sans-serif UI, colour-coded shot labels.

- [Startmenu review](https://startmenu.ie/home/review-normal-golf-game) · [SteamCozy fact sheet](https://steamcozy.com/games/normal-golf-game.html) · [GamesRadar coverage](https://gamesradar.com/games/after-thinking-he-was-putting-this-game-out-to-die-steam-rewards-iconic-indie-dev-with-98-very-positive-reviews-on-his-unhinged-golf-game)
