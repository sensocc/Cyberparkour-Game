# Cyberparkour — Kanban board

The single place where planned, in-flight and finished work lives.

**Rules of the board**

- **Three columns only:** To-Do, In Progress, Done.
- **Within a column, smaller work sits higher.** Sort by effort tier — `S` → `M` → `L` → `XL` —
  and within a tier by relative size. A board you can read top-down is a board you will use.
- **Every item carries a type:** `QoL` · `Graphics` · `Gameplay` · `Quests & Activities` ·
  `Online` · `Miscellaneous`.
- **Claims about current behaviour are measured, not remembered.** Where an entry says something
  is missing or broken, the number beside it came from the built city or the running game.

**Effort scale**

| Tier | Means |
| --- | --- |
| `S` | Under half a day — a fix, a tweak, one function. |
| `M` | A day or two — a feature slice, a pass over one system. |
| `L` | Most of a week — a system with its own tests and its own edge cases. |
| `XL` | Multi-session, cross-cutting — infrastructure, netcode, a new subsystem. |

**Last updated:** 2026-12-10 · V2.5.6 on `feat/account-buttons-in-main-menu`

---

## To-Do

Ordered smallest effort at the top.

| # | Item | Type | Effort | Notes |
| --- | --- | --- | --- | --- |
| 1 | Google sign-in | `Online` | `L` | Requested for V2.5.6 and **shelved**: Google OAuth needs a client ID/secret from a Google Cloud project, which only the project owner can create. Also needs an `email` column (none exists) and `password_hash` relaxed to nullable for Google-only accounts. Decision already made: key the account on Google's subject ID and always create a fresh account, never auto-linking by email. |
| 2 | Audit remaining `display` + `hidden` pairings | `QoL` | `S` | The global `!important` rule now covers every case, but no test proves the *rendered* result in a browser - jsdom cannot, so the guarantee rests on reading the stylesheet. A one-off Playwright pass over each hideable panel would close that gap. |
| 3 | Error classification is too coarse | `Online` | `S` | Every failure in `AccountClient.request()` collapses to `network` — a CORS rejection, a TLS error, an aborted request and a DNS failure all read "Cannot reach the server." That message was *correct but unhelpful* in V2.5.4: it told the player the server was unreachable when the request had never left the page. Distinguishing at least abort/timeout from a genuine transport failure would have shortened the hunt. |
| 4 | Client tests must use browser-shaped stubs | `Miscellaneous` | `S` | The suite injected arrow functions everywhere, and an arrow ignores `this` — so the `Illegal invocation` bug was invisible in jsdom for two versions. Any injected platform global (fetch, AudioContext, WebGL) should be stubbed as a method-sensitive object, not an arrow. |
| 5 | Rate-limit tuning + lockout | `Online` | `S` | The API allows 20 requests/minute per IP, which is a blunt instrument behind a proxy: one shared NAT can starve a household, and a single account can still be tried 20 times a minute. Per-login backoff and a longer lockout are the next step now that accounts are real. |
| 6 | Password reset | `Online` | `M` | There is no way to recover an account. Needs an outbound mail path, which is why it is not in V2.5.2 rather than an oversight. |
| 7 | Balcony railings | `Graphics` | `S` | 89 balcony decks, **0 railings**. A balcony with no edge is a ledge you fall off by accident rather than by choice. |
| 8 | Real domain for the API | `Miscellaneous` | `S` | HTTPS runs on `178-128-198-125.sslip.io`, a wildcard-DNS name that exists only because it encodes the IP. A certificate on a real hostname needs an A record pointing here, then one `certbot --nginx` run. |
| 9 | PostgreSQL backups | `Miscellaneous` | `S` | Nothing backs up the `cyberparkour` database. `pg_dump` on a timer plus off-box retention, before there is data worth losing. |
| 10 | Per-district palettes | `Graphics` | `M` | The city shares **9 concrete tints and 9 neon tints** across a kilometre. Districts should read as different neighbourhoods, not one palette at different heights. |
| 11 | Skybridges over streets | `Graphics` | `M` | **0 exist.** There are 51 roof gangways, but nothing crosses a street at mid-height, so the space between ground and roof is empty. |
| 12 | Alley network through courtyards | `Gameplay` | `M` | **38 courtyards**, each walled with its own scaffold. They are isolated pockets rather than a walkable ground-level network. |
| 13 | More time trials | `Quests & Activities` | `M` | Three exist. The gate/star machinery is built and generalises — this is content, not systems work. |
| 14 | Save/Load Function | `QoL` | `M` | Only settings and the best time persist today (`cyberparkour.settings.v1`, `cyberparkour.best-time.v1`). Run progress — quest state, shards taken, checkpoints, position — is lost on refresh. |
| 15 | Database migration tooling | `Miscellaneous` | `M` | The database is created but empty; there is no migration story yet. Needed before the first accounts/saves table so schema changes are reproducible. |
| 16 | Second quest line | `Quests & Activities` | `L` | One quest today: the cat, ten shards, five checkpoints, the return trip. The NPC and goal machinery exists; a second giver with its own chain would double the game. |
| 17 | Cloud saves (server-side progress) | `Online` | `L` | Persist run progress per account. Accounts now exist (V2.5.2), so this builds on a real identity and a real session rather than a placeholder. |
| 18 | 4-player Multiplayer co-op | `Online` | `XL` | The largest item on the board. Needs the database and accounts above, deterministic netcode, and a rebuild of the simulation's assumptions (one player, one camera, one run clock). The city is deterministic from a seed and a Fastify + WebSocket server is live — the two things in its favour. |

