# Contributing

Bug reports from real tables are the most useful thing you can send. Please use the [bug report form](https://github.com/VelithOzy/magnis-inventive-clankery/issues/new?template=bug_report.yml).

## Code

You need Node 22 or newer.

```
npm ci
npm test
npm run build
npm run validate
```

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the layers and what each file promises to the others. [docs/RULINGS.md](docs/RULINGS.md) has the rules decisions.
- Plain ES modules, without a bundler or runtime dependencies. A rule or a number has one home, in `scripts/core/rules.js` or `scripts/core/catalog.js`.
- `packs-src/features`, `feats`, `actions` and `effects` are written by `npm run generate`. Edit `tools/generate.mjs` instead of the JSON files.
- Every text needs the same key in `lang/parts/en` and in `lang/parts/pt-BR`. `npm run build` merges them into `lang/en.json` and `lang/pt-BR.json`.
- Add a test for the behavior you change.

## Text

Write rules in your own words. Never copy sentences from "Inventor Retooled", from Paizo books or from any other product, and do not attach pages of them to an issue.

## Privacy

`node tools/leakcheck.mjs` looks for e-mail addresses, home folder paths, keys and tokens, in your files and in every commit and tag. Run it before you push: what is only deleted in a later commit is still published. It also runs on every pull request. Set your commit e-mail to the [noreply address of your GitHub account](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address).

The check also expects VelithOzy as the author of every commit on `main`, so contributions are squashed into one commit that credits you in a `Co-authored-by` line.

## Releases

1. Change the version in `module.json` (`version` and `download`) and in `package.json`.
2. Add a section `## <version>` to `CHANGELOG.md`. It becomes the text of the release.
3. Push a tag `v<version>`. The release workflow runs every check, then publishes `module.json` and the zip.

A run that fails publishes nothing, so you can run it again. If the fix needs a commit, delete the tag on GitHub and push it again on that commit.
