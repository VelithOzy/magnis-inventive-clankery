# Architecture

Foundry VTT 14, PF2e 8.7.2+. Plain ES modules, no bundler. English and Brazilian Portuguese.

## Vocabulary

| Word | Meaning |
|---|---|
| Charge | The resource. PF2e `SpecialResource`, slug `clankery-charge`, stored on the "Overdrive" feature |
| held (`H`) | Charges held when an action is declared |
| spent (`n`) | Charges expended on the action; effects scale with it |
| cost | Charges that leave the counter: `n`, or 1 with Unstable Redundancies |
| inventor | an actor for which `getCharge(actor)` is not null |

## Layers

```
scripts/constants.js            ids, hook names, t()
scripts/core/                   rules and state
  rules.js  catalog.js  ids.js  PURE. No Foundry globals. Unit tested.
  settings.js                   settings, automation levels
  state.js                      Charge, round counter, loans to allies, undo; the only writer of Charge
  gm.js                         changes to actors of other players, on the GM client
  effects.js                    PURE factories of PF2e effect sources
  ops.js                        applies consequences() to a target
  lifecycle.js                  combat start/end, turn start/end, rest, reroll, overdrive effect sync
scripts/flow/                   what happens when an action is used
  use.js                        useAction(): validate, prompt, freeze, run handler, commit, check
  overdrive.js                  Overdrive checks
  requirements.js               `needs` and innovation checks, companion/innovation lookup
  companion.js                  asks which construct is the companion
  damage.js                     damage rolls outside Strikes, and areas with a basic save
  area.js strikes.js support.js reactions.js mortar.js mines.js   handlers
  saves.js                      save rows on cards, riders, Toolbelt bridge
  retool.js                     converts an official inventor and back
scripts/ui/                     console, dialogs, chat cards, sheet gauge, workshop (automation settings)
scripts/integrations/           trigger-engine.js, toolbelt.js, dailies.js
scripts/main.js                 calls register() of each file, then exposes the public API at init
packs-src/                      JSON sources; tools/build.mjs compiles them into packs/
lang/parts/<lang>/*.json        one file per area; tools/build.mjs merges them into lang/<lang>.json
```

Every file with hooks exports one `register()` function that `main.js` calls at top level (before `init`). Importing a file must have no side effect, so tests can import it in Node with a mocked `globalThis`.

## Contracts

### core/settings.js
- `register()`; `setting(key)` returns the value, or the default when settings are not available (tests).
- World settings: `automation` (Object `{[entryId]: "off"|"charge"|"full"}`), `autoRetool` (Boolean, true), `hardCap` (false), `strictOrder` (false), `duoDragonCheck` (false), `shareWithConstruct` (true), `deepFreezeUnstable` (true), `unstableBonusAll` (true), `unstableStrikes` (true), `critCharge` (true), `strictMines` (false), `turnPrompts` (true).
- Client settings: `consoleOpen` (true, open the console on own turn or combat start), `consolePosition` (Object), `motion` (true), `sheetGauge` (true).
- `automationMode(id)` returns `"off" | "charge" | "full"`; the default is `"full"`.
  - `off`: only posts the item card. Charge is not touched.
  - `charge`: prompts, spends or gains Charge, posts the card with links and buttons. The player rolls.
  - `full`: also rolls damage, finds targets, applies effects.
- `setAutomationMode(id, mode)`, `resetAutomation()`.

