# Changelog

## 0.10.2

- House rule: Oil Fire no longer needs a grabbed creature. Any creature within your reach will do. If you have it grabbed, a successful save still ends the grab. A grab that PF2e records as someone else's stays.

## 0.10.1

- An Overdrive check that you roll from the Crafting link in the text of an action now gives its Charge too, and uses one of the round's Overdrive actions. Before, only the check that the Use button rolls did.
- A successful Overdrive check outside an encounter now says why it gives no Charge.

## 0.10.0

Changes after the first session of play. Items that are already on a character get the new texts on their own.

- House rule: in an encounter, a critical hit with a Strike gives 1 Charge, whatever the innovation. It arrives after the damage roll. Strikes of the construct companion count too. Setting: Charge on critical hits.
- House rule: every damage or healing roll of an unstable action gets 2 per Charge held, once per roll. That adds healing, persistent damage, burning ground, the shocks of Electrify Armor and sea mines. Setting: Unstable bonus on every roll. It replaces the setting for Oil Fire.
- House rule: Strikes made as part of an unstable action get 2 damage per Charge held instead of 1. Setting: Unstable bonus on Strikes.
- On the character sheet, our actions show their own image and only one Use button, also with PF2e Toolbelt active.
- The number of actions on our buttons and cards follows the item, so a table that edits an action sees its own cost.
- Trigger Engine: the six ready-made triggers are gone. The nodes stay. Copies that you made of a trigger stay too: delete a copy of "critical hits refund Charge", or those hits give 2 Charges.

## 0.9.0

First public version, for Foundry VTT 14 and PF2e 8.7 or newer. It was checked with automated tests and against the PF2e 8.7 source code, but it has not been tried in a live Foundry world yet. Make a backup of your world first, and please [report](https://github.com/VelithOzy/magnis-inventive-clankery/issues) what goes wrong.

- Charge as a resource of the inventor. It starts each encounter at 0, is lost at the end, and adds damage to Strikes while you hold it.
- Overdrive checks after Overdrive actions, with the limit per round and Hero Point rerolls.
- Compendiums with the class, its features, feats, actions, effects, macros and a manual in English and Brazilian Portuguese.
- Retool: converts an official inventor to the Charge version, and back.
- Charge console with every action of the inventor, an undo button and a mode for exploration.
- Three automation levels for each action, and settings for the rules that tables read in different ways.
- Optional support for Trigger Engine (nodes and six triggers), PF2e Toolbelt (Target Helper) and PF2e Dailies.
