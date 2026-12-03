# Publishing a Kem market index

A tiny marketplace can be published as a static directory over HTTPS. Run the generator with the npm package names you want to include.

```powershell
node scripts/generate-market-index.mjs --title "My plugin catalog" --out-dir ./public --icons-dir ./market-icons @example/player example-tools
```

The registry defaults to npm. Use `--registry https://packages.example.com/npm/` for a custom HTTPS registry. The generator records the selected registry on every install target. A release is eligible when its package metadata contains `kem: { manifest: './manifest.json', configuration?: './config.json' }` and the referenced `manifest.json` inside the release tarball declares `id`, `apiVersion: 1`, and a package-relative `host`. Packages and releases marked `private: true` are skipped. Item titles, descriptions, category, and tags come from the selected public release's `manifest.json` or public npm metadata. `--title` sets the optional top-level source title.

`--icons-dir` is optional. Place local PNG files named `<plugin-id>.png` in the directory. The generator copies matching files to `public/icons/<plugin-id>.png` and adds `"icon": "icons/<plugin-id>.png"` to those items. A missing file leaves that plugin without an icon. A matching file must have a PNG signature and be at most 256 KiB. Serve `index.json` and the generated `icons/` directory together. The market UI resolves each icon path relative to the index URL and shows its default icon if the image is unavailable.

## Format 1

The top-level JSON object contains `format: 1`, an `items` array, and an optional `title`. Each item has `id`, `name`, `title`, `description`, `versions`, and optionally `icon`. Titles and descriptions are plain text. `icon`, when present, must be exactly `icons/<plugin-id>.png`. Each version has `id`, `name`, `version`, `registry`, and `apiVersion`. The first two fields match the parent item, and `version` is an exact semantic version. A version can include `metadata` with any of these display-only fields. The generator reads `author` from npm author metadata, `unpackedSize` in bytes from `dist.unpackedSize`, `publishedAt` from `time[version]`, and `updatedAt` from `time.modified`. Both timestamps use UTC ISO 8601. Existing format 1 indexes without `metadata` remain supported.

Add the deployed HTTPS URL of `index.json` as a market source. The host stores source URLs per profile. It caches a successful index in memory for five minutes and allows an explicit refresh. Search returns 20 results per page and starts at page 1. Install sends only the selected `id` and `version`; the host resolves that exact release from the configured index and installs it without comparing other confirmation fields. If a higher version of the same plugin is already installed, the host keeps it and skips the install (no downgrade). Uninstall removes an installed plugin by `id` only.
