# AXV App Starter

Minimal multi-file bundle template for the AXV Apps Platform v2 (`schemaVersion: 2`, `apiVersion: 2`).

## Quick start

Start your local AXV desktop (`axv` or `axv daemon start`), then run:

```sh
# Scaffold a copy for your own app
axv app init ./my-app --id local.my-app --title "My App"

# Watch and live-reload edits into open AXV desktop windows
axv app dev ./my-app --grant-all

# Or install this starter directory directly
axv app install ./examples/apps/starter --grant-all
```

## Notes

- Keep JavaScript in external module files (`<script type="module" src="./app.js">`); inline `<script>` tags are blocked by bundle CSP.
- Load `./_axv/sdk.js` before your module to access `window.axv` (`ready`, `kv`, `blobs`, `http`, `notifications`, `clipboard`, `window`, `onTheme`).
- See [Installed applications API](../../../docs/api/apps.md) for manifest fields, capabilities, and service apps.
