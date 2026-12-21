# Homebrew formula (template)

`modelmover.rb` installs the Model Mover command line from its npm package. Nothing is published
from here; to release a version:

1. Publish the package to npm (`npm publish` at the repository root; `npm pack --dry-run` shows what
   goes in: `bin/`, `src/`, `web/`, `docs/help/`, `docs/platforms.md`, `NOTICE`, `LICENSE`,
   `README.md`).
2. Point the formula at that version and its checksum:
   ```sh
   VERSION=1.1.0
   curl -sL "https://registry.npmjs.org/modelmover/-/modelmover-$VERSION.tgz" | shasum -a 256
   ```
   Put the URL and the checksum in `url` and `sha256`.
3. Copy the formula into a tap repository (for example `chrispmonkey/homebrew-tap`, as
   `Formula/modelmover.rb`), then check it:
   ```sh
   brew install --build-from-source chrispmonkey/tap/modelmover
   brew test modelmover
   brew audit --strict --online modelmover
   ```

Users then install and update with `brew install chrispmonkey/tap/modelmover` and `brew upgrade`.
The desktop app is distributed separately (GitHub Releases); see the README's "Desktop app".
