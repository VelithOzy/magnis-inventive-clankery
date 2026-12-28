# Magni's Inventive Clankery

A Foundry VTT module that gives the Pathfinder 2e inventor a new engine: you build up Charge with Overdrive checks and spend it on unstable actions, instead of rolling flat checks. It brings the class and its feats as compendiums, a console that shows your Charge and your actions, and automation for the checks, damage, saves and effects.

The rules are from "Inventor Retooled (Class Variant)" by lexchxn. This module describes them in its own words, so [buy the original](https://www.pathfinderinfinite.com/product/487947/Inventor-Retooled--Class-Variant) for the full text.

> This module was checked with automated tests and against the PF2e 8.7 source code, but it has seen little play in a live Foundry world so far. Make a backup of your world first. [Bug reports](https://github.com/VelithOzy/magnis-inventive-clankery/issues) help a lot.

<img src="docs/images/console.png" width="350" alt="The Charge console of a level 9 inventor: a brass gauge at 3 of 4 Charges, the damage bonuses, the Overdrive checks used this round, and the actions that feed and drain Charge.">

[Em português](#em-português)

## What you need

- Foundry VTT 14
- The Pathfinder Second Edition (PF2e) system, version 8.7 or newer

## Install

1. In the Foundry setup screen, open **Add-on Modules** and choose **Install Module**.
2. Paste this address into **Manifest URL** and choose **Install**:

   ```
   https://github.com/VelithOzy/magnis-inventive-clankery/releases/latest/download/module.json
   ```

3. Open your world and turn the module on under **Manage Modules**.

## First steps

**New inventor.** Drag "Inventor (Retooled)" from the compendium "Clankery Class and Features" onto the character sheet. You choose one of the official innovations as usual. If you use the official class instead, the module offers to convert it.

**Inventor you already play.** Press **Retool** in the header of the character sheet. You see what changes before you confirm. The innovation, its modifications and the feat choices stay, and the macro "Restore Official Inventor" brings the official items back.

**Feats.** Take a feat from the compendium "Clankery Feats" when it is there. For all other feats, use the official one.

**The Charge console.** Open it from the sheet header, from the token controls or with Ctrl+Shift+O. It also opens on its own when an encounter starts and on your turn.

The compendium "Clankery Manual" explains all of this inside Foundry, in English and Portuguese.

## How it plays

| Step | What you do | What you get |
|---|---|---|
| Build | Use an Overdrive action, normally one per round: Fiddling Movement, or the one that comes with your innovation. It ends with a Crafting check against the standard DC for your level. | 1 Charge on a success. A critical success also allows one more Overdrive action this round. |
| Hold | Keep some Charge. | 1 more damage on your Strikes for each Charge. |
| Spend | Use an unstable action such as Explode or Megavolt, and choose how much Charge to put into it. | Dice, area and other effects that grow with the Charge you spend. Every damage or healing roll of the action also gets 2 for each Charge you held. Its Strikes get 2 instead of 1. |

You can hold 2 Charges at level 1, 3 at level 3, 4 at level 7 and 5 at level 15. Every encounter starts at 0, and what is left at the end is lost. In an encounter, a critical hit with a Strike also gives 1 Charge.

An unstable action asks how much Charge to spend and shows what you get for it:

<img src="docs/images/spend-dialog.png" width="420" alt="The window for Explode with 2 Charges chosen on the dial: 6d6 + 6 fire damage, 1 of 4 Charges left, a choice between a 5-foot and a 10-foot emanation, and a choice of who does it.">

The chat card then has a saving throw row for each target:

<img src="docs/images/card.png" width="300" alt="The chat card of Explode: Charge spent, 2 of 3, a basic Reflex save with DC 27, and one row for each target with its result and a button to apply the damage.">

Three house rules go further than the original and are on by default: the bonus of 2 on every damage and healing roll of an unstable action, the same bonus on its Strikes, and the Charge from critical hits. The GM can turn each one off.

Some rules can be read in more than one way. [docs/RULINGS.md](docs/RULINGS.md) lists what the module does in those cases.

## Automation levels

The GM sets the level of each action in the **Clankery workshop**, a button in the module settings.

| Level | What the module does |
|---|---|
| Off | Posts the item card and leaves the rest to you. |
| Charge | Asks how much to spend, updates your Charge and posts a card with links for damage, saves and areas. You roll the damage and apply the effects. |
| Full (default) | Also rolls the damage, adds a saving throw row for each creature you target, and applies conditions and effects. |

In all levels the damage bonus from Charge is part of your Strikes (with Off, add the extra bonus of unstable Strikes by hand), and you can correct your Charge by hand on the console or on the sheet. The console can also undo your last action: it gives back the Charge and the uses that the module counts, and ends the Overdrive that the action lent to allies. It does not restore Hit Points or other effects.

## Exploration

You cannot build Charge outside encounters. For the two ways to use unstable actions there, turn on **Act as if holding** in the console and choose an amount:

- **2**, for an innovation that you keep ready while you explore. You can do this once per minute.
- **Any amount up to your maximum**, after 10 minutes of building up.

Your real Charge does not change. The module does not count the minutes.

## Settings

| Setting | Who | Default |
|---|---|---|
| Clankery workshop: automation levels and table rulings | GM | Full |
| Retool new inventors: offer to convert an official inventor that enters the world | GM | On |
| Turn start prompts: offer free actions such as Clockwork Celerity | GM | On |
| Construct shares Overdrive | GM | On |
| Deep Freeze is unstable | GM | On |
| Unstable bonus on every roll: healing, persistent and later damage too | GM | On |
| Unstable bonus on Strikes | GM | On |
| Charge on critical hits | GM | On |
| Pay before counting the bonus | GM | Off |
| At most two Overdrive checks per round | GM | Off |
| Overdrive check in Duo Dragon Kick | GM | Off |
| Free sea mines need Charge | GM | Off |
| Open the Charge console on its own | Each player | On |
| Charge gauge on the sheet | Each player | On |
| Animations | Each player | On |

The shortcut of the console is in **Configure Controls**.

## Works with

None of these is required.

- **[Trigger Engine](https://github.com/reonZ/trigger-engine)**: new nodes for its PF2e triggers, for example "Charge Gained", "Unstable Action Used" and "Modify Charge". See [docs/TRIGGERS.md](docs/TRIGGERS.md).
- **[PF2e Toolbelt](https://github.com/reonZ/pf2e-toolbelt)**: when its Target Helper is on, the saving throws of area damage appear there.
- **[PF2e Dailies](https://github.com/reonZ/pf2e-dailies)**: choose the allies of Ubiquitous Overdrive during daily preparations.

## For macros and other modules

```js
const { getCharge, useAction, HOOKS } = game.modules.get("magnis-inventive-clankery").api;

const actor = canvas.tokens.controlled[0]?.actor;
getCharge(actor); // { value: 2, max: 4 }, or null if the actor has no Charge
await useAction(actor, "megavolt"); // opens the usual dialog; false if it was not used

// Runs on every connected client.
Hooks.on(HOOKS.chargeGained, (actor, amount, value, max) => {
  console.log(`${actor.name} gained ${amount} and has ${value} of ${max}`);
});
```

The other functions and hooks are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Known limits

- The module does not move tokens. You move them yourself for leaps, pushes and Recoiling Relocation.
- It does not pick the creatures inside an area. Target them before you use the action, or press **Use my targets** on the card afterwards.
- It does not check everything an action needs. Being underwater, the order to the construct before it acts and the minutes between uses in exploration are up to the table.
- The PF2e system does not say which construct belongs to which inventor. The module looks for an actor with the construct and minion traits that belongs to the inventor's player. If there are several, it asks once, and the console has a button to change the answer. Link the companion's token to its actor (**Link Actor Data**), so that its Hit Points and effects are the same on the sheet and on the map.
- Undo gives back Charge and counters, and ends lent Overdrive. Heal damage and remove other effects by hand.
- A GM has to be connected when a player's action changes a creature that the player does not own.
- Characters with the inventor archetype keep the official rules unless you drag "Overdrive (Multiclass)" onto their sheet.
- Names from the rules stay in English in both languages: actions, feats, class features, skills, traits, conditions and damage types.

## Development

You need Node 22 or newer.

```
npm ci          install the compendium compiler
npm test        run the tests
npm run build   merge the languages, compile the compendiums and write dist/
```

To try a change, link or copy this folder to `Data/modules/magnis-inventive-clankery` and build it while Foundry is closed. See [CONTRIBUTING.md](CONTRIBUTING.md) before you send one.

## Credits and license

- Rules: "Inventor Retooled (Class Variant)" by lexchxn, on [Pathfinder Infinite](https://www.pathfinderinfinite.com/product/487947/Inventor-Retooled--Class-Variant). Please buy the original.
- Module: VelithOzy.
- Font: Stint Ultra Expanded by Astigmatic, under the [SIL Open Font License](assets/fonts/OFL.txt).

This is an unofficial project. It is not affiliated with or endorsed by lexchxn, Paizo Inc., Foundry Gaming LLC or the authors of the modules named above.

The code is under the [MIT License](LICENSE). The game rules and the names that belong to others are not part of it: see [NOTICE.md](NOTICE.md).

## Em português

Este módulo troca o motor do inventor do Pathfinder 2e. Você acumula Charge com testes de Overdrive e gasta em ações unstable, sem testes simples. A interface e o manual também estão em português do Brasil.

**Instalação**

1. Na tela inicial do Foundry VTT 14, abra **Add-on Modules** e escolha **Install Module**. Você também precisa do sistema PF2e 8.7 ou mais novo.
2. Cole este endereço em **Manifest URL** e escolha **Install**:

   ```
   https://github.com/VelithOzy/magnis-inventive-clankery/releases/latest/download/module.json
   ```

3. Abra o seu mundo e ative o módulo em **Manage Modules**.

**Primeiros passos**

- **Inventor novo:** arraste "Inventor (Retooled)" do compêndio "Clankery Class and Features" para a ficha.
- **Inventor que você já joga:** clique em **Converter** no cabeçalho da ficha. Você vê o que muda antes de confirmar, e a macro "Restore Official Inventor" desfaz a troca.
- **Talentos:** use os do compêndio "Clankery Feats" quando existirem lá. Para os outros, use os oficiais.
- **Console de Charge:** abra pelo cabeçalho da ficha ou com Ctrl+Shift+O.

O manual completo está no compêndio "Clankery Manual". As regras são de lexchxn: compre o [original](https://www.pathfinderinfinite.com/product/487947/Inventor-Retooled--Class-Variant) para ter o texto completo. Este é um projeto não oficial. O módulo passou por testes automáticos, mas ainda foi pouco usado num mundo real do Foundry: faça um backup antes.
