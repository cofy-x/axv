const axv = window.axv;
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
  await axv.window.setTitle(
    input.value.trim() ? 'Starter App · Saved' : 'Starter App',
  );
}

saveBtn.addEventListener('click', () => {
  save().catch((err) => {
    statusEl.textContent = err.message;
  });
});

pingBtn.addEventListener('click', () => {
  axv.notifications
    .send({
      title: 'Starter App',
      body: input.value.trim() || 'Hello from AXV!',
    })
    .catch((err) => {
      statusEl.textContent = err.message;
    });
});

load().catch((err) => {
  statusEl.textContent = err.message;
});