### core/state.js
- `getCharge(actor)` → `{value, max} | null` (sync). `isInventor(actor)`, `inOverdrive(actor)`.
- `modifyCharge(actor, delta, {force}?)` → `Promise<{value, max, delta}>`. Clamped. Gains outside an active encounter are ignored unless `force`.
- `setCharge(actor, value, options)` same rules, absolute.
- One writer: PF2e stores Charge as an absolute number, so two clients that write at the same time would lose a change. Every change runs in order on the client of `playerOf(actor)`. The player's own changes need no request. Other clients ask it with the query `magnis-inventive-clankery.charge`, and write by themselves when it does not answer in 6 seconds. The player's client refuses a request older than 3 seconds, so that no change counts twice.
- `getRound(actor)` → `{key, used, crit, limit, remaining}` for the inventor's current round (from `flags[MODULE_ID].round`, a stale key counts as 0 used). Outside combat `limit` is `Infinity`.
- `useOverdriveSlot(actor, amount = 1)`, `markCrit(actor, value)`.
- `activeCombatant(actor)` → combatant in a started combat, or null. With several, the encounter in `flags[MODULE_ID].combat` counts, else the newest: an old encounter that stays open in the tracker does not matter. `responsibleUser(actor)` → the one user who should react to an event: active GM, else first active owner. `isResponsible(actor)`. `playerOf(actor)` → user who should see prompts: active non-GM owner (assigned character first), else active GM.
- `remember(actor)` → the Charge and every counter of the module: `round`, `redundancies`, `mines`, `mortar`, `reaction`, `answered`, `loans`. `snapshot(actor, label, before = remember(actor))` stores that in `flags[MODULE_ID].undo`, and `undo(actor)` restores it. One level. A new counter flag has to be added to `COUNTERS`.
- Undo does not restore Hit Points or effects, except that it ends the Overdrive that the action lent. When `undo` becomes null, strikes.js drops a Strike that still waits for its damage.
- Loans (Overdrive Ally, Shared and Ubiquitous Overdrive): `flags[MODULE_ID].loans` of the inventor lists the open ones as `{id, entryId, spent}`. The list decides.
  - `openLoan(actor, loan)`, `endLoan(actor, id)`: ending a loan gives back `spent - 1` once, however many allies had it.
  - lifecycle.js ends a loan when its last effect is deleted, and deletes the effects of loans that are not in the list. The end of the encounter, a rest, an undo and a restore only have to change the list, also for allies outside the initiative.
  - `loanEffects(inventor)` finds the effects on every actor of the world, of placed tokens and of encounters.
- Hooks (constants.HOOKS) are fired by **lifecycle.js** from `updateItem`, on every client, so manual edits on the sheet also count: `chargeChanged(actor, {value, previous, max, userId})`, `chargeGained(actor, amount, value, max, userId)`, `chargeSpent(actor, amount, value, max, userId)`, `overdriveStarted(actor, value, max, userId)`, `overdriveEnded(actor, userId)`.
- With `critCharge` on, lifecycle.js gives 1 Charge when the damage message of a critical Strike appears. It looks for a critical attack roll of the same creature with the same weapon, made in this encounter and not counted yet, and keeps the ids of the counted ones in `flags[MODULE_ID].critHits`.
- `overdriveCheck(actor, outcome, gained, sourceId, userId)` is fired by lifecycle.js on every client when the message of an Overdrive check is created, before its Charge is added.
- `unstableUsed(actor, entryId, spent, held, userId)` is fired by lifecycle.js on every client from `updateActor`, when useAction() writes `flags[MODULE_ID].lastUse = {id, entryId, spent, held}`.
- `turnPrompt(actor)` is fired only on the client of `playerOf(actor)` when an inventor's turn starts, after Charge was regained, unless `turnPrompts` is off. support.js offers the free actions there.

### core/gm.js
- `register()` adds `CONFIG.queries["magnis-inventive-clankery.run"]`.
- `runAsOwner(actor, op, data)`: runs `op` locally if the user owns `actor`, else asks the active GM. Returns the op result, or `null` with a notification when no GM is active.
- Ops are registered with `registerOp(name, async (data, {user, actor}) => result, {allow})`. The sender must own the inventor in `data.sourceUuid`, and `allow(data, {actor, source})` decides if that inventor may cause the change to `actor`. An op without `allow` runs only for owners.
- The GM client reads what it can from its own data instead of the request:
  - `lend-overdrive`: the amount comes from the open loan of the inventor. Refused for more allies than the action helps, for the same ally twice and for anyone who is not an ally.
  - `heal`: target and amount come from the message of the inventor's last Searing Restoration. Refused above what its dice can roll.
  - `repair`: only the construct companion, after a Haphazard Repair, and only by an amount that the action can give.
  - `bleed-check`: only for the creature on the button of the card.
  - `heal`, `repair` and `bleed-check` mark the message with `claim()`, so each use counts once.

### core/effects.js (pure)
Factories return PF2e effect item sources (`{type:"effect", name, img, system:{slug, description, rules, duration, tokenIcon, badge, ...}, flags}`): `overdriveEffect({value, max})`, `companionOverdriveEffect({value})`, `allyOverdriveEffect({value, shared, originUuid, loan})`, `speedPenaltyEffect({feet, rounds, name})`, `conditionEffect({slug, value, rounds, until, name})`, `megatonEffect({spent, cost, bonus, predicate})`, `reachEffect({feet, itemId, cost, bonus, predicate})`, `strikePrimerEffect({cost, bonus, predicate})`, `quickenedEffect({kind})`, `electrifyEffect({spent, dice, bonus})`, `geobukseonEffect({spent})`, `searingImmunityEffect()`, `aidPreparedEffect({allyName, allyUuid, crit})`.

