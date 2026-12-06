import type { MouseEvent, RefObject } from 'react';
import { CodeEditor } from '../../../shared/code-editor';
import type {
  CodeEditorChange,
  CodeEditorHandle,
} from '../../../shared/code-editor';
import type { VMFileEditorState } from './vm-file-draft';
import { VMProjectFileHeader } from './VMProjectFileHeader';

interface VMProjectEditorPaneProps {
  previewRef: RefObject<HTMLElement | null>;
  editorRef: RefObject<CodeEditorHandle | null>;
  file: string;
  editor: VMFileEditorState | null;
  pendingRecovery: boolean;
  blockedRecovery: boolean;
  observedTarget: string;
  dirty: boolean;
  editing: boolean;
  saving: boolean;
  reading: boolean;
  composing: boolean;
  unavailable: boolean;
  interactive: boolean;
  readFailed: boolean;
  onBack: (event: MouseEvent<HTMLButtonElement>) => void;
  onReload: () => void;
  onSave: () => void;
  onFinishEditing: () => void;
  onStartEditing: () => void;
  onCompositionChange: (active: boolean) => void;
  onEditorChange: (text: string, change: CodeEditorChange) => void;
}

export function VMProjectEditorPane({
  previewRef,
  editorRef,
  file,
  editor,
  pendingRecovery,
  blockedRecovery,
  observedTarget,
  dirty,
  editing,
  saving,
  reading,
  composing,
  unavailable,
  interactive,
  readFailed,
  onBack,
  onReload,
  onSave,
  onFinishEditing,
  onStartEditing,
  onCompositionChange,
  onEditorChange,
}: VMProjectEditorPaneProps) {
  return (
    <section
      className="project-preview vm-project-editor"
      aria-label="VM project file editor"
      ref={previewRef}
      tabIndex={-1}
    >
      {(file || editor) && (
        <VMProjectFileHeader
          displayPath={editor && !pendingRecovery ? editor.path : file}
          hasEditor={!!(editor && !pendingRecovery)}
          dirty={dirty}
          editing={editing}
          saving={saving}
          reading={reading}
          composing={composing}
          unavailable={unavailable}
          interactive={interactive}
          onBack={onBack}
          onReload={onReload}
          onSave={onSave}
          onFinishEditing={onFinishEditing}
          onStartEditing={onStartEditing}
        />
      )}
      {editor && !pendingRecovery ? (
        <CodeEditor
          ref={editorRef}
          label="VM project file text"
          filename={editor.path}
          documentId={observedTarget}
          value={editor.text}
          readOnly={!editing}
          disabled={!interactive || blockedRecovery}
          onCompositionChange={onCompositionChange}
          onChange={onEditorChange}
          onSave={onSave}
        />
      ) : reading ? (
        <p role="status">Loading file…</p>
      ) : readFailed ? (
        <p>
          Could not open <code>{file}</code>.
        </p>
      ) : (
        <p>
          Select a file to read inside the VM. Choose Edit to make manual
          changes; saving checks the version you opened.
        </p>
      )}
    </section>
  );
}
