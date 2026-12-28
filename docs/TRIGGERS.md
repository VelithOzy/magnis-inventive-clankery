# Trigger Engine

With the [Trigger Engine](https://github.com/reonZ/trigger-engine) module active, this module adds its own nodes to the "PF2e Triggers Menu", plus six ready-made triggers. Without Trigger Engine nothing changes.

All nodes carry the tag "Inventive Clankery", so you can filter by it. "Inventor" below means an actor who has the Charge resource of this module.

## Events

Each event runs once, on the active GM's client. Changes made by hand on the sheet count too.

| Node | Starts when | Outputs |
|---|---|---|
| Charge Gained | Charge goes up | `target`, `amount`, `value` (Charge now), `max` |
| Charge Spent | Charge goes down for any reason, including the end of an encounter | `target`, `amount`, `value`, `max` |
| Overdrive Started | Charge goes from 0 to 1 or more | `target`, `value`, `max` |
| Overdrive Ended | Charge reaches 0 | `target` |
| Overdrive Check Rolled | The Crafting check for Charge is rolled | `target`, `outcome`, `gained`, `action` |
| Unstable Action Used | An unstable action is finished and paid for | `target`, `action`, `spent`, `held` (Charge before paying) |

- `target` is the inventor, with a token when there is one on the scene.
- `action` is the id of the action, for example `kinetic-strike`. It is empty for a check that came from no action.
- Overdrive Check Rolled runs before the Charge of that check is added. To work with the new total, use Charge Gained.
- Unstable Action Used has one input, `action`, to wait for a single action. The default is any.

Example: Unstable Action Used (`action`: Explode) → Create Chat Message.

## Conditions

Each one has the two layouts of the built-in conditions: two exits (true and false), or one exit and a `boolean` output. They are false for anyone who is not an inventor.

| Node | Inputs | True when |
|---|---|---|
| Has Charge | `target`, `compare` (=, >, ≥, <, ≤, ≠), `amount` | The comparison holds for the current Charge |
| Is in Overdrive | `target` | The inventor has at least 1 Charge |
| Can Overdrive | `target` | An Overdrive action is still free this round. Always true outside encounters |

Example: Turn Start → Has Charge (`compare`: =, `amount`: 0) → Create Chat Message.

## Actions

| Node | Inputs | Outputs and exits |
|---|---|---|
| Modify Charge | `target`, `mode` (add, spend, set), `amount` | `value` (Charge now), `changed` (what really changed, negative for a loss) |
| Use Clankery Action | `target`, `action` | Exits "Used" and "Not used" |
| Roll Overdrive Check | `target` | `outcome`, `gained` |

- Modify Charge stays between 0 and the maximum. Charge cannot go up outside an encounter. Spending more than there is spends what is left.
- Use Clankery Action opens the normal dialog for the player who owns the inventor, or for the GM if that player is offline. Requirements and costs apply as usual. A closed dialog, a missing requirement or no answer within 2 minutes leads to "Not used".
- Roll Overdrive Check asks the same user and applies the result. If no Overdrive action is left this round, or the roll is cancelled, `outcome` is null and `gained` is 0.

Example: Check Rolled → Compare Degree of Success (critical success) → Modify Charge (add 1).

## Values

| Node | Inputs | Outputs |
|---|---|---|
| Get Charge | `target` | `value`, `max`, `missing` |

It has no exits. Connect its outputs to the inputs of other nodes, for example `missing` to the `amount` of Modify Charge to fill the counter.

## Loops

A trigger that changes Charge causes new Charge events. To stop endless loops there is one rule:

> While a trigger started by one of our events is running, new events of the inventors it touches cannot start that trigger again, nor any trigger that led to it.

So "Charge Gained → add 1 Charge" adds 1 and stops. Other triggers still react, and the same trigger works again as soon as it has finished. A trigger that waits, for example for an answer or a delay, counts as running.

The rule covers only the six events above. Two setups can still loop, so avoid them:

- A built-in event that causes itself, such as Check Rolled → Roll Overdrive Check without a condition in between.
- A circle closed with the Execute Trigger node, because Trigger Engine does not wait for the trigger it starts.

## Ready-made triggers

They are in the folder "Magni's Inventive Clankery" of the triggers menu. All of them start disabled, and they cannot be edited. Enable the ones you like, or duplicate one to change it.

| Trigger | What it does |
|---|---|
| Announce full Charge | Posts a message when an inventor reaches their maximum Charge |
| Offer Fiddling Movement at zero Charge | On the inventor's own turn, after an unstable action spends the last Charge, asks the player whether to use Fiddling Movement. Only if an Overdrive action is still free |
| Warn about a frightful aura | An inventor with Charge and Explosive Leap who enters an enemy's Frightful Presence gets a reminder that they can leap out |
| House rule: critical hits refund Charge | A critical hit with the weapon innovation gives 1 Charge |
| Remind about Charge after the encounter | When Overdrive ends because the encounter is over, explains how unstable actions work until the next one |
| Ping the inventor when Overdrive starts | Pings the inventor's token for everyone on the scene |

To warn about another aura, duplicate that trigger and change `slug` in the Aura Entered node.

## Without our nodes

The same events are plain Foundry hooks, so the built-in On Hook Called event, macros and other modules can use them. Names and arguments are in [ARCHITECTURE.md](ARCHITECTURE.md), under `core/state.js`.