### core/ops.js
- `applyConsequences(targetActor, ops, {sourceActor, entry})`: executes the list from `rules.consequences()`. It runs on the client of an owner of the target, because only they roll its save.

### Held Charge while a Strike is pending
The feature "Overdrive" has the FlatModifier: `@actor.system.resources.clankeryCharge.value + @actor.flags.system.clankery.held`, selector `strike-damage`, slug `overdrive`. `flags.system.clankery.held` is 0 by an ActiveEffectLike rule on the feature. When an Unstable Strike spends Charge before its damage is rolled, the temporary effect on the actor adds `cost` to `flags.system.clankery.held` (ActiveEffectLike, mode `add`), so the total stays at `H`. It also keeps the roll option `self:effect:overdrive-success` on, because the official modifications test it and the last Charge may be gone. With `unstableStrikes` on, and only if Charge was spent, the effect also has a FlatModifier `unstable-strike` of `H` for the attack of the action. The effect is deleted after the damage roll, on a miss, or at the end of the turn.

### flow/use.js
- `useAction(actor, entryId, {event, item, virtual, trigger}?)` → `Promise<boolean>`. The only entry point (console, sheet, chat card, macros, API).
- `virtual`: `{held}` for exploration use; the counter is never touched.
- `registerHandler(name, {prepare?, run})`:
  - `prepare(ctx)` → `false` to abort, or `{fields, performers, areas, preview}` to extend the dialog.
  - `run(ctx)` → `false` if cancelled (Charge is not spent), else `{modifiers?, deferCheck?}`.
- `ctx`: `{actor, entry, item, token, mode, event, held, max, level, dc, spent, cost, redundancies, bonusHeld, area, performer, performerToken, fields, virtual, trigger, commit(), rollback()}`. `dc` is the class DC. `bonusHeld` is the Charge used for damage bonuses (`held`, or what is left after paying with `strictOrder`).
- Order: mode off → post item card; ask for the companion if several qualify; requirements; `prepare`; dialog; freeze (`before = remember(actor)`); `run`; `commit()` if the handler did not; Overdrive check if `entry.overdrive`, a slot is free and not `deferCheck`; write `lastUse` if the action was unstable.
- From the freeze to the payment no other action of the same actor can spend Charge, so two open windows cannot count the same Charge.
- `commit()` stores the snapshot, also when nothing is paid, then pays. `rollback()` gives the Charge back and restores the earlier snapshot. Exploration uses do neither.
- `registerHandler` calls live inside each handler file's `register()`.

### flow/overdrive.js
- `rollOverdriveCheck(actor, {entry, modifiers = [], item, event})` → `{outcome, gained, crit} | null`. Rolls Crafting against `standardDC(level)`, posts the system check message with roll option `clankery:overdrive-check` and `identifier` `magnis-inventive-clankery.overdrive.<randomID>`, applies `overdriveResult()`, uses a slot, records `flags[MODULE_ID].lastCheck = {identifier, outcome, gained, crit, entry}` on the actor for rerolls. The rolls of the same actor wait for each other, so that each one sees how many actions the round has left. Results are applied in a queue of their own, so a check from a link does not wait for an open roll window.
- The `@Check` links in the item texts carry the roll options `clankery:overdrive-check` and `clankery:source:<entryId>`. The system rolls them, so `markLinkedCheck(message)` gives their message our identifier (`….overdrive.link.<randomID>`) in `preCreateChatMessage`, unless the user does not own the inventor, the round has no Overdrive action left or the automation of the action is off. `applyLinkedCheck(message)` then applies the result and stores an undo snapshot, on the client of the user who rolled.
- `reapplyReroll(message)`: called by lifecycle when a rerolled check with our identifier appears; applies only the difference.

### flow/companion.js
- PF2e does not link a construct companion to its inventor. `requirements.getCompanion(actor)` → the actor in `flags[MODULE_ID].companion`, else the only candidate, else null. Candidates are actors with the construct and minion traits that belong to the inventor's player.
- `ensureCompanion(actor)` asks once when several qualify. `chooseCompanion(actor)` always asks; the console has a button for it.
- `endSharedOverdrive(companion)` removes the bonus from a construct that is no longer the companion, or whose inventor went back to the official class.