---

## In Progress

Nothing in flight. V2.5.5 shipped.

Nothing in flight. V2.5.6 shipped.

| # | Item | Type | Effort | Notes |
| --- | --- | --- | --- | --- |
| — | *—* | | | |

---

## Done

Newest first within each tier.

| # | Item | Type | Effort | Shipped |
| --- | --- | --- | --- | --- |
| 1 | Mobile lift bar no longer overflows the screen | `QoL` | `S` | V2.5.1 — was a 9-row column needing ~700 px on a 390 px screen; now a 176×44 row, measured inside an 844×390 viewport. |
| 2 | Lift simplified to UP / DOWN | `QoL` | `S` | V2.5.1 — nine floor keys replaced by two directions; only the directions that actually move the car are offered. |
| 3 | R at the cat no longer restarts the run | `Gameplay` | `S` | V2.4.2 — the key is inert inside the cat's reach and works everywhere else. |
| 4 | Play HUD no longer freezes after a restart | `QoL` | `S` | V2.4.2 — `lastGameHud` was not reset with the clock it is compared against. |
| 5 | A restart runs one loop, not two | `Gameplay` | `S` | V2.4.1 — `stop()`+`start()` inside a frame left two rAF chains, so every delta applied twice. |
| 6 | HUD regression test actually tests the fix | `Miscellaneous` | `S` | V2.4.3 — the test asserted on the run clock, which read 0 either way; it now counts HUD draws and fails without the fix. |
| 7 | Street furniture pass | `Graphics` | `M` | V2.4.0 — kerb, bench, tree, hedge, car, bollard, bin, cone; 3,458 pieces. |
| 8 | Streets redesigned with zone identity | `Graphics` | `M` | V2.5.0 — every road furnished from its plot's zone (industrial / civic / commercial / residential); quarter-turn prop rotation; 4,198 pieces, 1,799 solid. |
| 9 | Street-level signage and neon | `Graphics` | `M` | V2.5.0 — **575** sign-like props under 8 m (previously the city had none below the roofline). |
| 10 | Walkable lanes guaranteed | `Gameplay` | `M` | V2.5.0 — per-slot cross-section rule; mean lane 5.41 m, narrowest 2.20 m, **0 of 10,240** road samples blocked. |
| 11 | Player body, cat model, volumetric light | `Graphics` | `M` | V2.3.0 — capsule limbs, a real cat, additive light shafts. |
| 12 | Ladder air-catch and two-way climbing | `Gameplay` | `M` | V2.2.5 — catch from a wall-run, climb up and down, jump off. |
| 13 | Directional pointer with elevation | `QoL` | `M` | V2.2.6 / V2.2.7 — the HUD arrow shows the way *and* whether the target is above or below. |
| 14 | Ladder system made reliable | `Gameplay` | `L` | V2.0.2 — hand-over, blocked-climb release, buried tops, all measured. |
| 15 | Interpenetration pass | `Graphics` | `L` | V2.0.1 — nothing stands inside anything else. |
| 16 | Generated city with a skyline | `Graphics` | `L` | V2.0.0 — a kilometre square, one building per cell, core-to-edge height gradient. |
| 17 | Dev server provisioned | `Miscellaneous` | `L` | 2026-11-29 — Ubuntu 24.04.5 at `178.128.198.125`: Node 22.23.5, TypeScript 7.0.2, Fastify 5.12.8, `@fastify/websocket` 11.3.7, PostgreSQL 16.15, Nginx 1.24.0, certbot 2.9.0. API on `127.0.0.1:3000` behind Nginx with WSS; ufw allows 22/80/443 only. |
| 18 | Account system (register / login / logout / username) | `Online` | `L` | V2.5.2 — Fastify + PostgreSQL 16 + Argon2id, server-side sessions (SHA-256 token in the DB, `HttpOnly`/`SameSite=None`/`Secure` cookie). UID and default username generated by PostgreSQL inside one INSERT; unique index on `lower(login)`. Verified against the live server: `000000001`/`user1`, duplicate rejected, logout invalidates, re-login returns the renamed account. |
| 19 | Account UI fixed | `Online` | `M` | V2.5.3 — six defects, six causes: the panel was a bare `.panel` so it was unclickable (needs `.screen` for `pointer-events`); `.account__view { display: grid }` outranked `[hidden]` so all four views stacked; `setAccount(null)` called `onBack()` so the boot session check navigated away; the buttons were on the title screen instead of the pause menu; and **`DomInput` preventDefault'd every bound key for the whole session**, so the forms could be clicked but not typed into — `password` lost its `a` and `s`. Plus: one error element shared by four views (only the last could show it), no Enter-to-submit, `type="login"` on the login field, and reopened forms holding the previous attempt's password. Eight tests pin the rules. |
| 20 | Registration connects to the server | `Online` | `S` | V2.5.4 — three causes, all in `AccountClient`. **(1)** `globalThis.fetch` was stored and called as `this.fetchImpl(...)`; a method call on a captured `fetch` throws `TypeError: Illegal invocation`, which `request()` reported as "Cannot reach the server". Proved in the deployed page: a detached call returns 200, a method call throws. **(2)** `content-type: application/json` was sent on the bodyless logout POST, which Fastify rejects with `FST_ERR_CTP_EMPTY_JSON_BODY`; the swallow hid it, so the player looked logged out while the server session survived. **(3)** No request timeout, so a hung fetch left the form disabled for ever. curl from the live origin was 200 throughout — the API was never the problem. |
| 21 | Username editor hidden until Edit | `QoL` | `S` | V2.5.5 — `.account__editor { display: grid }` defeated `[hidden]`, because an author `display` outranks the UA's `[hidden] { display: none }` regardless of specificity. Fixed as a class, not an instance: one global `[hidden] { display: none !important }` and the ten per-element rules it replaces are deleted. Pinned by a test that reads `style.css`, because jsdom applies no stylesheet and computes `display: grid` either way. Also: Confirm now closes the editor immediately rather than waiting for the server. |
| 22 | Account buttons in the main menu too | `QoL` | `S` | V2.5.6 — the four entries were single nodes owned by the pause menu, and a DOM node has one parent, so they could not be duplicated. One `accountButtons()` factory now builds a set per menu; both call the same methods and `setAccount` updates every set in one loop. That exposed a navigation bug: login/register/logout ended with `showPause()`, which dropped a player who signed in from the title screen onto a "PAUSED" screen with no run behind it — all three now call `goBack()`. The old "no account buttons on the title screen" test was updated to the new invariant rather than deleted. |

---

## How this board is used

Read it **before** starting work: it is the current answer to "what is left and what is next".
Edit it **after** finishing work — and again if scope changes mid-task — so it never describes a
state that no longer exists. The standing instruction is in `AGENTS.md`.
