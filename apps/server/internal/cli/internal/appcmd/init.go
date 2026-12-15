package appcmd

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/apps"
)

var slugUnsafe = regexp.MustCompile(`[^a-z0-9-]+`)

func slugify(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = slugUnsafe.ReplaceAllString(s, "-")
	s = strings.Trim(s, "-")
	if s == "" || s[0] < 'a' || s[0] > 'z' {
		s = "app-" + s
		s = strings.TrimRight(s, "-")
	}
	if len(s) > 40 {
		s = strings.TrimRight(s[:40], "-")
	}
	return s
}

func defaultTitleFromDir(dir string) string {
	base := filepath.Base(dir)
	if base == "." || base == string(filepath.Separator) || base == "" {
		return "Starter App"
	}
	parts := strings.FieldsFunc(base, func(r rune) bool {
		return r == '-' || r == '_' || r == '.' || r == ' '
	})
	for i, part := range parts {
		if len(part) > 0 {
			parts[i] = strings.ToUpper(part[:1]) + part[1:]
		}
	}
	title := strings.TrimSpace(strings.Join(parts, " "))
	if title == "" {
		return "Starter App"
	}
	return title
}

func scaffoldStarter(dir, appID, title string, force bool) (string, string, error) {
	if strings.TrimSpace(title) == "" {
		title = defaultTitleFromDir(dir)
	}
	if strings.TrimSpace(appID) == "" {
		appID = "local." + slugify(filepath.Base(dir))
	}
	manifest := apps.Manifest{
		SchemaVersion: 2,
		APIVersion:    2,
		ID:            appID,
		Title:         title,
		Description:   "Multi-file AXV desktop app starter with KV storage and theme sync.",
		Version:       "0.1.0",
		Entry:         "index.html",
		Icon:          "document",
		IconFile:      "icon.svg",
		Window: apps.WindowConfig{
			Mode:          apps.WindowModeSingle,
			DefaultWidth:  480,
			DefaultHeight: 380,
			MinWidth:      300,
			MinHeight:     240,
		},
		Capabilities: apps.Capabilities{
			Storage:       true,
			Notifications: true,
		},
	}
	manifestJSON, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return "", "", err
	}
	manifestJSON = append(manifestJSON, '\n')

	files := map[string][]byte{
		"axv-app.json": manifestJSON,
		"index.html":   []byte(renderStarterHTML(title)),
		"styles.css":   []byte(starterCSS),
		"app.js":       []byte(renderStarterJS(title)),
		"icon.svg":     []byte(starterIconSVG),
	}

	if _, err := apps.ParseFileMap(files); err != nil {
		return "", "", err
	}

	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", "", err
	}
	if !force {
		for name := range files {
			dest := filepath.Join(dir, name)
			if _, err := os.Stat(dest); err == nil {
				return "", "", fmt.Errorf("file %q already exists (pass --force to overwrite)", dest)
			}
		}
	}
	for name, content := range files {
		dest := filepath.Join(dir, name)
		if err := os.WriteFile(dest, content, 0644); err != nil {
			return "", "", err
		}
	}
	return appID, title, nil
}

func renderStarterHTML(title string) string {
	escaped := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(title)
	return fmt.Sprintf(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>%s</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <main class="shell">
      <header class="head">
        <img src="./icon.svg" alt="" width="28" height="28" />
        <div>
          <h1>%s</h1>
          <p id="status" class="muted">Connecting…</p>
        </div>
      </header>
      <section class="card">
        <label class="field" for="note-input">
          Saved note
          <textarea id="note-input" rows="5" placeholder="Type anything — saved automatically to AXV KV storage."></textarea>
        </label>
        <div class="actions">
          <button id="save-btn" type="button">Save</button>
          <button id="ping-btn" type="button">Notify</button>
        </div>
      </section>
    </main>
    <script src="./_axv/sdk.js"></script>
    <script type="module" src="./app.js"></script>
  </body>
</html>
`, escaped, escaped)
}

func renderStarterJS(title string) string {
	quotedTitle, _ := json.Marshal(title)
	return fmt.Sprintf(`const axv = window.axv;
const appTitle = %s;
const input = document.getElementById('note-input');
const statusEl = document.getElementById('status');
const saveBtn = document.getElementById('save-btn');
const pingBtn = document.getElementById('ping-btn');

const NOTE_KEY = 'note';

async function load() {
  await axv.ready;
  statusEl.textContent = 'Ready';
  const entry = await axv.kv.get(NOTE_KEY);
  if (entry.exists && typeof entry.value === 'string') {
    input.value = entry.value;
    statusEl.textContent = 'Loaded saved note';
  }
}

async function save() {
  statusEl.textContent = 'Saving…';
  await axv.kv.set(NOTE_KEY, input.value);
  statusEl.textContent = 'Saved';
  await axv.window.setTitle(input.value.trim() ? appTitle + ' · Saved' : appTitle);
}

saveBtn.addEventListener('click', () => {
  save().catch((err) => {
    statusEl.textContent = err.message;
  });
});

pingBtn.addEventListener('click', () => {
  axv.notifications
    .send({ title: appTitle, body: input.value.trim() || 'Hello from AXV!' })
    .catch((err) => {
      statusEl.textContent = err.message;
    });
});

load().catch((err) => {
  statusEl.textContent = err.message;
});
`, quotedTitle)
}

const starterCSS = `:root {
  color-scheme: light;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  padding: 16px;
  font: 13px/1.45 var(--ns-font-ui, -apple-system, BlinkMacSystemFont, sans-serif);
  color: var(--ns-ink, #111);
  background: var(--ns-surface, #d4d4d4);
}

.shell {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 560px;
  margin: 0 auto;
}

.head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.head h1 {
  margin: 0;
  font-size: 16px;
}

.muted {
  margin: 2px 0 0;
  color: var(--ns-muted, #444);
  font-size: 12px;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  background: var(--ns-panel, #e4e4e4);
  border: 1px solid var(--ns-border, #555);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-weight: 600;
}

textarea {
  width: 100%;
  padding: 8px;
  font: inherit;
  color: inherit;
  background: var(--ns-field, #fff);
  border: 1px solid var(--ns-border, #555);
  resize: vertical;
}

.actions {
  display: flex;
  gap: 8px;
}

button {
  padding: 6px 12px;
  font: inherit;
  cursor: pointer;
  background: var(--ns-button, #d8d8d8);
  color: var(--ns-ink, #111);
  border: 1px solid var(--ns-border, #555);
}
`

const starterIconSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <rect x="3" y="3" width="26" height="26" rx="4" fill="#2c3e50" stroke="#111" stroke-width="2"/>
  <path d="M9 11h14M9 16h10M9 21h7" stroke="#f5f5f5" stroke-width="2.2" stroke-linecap="square"/>
  <circle cx="22" cy="21" r="2.5" fill="#4cc9f0"/>
</svg>
`