### flow/damage.js
- `rollFormula(formula, {speaker, title, note, flags})` and `postDamage({actor, token, item, entry, formula, kind, options, note, flags})` use the system's DamageRoll, so the message gets its damage buttons.
- `postArea(card, {mode, formula, dc, template, notes, buttons, inventor})`: the card of an area with a basic save. `card` comes from `cardOf(ctx)`. In `full` mode the damage message carries `flags[MODULE_ID].cardId`, and the Apply button of a save row looks for the damage by that id.

### ui/dialog.js
- `promptSpend(ctx, {options, areas, performers, fields, preview, canRedundancies})` → `null | {spent, redundancies, areaIndex, performerIndex, fields}`.
  - `options`: legal Charge amounts (numbers). A single option hides the dial. `[0]` means no Charge is involved.
  - `areas(spent)` → list of `{type, distance}`. `performers`: `[{id, name, img}]`.
  - `fields`: `[{name, type: "select"|"checkbox"|"number", label, hint?, options?: [{value, label}], value, min?, max?}]`.
  - `preview(spent, state)` → list of `{label, value}` lines, recomputed on every change.
- `promptChoice({title, hint, options: [{value, label, img?, hint?}]})` → value or null.

### ui/card.js
- `postCard({actor, token, item, entry, title, subtitle, body, stats, buttons, saves, spent, held})` → ChatMessage.
  - `body`: trusted HTML string with PF2e inline links (`@Check`, `@Damage`, `@Template`). `stats`: `[{label, value}]`.
  - `buttons`: `[{action, label, icon, data, audience: "owner"|"gm"|"all"}]`.
  - `saves`: `{statistic, dc, basic, entryId, spent, targets: [tokenUuid], results, bonus?, sourceUuid?}`. `sourceUuid` is the inventor when the companion acts. Read a result with `foundry.utils.getProperty(results, tokenUuid)` → `{outcome, total}`: the dots of the uuid make updates nest it.
  - Flags: `flags[MODULE_ID] = {card: true, actorUuid, entryId, spent, held, buttons, saves, done: []}` and `flags.pf2e.origin` = `item.getOriginData()` with `"origin:action:slug:use-action"` added, so Toolbelt and Trigger Engine see a real use.
- `registerCardAction(name, async ({message, data, actor, event, button}) => {})`. Buttons use `data-clankery-action`. Permission is checked in the handler, not only by hiding.
- The card is rendered from flags in `renderChatMessageHTML`; the stored `content` is a readable fallback for when the module is disabled.

### ui/console.js, ui/sheet.js, ui/workshop.js
- `ClankeryConsole.open(actor?)`, `.close()`, `.toggle(actor?)`. ApplicationV2, one instance.
- `sheet.js` swaps the plain resource row for a small gauge. On the character sheet, the rows of our actions show the image of the item and one Use button; `clankery.css` hides the ones that the system and PF2e Toolbelt add.
- `gauge.js` `actionGlyph(entry, item?)` shows the cost of the item, so an edited item shows its own number of actions. Without an item it shows the cost in the catalog.
- `workshop.js`: GM window with the automation level of every usable entry and the table rulings.

### flow/retool.js
- `canRetool(actor)`, `isRetooled(actor)`, `retool(actor, {confirm = true, notify = true})`, `restore(actor)`. Swaps items by `sourceId` using `catalog.official`, keeps `system.location`, `system.level.taken` and `sort`, and stores the removed sources in `flags[MODULE_ID].retool`.

### Public API
`game.modules.get("magnis-inventive-clankery").api = {getCharge, modifyCharge, setCharge, useAction, rollOverdriveCheck, openConsole, retool, restore, undo, CATALOG, HOOKS}`.

## Item conventions
- `flags["magnis-inventive-clankery"].action = <entryId>` on every item of ours.
- Slugs match the official ones for replaced content, so prerequisites and predicates keep working.
- Descriptions are `@Localize[CLANKERY.Item.<entryId>]`. Names stay in English.
- Text is original wording. Never copy sentences from the source product or from Paizo books.

## Tests
`npm test` runs `node --test`. `tests/helpers/foundry.js` installs a small mock of the Foundry and PF2e globals. A query runs as the user who is asked, and document hooks also run on the clients that take part, so a test can cover two clients. `tests/integration.test.js` loads the real `main.js` and plays whole actions, with only the player's answers and the dice scripted.
