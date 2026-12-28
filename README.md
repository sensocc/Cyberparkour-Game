# Cyberparkour

A first-person parkour game in a procedurally generated cyberpunk city: a kilometre of rooftops to run across, seventy-six lifts, three time trials, and a courtyard cat with a quest for ten shards. The city is dressed with imported low-poly art — Kenney facades and street furniture, Quaternius rooftop machinery and idle citizens — under a brightened night sky, with recorded SFX under the jumps and landings.

TypeScript · three.js · Vite · Vitest. Runs in any modern desktop browser with WebGL 2 and Web Audio.

▶ **Play the deployed build:** [sensocc.github.io/Cyberparkour-Game](https://sensocc.github.io/Cyberparkour-Game/)

| | |
| --- | --- |
| Version | `2.5.6` |
| Stage | Playable — one city, one quest, three trials, a secret, and accounts |
| Tests | 1472 in 58 files + 66 server |
| Coverage | ~91% of statements |
| Node | `^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0` |

```bash
npm install
npm run dev        # play it
npm run ci         # typecheck, tests with coverage, production build
```

## The run

You start on a rooftop in the middle of the city. The first thing the game asks is that you find the alley cat — nothing in the city can be picked up until it has been talked to. Then it is ten shards, five checkpoints, and **the return trip**: the finish stands where the cat does, and crossing it only counts once the cat has been told you have them all.

A pointer in the corner of the HUD tracks the quest — at the cat before it is taken, at the nearest shard while they are out, and back at the cat once they are all in.

### Time trials and a secret

- **Three time trials**: walk into a gate to start the clock, reach the second to stop it, and score one to three stars.
- **The phone**: somewhere in the city, a phone lies on a roof. It is not one of the ten shards — its own list, its own counter — and picking it up is the one scripted moment in the game.

## Controls

| | |
| --- | --- |
| Move | `W` `A` `S` `D` |
| Look | mouse |
| Sprint | `Shift` |
| Jump | `Space` |
| Crouch / slide / roll | `Ctrl` |
| Interact | `E` — talk to the cat, call a lift, open a door |
| Lift up / down | `1` / `2` — ride to the roof or the street |
| Pause | `Esc` |
| Debug overlay | `F3` |

On a touch device the left thumb drives a stick, the right side turns the camera, and the four action buttons sit bottom-right — so the readouts move to the top corners and the joystick is never underneath anything it has to be read past.

Wall running is a sprint into a wall at a shallow angle. Vaults, mantles, pull-ups and the landing roll happen on their own when the situation calls for them.

## The city

Generated from one seed, so it is the same city every time a bug is found in it:

- A kilometre square, one building per cell, with streets from 3.9 m to 9.4 m — alleys and avenues rather than one width.
- **A skyline, not a plate.** Roofs fall from a 51 m mean at the centre to 15 m at the edge, and eleven landmark skyscrapers stand up to 114 m over the city.
- **Footprints that are not all squares.** Width and depth are drawn independently, so there are 32 distinct aspect ratios and only 20 % of buildings are square; thirteen are round towers, built as a ring of overlapping boxes.
- Courtyards, glass towers, 234 neon signs, rooftop furniture, and buildings you can walk into with their own lifts.
- Eight mid-height skybridges connect neighbouring interior towers at floor level across streets on the default seed, each with doorways at both ends, guard rails and 4.97 m clearance beneath.
- Eighty-four lifts serving 424 floors between them, whose lowest floor is the street — the way back up when parkour cannot reach.

**Every roof is reachable, not every neighbour jumpable.** V2.2.0 relaxes the rule the grid was built on: a street wider than a running jump is crossed by a gangway, a skybridge or a ladder, all of which the generator builds. Keeping every street inside the jump is exactly what made every footprint the same size, so the streets now vary and the narrow ones — the majority — are still jumpable.

**The run starts in the city, not on the landmark.** V2.2.0 picked the tallest roof near the centre, which is by definition a landmark — and a landmark is the one building in the map that is meant to be *reached* rather than started on. V2.2.1 excluded the landmark cells but still took the tallest of what was left, which came out at 57 m: the 96th percentile, with only ten roofs taller. V2.2.2 anchors the spawn to the **city-wide median roof height** instead, so it lands at 25.6 m — the 57th percentile, with 107 roofs above it. The run begins at the height the city mostly is, and the skyline is something to climb.

V2.2.3 fixed the last of it: a hall's **mezzanine** is a `deck` of exactly the size and height the roof filter asked for, so it was collected as a roof — and the spawn, the checkpoints and the pickups were all placed from that list. Measured, 33 of the city's 216 roof-sized decks were mezzanines, and every one had the hall's roof above it, so the player could spawn *inside* a building on one of its floors. Mezzanines are now excluded at the source, and a test asserts that nothing solid is over the player's head at the spawn.

V2.2.4 fixed the flicker on the top and bottom rims of buildings. A trim band with no overhang spans the whole footprint, so its side faces are exactly coplanar with the body's — two surfaces at one depth, and the depth test picks a winner per pixel that changes as the camera moves. `band()` defaulted to zero overhang, so the fault was the default: every `slab` body, every `deck` roof, every `glass-slab` curtain wall and every `window-band` had it. Bands now stand proud by a normalised 0.004 (22 cm on a 56 m tower, 1.2 cm on a crate), and a test holds every model to "no two parts share a face".

V2.2.5 made ladders catchable from the air. Walking into one has always worked; the climb was only ever tried from the ground, so falling past a ladder — or wall-running into one — did nothing. The air grab probes the wall normal first (a wall run moves *along* the wall, so the ladder is perpendicular to your travel) and then the direction of travel, over a longer reach than the walking probe because a wall run covers 19 cm a step. It needs intent: a player dropping straight down with no direction held is not silently snapped onto the rungs. Fixing it also exposed a real bug in the descent — the release fired at the bottom of *every section* of a stacked ladder rather than at the bottom of the stack, so climbing down let go halfway.

V2.2.6 made the pickup pointer say *where* as well as *which way*. It was a CSS corner-bracket rotated about Z, which in a city you climb is half an answer: a target directly overhead and one at your feet both read as "0 m ahead". The arrow is now an SVG that the HUD turns by the bearing **and tilts by the elevation** — pointing up the screen means the target is above you — and the elevation is also written out as a word and a number (▲ 12 m / ▼ 8 m / — level), with colour carrying the same information for a glance. The tilt is an angle rather than a flag, so forty metres up reads differently from four.

V2.2.7 fixed which way the arrow points. The bearing was `atan2(dx, dz) - yaw`, which measures from `+Z` — and the player's forward at yaw 0 is `-Z`. So a target straight ahead came out as a bearing of 180° and the arrow pointed *down* the screen; behind read as up, and right as left. It is `atan2(-dx, -dz) - yaw` now, measured from the direction the player is actually facing.

V2.3.0 rebuilt the two things the player looks at most and re-lit the city around them. The **body** is capsules and spheres instead of boxes — a box torso seen from above is a rectangle, and the player looks down at their own body more than at anything else in the game; every joint now carries a ball, so a bent limb reads as an elbow rather than as two sticks crossing. The **cat** stopped being eight boxes in normalised coordinates and became real geometry (`catModel.ts`): haunches, a curled tail, forward-tilted head, ears, and emissive slit-pupil eyes that cross the bloom threshold, which is how you find it in a cold courtyard. The **lighting** gained volumetric shafts — thin additive cones under every high lamp, one instanced draw call for up to 64 of them — a harder, lower key light, a warm ground bounce against a cool sky, and street lamps tinted from a coordinate hash so the streets are patched with sodium, mercury and LED rather than lit in one colour. The hash consumes nothing from the seeded stream, so the city's layout is bit-identical to V2.2.7.

V2.3.1 fixed the knees and gave the body two animations it did not have. The **knee** report was three separate faults, all measured rather than guessed: the foot mesh's toe offset was `+Z` when forward in the rig is `-Z`, so the knee swung correctly forward and the foot pointed the other way — a leg bent backwards at the ankle; the `tuck` thigh target was `-1.15`, which drove the knee 0.41 m *behind* the hip; and the wall-run driving leg had the same inverted sign (0.31 m behind). Two tests had been written to agree with the inverted tuck and were updated to the corrected invariant. A **slide** now has its own pose — lead leg out, trailing leg folded under, arms out for balance — instead of falling through to the walk cycle; and a player who stands completely still for three seconds **relaxes**: weight shifts onto one hip, the knees settle, and the chest and arms breathe together on a single sine. The idle is a ramped quantity, not a mode, and the pose refuses it while crouched, sliding or airborne — a test caught the body relaxing mid-fall before that gate existed.

V2.3.2 fixed the body facing away from the camera. The rotation was never wrong — the body's yaw, the toes and the chest badge all pointed where the camera did — but the *angles* had been authored as if every part of the rig hung down from its pivot. The torso stands **up**, so a positive rotation about X (which swings a hanging limb forward) tips the shoulders backward: measured, a sprint leaned the chest 0.073 m behind the hips, a crouch 0.188 m, a slide 0.221 m and the middle of a roll 0.360 m. And the arms were negative, so `reach` put the hands 0.476 m *behind* the shoulder — a vault grabbed at nothing. Both fixed, along with the slide's trailing arm and the walk's arm swing, which had an extra minus and so swung each arm *with* its own leg instead of against it. Two new tests pin the invariant in world space, which is the only frame that cannot be fooled by a sign error agreeing with another sign error.

V2.3.4 reverts V2.3.3's crouch change and flips the drawn body 180° relative to the camera. The ankle work in V2.3.3 was a real defect — the sole sat 50° off the floor at a full crouch — but it did not address the report, which was that the camera and the body appeared to face opposite ways. Every measurement of the rig said otherwise (the knee 0.434 m in front of the hip, the torso leaning forward, `camDir · bodyFwd` = 1.0 at every heading), so rather than keep measuring, the crouch is back to exactly what V2.3.2 drew and the body is turned to face the other way. The flip is applied to the **body**, not the camera: the camera's yaw is the player's look input, and turning it round would invert every mouse movement and walk the player backwards. The body's yaw is presentation — read only by its own rig and its shadow — so movement, look and collision are untouched.

V2.3.5 draws the legs in the opposite direction. Nothing else was asked for and nothing else changed: the flip happens at the single point where the leg's three joints are written, so the hips, torso, arms, crouch depth, stride and the body's own facing are all untouched. Measured at a full crouch the knee moved from −0.434 m to **+0.434 m** relative to the hip — exactly mirrored — with the foot still under the hip and on the floor. Five tests asserted the old leg direction and were updated to the mirrored invariant rather than loosened; one of them records a real cost, because with the arms left alone a same-side arm and leg now swing together, which is not how people walk. Restoring a natural gait means flipping the arm swing to match.

V2.4.0 furnished the streets. They were tarmac, a lane marking, one lamp on a corner and a thing at the end of each road — which is what a city looks like before anybody lives in it. Eight new models (kerb, bench, street tree, hedge, parked car, bollard, litter bin, traffic cone) are placed in rows along both kerbs of three streets in four, and every third courtyard gets a planting bed with trees behind it and a bench facing it. Measured: **3,458 pieces** — 1,024 kerbs, 520 bollards, 488 hedges, 422 bins, 343 trees, 310 cones, 181 benches, 170 cars — and **none of them a collider**, because a bench you can trip over is a physics bug in a parkour game. Two invariants keep it honest: `boxFree` asks before anything sits down (and the kerb it belongs to does not count as an obstacle, which was cutting the furniture count to thirteen pieces before it was excluded), and the kerbs stop four metres short of each junction, where they were standing inside twenty-two dumpsters and barriers. Every new model is checked for coplanar faces by the flicker test; the kerb's coping stone failed it first and was inset.

V2.4.1 fixes a restart bug. Walking up to the cat and pressing **R** instead of E was reported as "respawns with broken navigation", and the cause was neither the cat nor the respawn — it was the loop. `restart()` calls `loop.stop()` then `loop.start()` from inside the frame that processed the key, so `start()` scheduled a frame and then the callback that triggered the restart reached its own reschedule and scheduled a **second**. `handle` remembered only the newer of the two, so the older could never be cancelled: two independent rAF chains, every frame's delta applied twice, for the rest of the session. Measured: 2 frames queued where there should be 1. The loop now carries a generation that `start()` bumps, and a frame neither runs nor reschedules unless it still owns the loop it was scheduled by. Two tests pin it — one on the loop, one reproducing the reported path end to end — and both fail with `expected 2 to be 1` without the fix.

V2.4.2 makes **R do nothing while the player is standing at the cat**, which is what was asked for and the right call regardless of anything else: the cat is the one place E is meant to be pressed, R is one key away, and a restart there throws away a run the player is in the middle of giving to the quest-giver. The key still works everywhere else. The same version fixes the reason the freeze survived a restart: the play HUD is throttled by `stats.elapsedSeconds - lastGameHud >= 0.1`, and `resetSimulation()` put `stats` back to zero while leaving `lastGameHud` at the *previous* run's value — so the gate stayed shut until the new run caught up, and the hint froze at whatever it was showing. `stats.reset()` is called from nowhere else, so that was the only place the two clocks could disagree; it is reset with the clock now. Three tests: R is inert at the cat (the clock keeps running and the player does not move), R still restarts away from it, and the play HUD redraws after a restart.

V2.4.3 strengthens that third test, and only that. As first shipped it read `gameHud.last.elapsedSeconds` — which is the **run** clock, and only starts once the player moves — so it read 0 with *and* without the fix and would have passed either way. Proved by reverting the one-line reset and watching it still pass. It now spies on `GameHud.update` and counts draws, which is the difference between "redrew at the new run's time" and "never redrew at all": with the reset removed it fails `expected 0 to be greater than 0`, and with it restored it passes. The README sentence describing that test was corrected at the same time, because it described an assertion the test did not make.

V2.5.0 redesigns the streets. The previous pass put furniture along the kerbs; this one makes the streets *mean something*, and the difference is that each road is now furnished from the zone of the plot it belongs to — industrial, civic, commercial or residential — so two streets a hundred metres apart do not get the same objects in the same arrangement. Eight new models carry that identity: crossings, manholes, bus shelters, vending machines, utility cabinets, street signs, poster panels and shop awnings. **4,198 street pieces**, of which 1,799 are solid.

The enabling change is a quarter-turn prop rotation. Parts are axis-aligned boxes and colliders are AABBs, so a free rotation was impossible; a 90° turn about the prop's own centre is a coordinate swap and keeps both, which is what lets a bench face its street and a car park parallel on a north–south road. The caller swaps `size.x`/`size.z` to match, so the collider agrees with the parts.

**Solids collide, paint does not.** A bench, bin, cabinet, car or tree trunk is something you walk around; a kerb, crossing, manhole or overhead canopy is something you walk over. That distinction is not cosmetic: the movement code has no step-up, so a 22 cm kerb with a collider would have penned the player into the road rather than being a detail.

Five faults were caught by measurement rather than by eye. **(1)** Awnings were placed from a wall position computed from the road's own width, but the gap between two plots is the average of two cells — measured, one canopy hung **15.9 m from any facade** and 161 sat in islands that never reach the ground; they now hang off real wall faces, overlapping by 0.1 m. **(2)** That fix then buried twenty canopies **0.57–0.90 m inside round towers**, whose rings are overlapping segment boxes that reach past the implied facade; there is now an explicit depth guard. **(3)** Three pairs of canopies from perpendicular roads landed exactly on each other at corners. **(4)** The walkable lane was computed as `2·gap − d`, counting a piece's depth once when it narrows the street from *both* sides of the centre line — measured, that left **0.1 m** between two trees facing each other, for a player 0.7 m wide; the rule now judges a slot as a cross-section and drops the deeper piece when both will not fit. **(5)** Street furniture took the street-level citizens with it, because they were placed at road centres — they now retry.

Measured after the fixes: mean lane **5.41 m**, narrowest **2.20 m**, and **0 of 10,240** road-centreline samples blocked in the real collision world.

V2.5.1 simplifies the lift and fits it on a phone. The nine floor keys (`floor1`-`floor9`) are gone, replaced by **two directions**: UP goes to the roof, DOWN goes to the street. At the street only UP is offered, at the roof only DOWN, and in between both — so the picker never shows a button that would send the car to the floor it is already on, because a dead button reads as a broken lift. `MAX_LIFT_FLOORS` is no longer derived from the button count; there is no per-floor key to run out of, so it is only a ceiling on the generator, and the city is byte-identical to V2.5.0.

**The mobile bug was arithmetic.** The old picker was a *column* starting 200 px from the bottom and adding 56 px per floor, so a nine-floor car needed ~700 px of height on a landscape phone that has 390: the upper floors were off the screen with no way to reach them. It is now a *row* above the button cluster — constant height whatever the car offers — with `flex-wrap` and a `max-width` so it cannot extend past the viewport however many buttons a future lift has. Measured in a real browser at 844×390: the bar is **176×44 at (648,198)-(824,242)**, inside both axes. The buttons also carry their action with their label now rather than being mapped to `floorN` by array index — that index assumed the first entry was always floor 1, so a down-only lift would have sent the car up.

Five tests pin the rule, including every floor of a two- to nine-floor car: UP offered exactly when not at the roof, DOWN exactly when not at the street. At street level the view costs **307 draw calls and 358k triangles at 60 fps**.

V2.5.2 is the first online feature: **accounts**. A player can register, be logged in automatically, see their username and a nine-digit UID, change the username, log out, and log back in from any machine — with everything persisted in PostgreSQL on the VPS.

**The backend is a real one.** A Fastify API in `server/`, with `pg`, Argon2id password hashing and four security decisions worth naming. Passwords are hashed at 19 MiB / t=2 / p=1 — the OWASP Argon2id floor — and **never trimmed**: ` hunter2` is eight distinct characters, and the login path verifies against a dummy hash when no account exists so a stopwatch cannot enumerate logins. Sessions are server-side: the cookie carries 256 bits of CSPRNG and the database stores only its SHA-256, so a dumped database cannot be replayed. The cookie is `HttpOnly`, `SameSite=None`, `Secure`, because the game is on GitHub Pages and the API is not. The fourth is rate limiting: a per-IP ceiling of 20 requests a minute on every route, and a per-login budget of 5 failed attempts in 5 minutes — counted independently of IP, cleared by a success, and answered with 429 and `Retry-After` — both configurable through the server's environment.

**Both identifiers are generated by PostgreSQL, not by the app.** `register_account()` allocates the UID from a `BIGSERIAL` and the default username from a sequence inside the same INSERT, so two simultaneous registrations cannot collide — the classic `SELECT max()+1` race is not available. Uniqueness of the login is enforced by a unique index on `lower(login)`, so `Alice` and `alice` are one account and the second registration gets an honest 409 rather than a 500.

**Verified against the running server, not mocked.** Registering returned `000000001` / `user1`; the second account `000000002` / `user2`; a duplicate login returned `login_taken`; logout invalidated the session so `/api/account/me` answered `not_authenticated`; logging back in with the original password returned the *renamed* account. The whole flow was re-run through the public HTTPS endpoint, not just loopback.

V2.5.3 fixes the account UI. V2.5.2's API was verified end to end, but the screens in front of it were never opened in a browser - and six defects fell out of that, each with its own cause.

**The panel could not be clicked or typed into.** It was a bare `.panel`; `#ui-root` is `pointer-events: none` and re-enables only `.screen`, so no control inside it received a pointer event. It is now `screen screen--account` wrapping the panel - the same shape `SettingsPanel` uses, which is why that one always worked.

**All four views rendered at once.** `.account .account__view { display: grid }` has more specificity than the browser's `[hidden] { display: none }`, so `setHidden` did nothing and LOG IN, REGISTER, MY ACCOUNT and LOG OUT? stacked in one scroller. There is now an equal-specificity `.account .account__view[hidden] { display: none }` after it, so hidden always wins.

**The account state change navigated.** `setAccount(null)` called `showAccount(null)`, which called `onBack()` - so the boot-time session check, which finds no session for anybody who is not logged in, walked the player off whatever screen they were on, and logging out did the same. State now refreshes the panel without moving anybody, and only an explicit menu button shows the account screens.

**The buttons were in the wrong menu.** They are session management, which is something you do while playing, so they now live in the pause menu - and login, register and logout all return there rather than dropping the player to the title screen.

Three smaller things fixed while in there. **The error line was one element shared by four views** - and an element can only have one parent, so appending it to each in turn left it in whichever view was built last and the other three showed no message at all; each view owns its own now. **Enter did nothing** in any field; it now submits the form it is in. And the login field was built with `type="login"`, which is not a valid input type - it falls back to text, so it was harmless, but it was wrong and is now `text` with a `maxlength` like every other field.

**The fields could be clicked but not typed into.** The panel's reparent to `.screen` fixed the pointer, but the keyboard was a separate listener: `DomInput` binds `keydown` on `window` and calls `preventDefault()` for every code the game has, and `pause()` clears the input state without detaching it. So the game was still listening while the forms were on screen, and typing "password" silently dropped the `a` and the `s` - `wasd` could not be entered at all. A keystroke aimed at an input, textarea, select or contenteditable now belongs to that element and is neither swallowed nor fed to the movement state; the same guard on `keyup` keeps a key released in a field from clearing a state the game never set. Proved by a test that dispatches `password` into a focused input and asserts none of the eight keys were prevented, with a companion test that a key pressed outside a field is still the game's.

**Reopening a form showed the last attempt's values.** Found the same way - by driving the real UI, not by reading it. Leaving Register and coming back kept the old login and all nineteen characters of the old password, so the next attempt failed with *"Passwords have to match."* against a password nobody had just typed. Each form now clears its own fields when it opens; a password that survives a closed form is also a small smell on a shared machine.

Seven tests pin the four rules - which menu, which buttons, no navigation on a state change, exactly one view visible, and that the panel is a `.screen` - and the test harness gained the account callbacks the real build always supplies. Two more pin the typing rule, one for each direction: keys reach a focused field, and keys outside one are still routed to the game. One pins the empty-form rule.

V2.5.6 puts the account buttons in the **main menu as well as the pause menu**, with identical behaviour.

**The blocker was the DOM, not the design.** The four entries were single button objects owned by the pause menu, and a node has exactly one parent — so the same objects could not appear on the title screen too; they would have moved, not duplicated. They are now produced by one `accountButtons()` factory, called once per menu, so each menu owns its own four nodes while both call the same `openRegister` / `openLogin` / `openAccount` / `openLogout` methods. That keeps the labels and the behaviour from drifting between the two, and `setAccount` applies the auth-state visibility rule to every set in a single loop rather than a rule per menu.

**That exposed a navigation bug.** Login, register and logout all ended with `ui.showPause()`, which was right while the buttons existed only in the pause menu. With them on the title screen, a player who signed in *before* starting a run would be dropped onto a "PAUSED" screen with a Resume button and nothing running behind it. All three now call `ui.goBack()`, returning to whichever menu opened the panel.

The old test asserted "no account buttons on the title screen" — the V2.5.3 invariant, which this version deliberately reverses. It is updated rather than deleted: the rule now is the same four labels in **both** menus, two sets sharing **no** nodes, and one `setAccount` call updating both at once. A further test drives both routes and asserts each returns to its own menu.

V2.5.5 fixes the username editor showing itself before **Edit** was pressed, and treats that as the second symptom of one bug rather than a second bug.

**An author `display` always beats the browser's `[hidden]`.** The UA stylesheet ships `[hidden] { display: none }`, but it lives in the *user-agent* origin, and any author rule outranks that origin whatever the selectors look like — specificity never enters into it. So `.account__editor { display: grid }` silently defeated `setHidden`, and the field plus its Confirm/Cancel buttons sat under the username permanently. V2.5.3 had already met this exact fault in the four account views, which stacked into one scroller; the fix then was one selector at a time, which is precisely why it came back in a new element a version later.

The repair is one global `[hidden] { display: none !important }` at the top of the stylesheet, and the ten per-element rules it replaces are deleted. They were not harmless leftovers — they made the rule look like a per-component concern. `!important` is deliberate here: `hidden` means "do not render", and no author declaration should outvote that intent.

**The test cannot be a DOM assertion.** Measured with a probe: jsdom applies no external stylesheet, and computes `display: grid` for an element that is both `.account__editor` and `[hidden]` — so an attribute-only test reports "hidden" while a browser paints it, and would have passed both before and after this fix. The CSS half is therefore pinned by reading `src/style.css` in `tests/ui/hidden.test.ts`. The behaviour half is pinned in the screen tests: hidden on open, shown by Edit, hidden again by Cancel.

A third defect fell out of writing those tests: **Confirm left the editor open until the server answered.** The brief is that the buttons vanish on Confirm, and waiting for the round trip kept a dead input on screen for however long the network took. Confirm now closes the editor immediately and reports any failure on the view's error line, which is visible with the editor closed.

V2.5.4 fixes the reason **registration reported "Cannot reach the server" in every browser**. The API was fine the whole time - curl from the live origin returned 200 with the right CORS headers and a `Set-Cookie` - which is what narrowed the search to the client.

**A captured `fetch` called as a method.** `AccountClient` stored `globalThis.fetch` in a field and called `this.fetchImpl(...)`. That is a *method* call, and a browser rejects it with `TypeError: Illegal invocation`, because `this` is no longer the `Window`. The rejection was caught by the one `catch` in `request()` and reported as a network failure, so the message was honest about what happened to it and wrong about why. Measured in the deployed page: a detached `fetch(...)` returned 200, an object-held `fetch(...)` threw immediately. The constructor now wraps it in an arrow, so the call stays a plain function call.

**Why the suite missed it.** Every test injected an arrow function, and an arrow ignores `this` entirely - so `this.fetchImpl(...)` worked in jsdom and failed in every real browser. The new test injects a stub that *refuses to run* unless `this` is `undefined`, which is the contract a real `fetch` has.

**The second bug in the same function.** Every request set `content-type: application/json`, including the bodyless logout POST. Fastify rejects that outright with `FST_ERR_CTP_EMPTY_JSON_BODY` - "Body cannot be empty when content-type is set to 'application/json'" - and the client swallowed the failure on purpose, so the player vanished from the menu while the server session and its cookie lived on. The header is now sent only when there is a body. Measured with curl: 200 without it, 400 with it.

**The third.** Nothing bounded a request, and the form sets `busy` before a call and clears it in `.finally`. A `fetch` that never settles - a captive portal, a dropped handshake, a proxy holding the socket - never reaches `.finally`, so every submit stayed disabled with no error and no way out but a reload. Requests now carry `AbortSignal.timeout(15_000)` and a timeout surfaces as the same readable network error.

Three tests pin the three rules: a stub that rejects a method call, a bodyless request that must carry no `content-type`, and a hung request that must be abandoned. Each was proved the required way - reverted, watched fail, restored.

**One bug the deploy exposed.** The server shipped with a `.env` it never read — Node loads no such file by itself, so `npm run migrate` failed with "Missing required environment variable DATABASE_URL" while the file sat beside it. `config.ts` now calls `process.loadEnvFile`, resolved from the module's own path so it works under `tsx`, `node` or systemd with any working directory.

## Movement

Wall runs, wall jumps, vaults and the Kong vault, mantles and pull-ups, the landing roll, ladders and pipe climbs — ordinary states in one state machine, built to be felt rather than counted.

**The body is procedural, and the animation is measured.** There is no skeleton and no animation file: every angle is a target that a critically damped spring travels to, and the gait phase advances by *distance travelled* rather than by time, so the walk cannot slide against the ground. V2.1.0 fixed four faults in that system — the phone pose was overwritten before it was drawn, the shadow map ignored every pose change that was not one of five scalars, the crouched camera sat 8 cm inside the chest, and the pose branched on four move kinds that could never occur. It also filters each joint's target through an exponential approach, which cut the worst transition jerk by 53 % (a walk into a vault, 0.141 → 0.066 rad/frame) for 33 ms of extra response.

V2.1.1 fixed three more, all reported from playing it. The walk shook because `advanceHeadBob` was handed the player's *speed* where it wanted *distance* — at a 7.5 m/s walk that is 7.36 radians of gait phase per step, more than a full cycle between frames, so the stride aliased into a shudder; it now reads 1.17 Hz, exactly speed ÷ stride. The crouched knees bent backwards because the fold was pushed through an inverted sign, putting the knee 0.43 m behind the hip; the fold's signs now match the rig's convention that forward is −Z, and the foot stays on the floor. And the camera sank faster than the body because the eye read the instant `crouching` boolean while the hips followed an eased value; both read the same eased `crouchAmount` now, so the eye holds exactly 0.250 m above the shoulder for the whole transition in both directions.

**Every ladder in the city is climbed by a test.** V2.0.2 fixed the four faults that had made about three ladders in five unusable: the hand-over at the top compared the player's head against the section's face exactly, and a climb advances in 40 mm steps, so it was a condition that could never be true; a fire escape landing and a roof gangway were built across the climb column; and long ladders stood close enough to a wall that the roof deck above them capped the climb two metres under the top. A ladder now hands over on the step that would have reached its top, lets go if something genuinely blocks it, and the generator stands every one clear of the faces and the rooftop kit above it.

## Performance

The interesting bugs in this project were all in the numbers, so it measures rather than argues:

| | |
| --- | --- |
| Draw calls in a street view | ~420 (171 chunk · ~250 moving) |
| Triangles drawn | ~360k |
| Point lights lit at once | 6, of 591 |
| Building the city scene | ~0.5 s |
| Bloom (high preset only) | ~1 ms of render |

The four things that do most of the work: merged geometry (one buffer per chunk instead of one mesh per part), a pool of eight point lights, a spatial-hash collision grid, and distance/shadow culling. Add `?perf` to the URL for a live frame readout.

### What the frame shows

- **Steam off the vents**, as one batched instanced draw rather than a sprite per puff — 72 puffs for the cost of a single submission.
- **Selective bloom on the neon only.** The threshold sits above the city's lit surfaces, so the glow is the signs and not the concrete; the pass runs at half resolution and is gated to the high preset.
- **Dust on a hard landing**, scaled to the impact and aged by simulated time, so it freezes with a pause and never follows you to the spawn point.
- **A speed vignette** that closes the frame in at a sprint, eased so it never flickers, and scaled by the same Camera motion setting as the head bob.

### What it does not do

Bloom is the one effect a setting can cost. It is a full-screen post chain, so it is reserved for the preset that means "give me everything" and is the first thing a slower machine should lose — and the graphics menu is the way out.

## How it is verified

- `npm run ci` — typecheck, 1472 client tests with coverage, production build; plus the server's own typecheck and 66 tests. Green on Node 22 and 24 (Node 26 is accepted by `engines`, but the Actions matrix does not run it).
- `npm run build:only && npm run audit:hidden` — loads the built game in headless Chromium at a desktop and a touch-phone viewport and reads the *computed* style of every hideable element: each `[hidden]` element must be `display: none`, and each of the fourteen hideable selector families must compute a display other than `none` when shown and `none` when hidden. That includes the play HUD layer, which must compute `display: none` at the title: it is built at boot, so without the `hidden` attribute it would composite a health bar and a CALLING… banner under the menus' translucent backdrops. It drives the menus, the account panel and — where WebGL2 exists — a real run, so the rule `tests/ui/hidden.test.ts` can only read in the stylesheet is measured in a browser. Not part of `npm run ci`: CI installs no browser and `playwright-core` ships none, so the probe takes one from `CHROMIUM_PATH` (default `/usr/bin/chromium`).
- Every push to `main` builds and deploys `dist/` to GitHub Pages automatically — the link at the top of this README is that build.
- The generator's invariants are tests, not hopes: no two buildings in one place, every neighbour inside the jump, every lift car in open air at every floor.
- **Nothing floats.** A union-find over every prop in the city — 11,736 of them — requires each one to reach the ground through a chain of touching boxes, and reports any island that does not, grouped by what kind of thing it is. V2.0.5 started from 508 such props and ended at none.
- **Every imported model is measured, not described.** `tools/models/bounds.ts` reads the glTF files directly, the level's declared sizes are generated from that, and a test fails if the two disagree by more than 2 cm.
- **Every ladder is climbed, not assumed.** The whole-city suite puts a player at the foot of each of the 368 ladder stacks, on whatever surface is really under them, and holds forward in the real collision world until they reach the top — plus a check that each ladder starts at the ground beneath it.
- The physics is compared against itself: the collision grid is held to the linear scan it replaced, over the whole city.

## Layout

```
src/
  core/       config, settings, math, version
  game/
    level/    the city generator, the models, surfaces, the lifts, level validation,
              environment.ts (the night the city is set in)
    physics/  the AABB solver and its broadphase
    player.ts the player state; pose.ts what the body is doing
  render/     the scene builder, the view, the player rig
  ui/         screens, the HUD, the settings panel
tools/        the texture generator
tests/        unit, integration, the invariants, and the authored district fixture
```

## License

UNLICENSED — all rights reserved.
