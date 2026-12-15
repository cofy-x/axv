const STORAGE_KEY = 'tasks';

const form = document.getElementById('add-form');
const input = document.getElementById('item-input');
const listEl = document.getElementById('list');
const emptyEl = document.getElementById('empty');
const summaryEl = document.getElementById('summary');
const statusEl = document.getElementById('status');
const clearDoneBtn = document.getElementById('clear-done');

let tasks = [];
let revision = 0;
let saving = false;

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-error', isError);
}

function render() {
  listEl.innerHTML = '';
  const doneCount = tasks.filter((item) => item.done).length;
  const openCount = tasks.length - doneCount;
  summaryEl.textContent =
    tasks.length === 0
      ? 'Instant KV storage · AXV Apps v2'
      : `${openCount} open · ${doneCount} completed`;
  emptyEl.hidden = tasks.length > 0;
  clearDoneBtn.hidden = doneCount === 0;

  void globalThis.axv.window
    .setTitle(openCount > 0 ? `Checklist (${openCount})` : 'Checklist')
    .catch(() => {});

  for (const item of tasks) {
    const li = document.createElement('li');
    li.className = item.done ? 'task-item is-done' : 'task-item';

    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !!item.done;
    checkbox.addEventListener('change', () => {
      void toggleTask(item.id, checkbox.checked);
    });

    const span = document.createElement('span');
    span.textContent = item.text;
    label.append(checkbox, span);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.textContent = 'Remove';
    removeBtn.setAttribute('aria-label', `Remove ${item.text}`);
    removeBtn.addEventListener('click', () => {
      void removeTask(item.id);
    });

    li.append(label, removeBtn);
    listEl.append(li);
  }
}

async function persist(nextTasks, notifyAllDone = false) {
  if (saving) return;
  saving = true;
  setStatus('Saving…');
  try {
    const result = await globalThis.axv.kv.set(STORAGE_KEY, nextTasks, {
      expectedRevision: revision,
    });
    tasks = nextTasks;
    revision = result.revision;
    render();
    setStatus('Saved');
    if (notifyAllDone && tasks.length > 0 && tasks.every((item) => item.done)) {
      void globalThis.axv.notifications
        .send({
          title: 'All tasks completed',
          body: `Finished all ${tasks.length} items in Checklist.`,
        })
        .catch(() => {});
    }
  } catch (error) {
    setStatus(error?.message || 'Save failed.', true);
    await load();
  } finally {
    saving = false;
  }
}

async function addTask(text) {
  const trimmed = text.trim();
  if (!trimmed) return;
  const next = [
    ...tasks,
    { id: crypto.randomUUID(), text: trimmed, done: false },
  ];
  input.value = '';
  await persist(next);
}

async function toggleTask(id, done) {
  const next = tasks.map((item) => (item.id === id ? { ...item, done } : item));
  await persist(next, done);
}

async function removeTask(id) {
  const next = tasks.filter((item) => item.id !== id);
  await persist(next);
}

async function load() {
  try {
    const record = await globalThis.axv.kv.get(STORAGE_KEY);
    if (record.exists && Array.isArray(record.value)) {
      tasks = record.value;
      revision = record.revision;
    } else {
      tasks = [];
      revision = 0;
    }
    render();
    setStatus('Synced');
  } catch (error) {
    setStatus(error?.message || 'Could not load tasks.', true);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void addTask(input.value);
});

clearDoneBtn.addEventListener('click', () => {
  void persist(tasks.filter((item) => !item.done));
});

globalThis.addEventListener('pointerdown', () => {
  void globalThis.axv.window.focus().catch(() => {});
});

void globalThis.axv.ready.then(() => load());
