import { useEffect, useState } from 'react';
import type { MouseEvent, RefObject } from 'react';
import { CodeEditor } from '../../../shared/code-editor';
import type {
  CodeEditorChange,
  CodeEditorHandle,
} from '../../../shared/code-editor';
import { isMarkdownFilename } from '../markdown-filename';
import {
  MarkdownFilePreview,
  preloadMarkdownPreview,
} from '../shared/MarkdownFilePreview';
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
  const [markdownPreview, setMarkdownPreview] = useState(false);
  const activePath = editor && !pendingRecovery ? editor.path : file;
  const markdown = isMarkdownFilename(activePath);
  const showMarkdownPreview =
    !!editor && !pendingRecovery && !editing && markdown && markdownPreview;

  useEffect(() => {
    setMarkdownPreview(false);
  }, [activePath, editing]);

  useEffect(() => {
    if (markdown && !editing && editor && !pendingRecovery) {
      preloadMarkdownPreview();
    }
  }, [markdown, editing, editor, pendingRecovery]);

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
          markdown={markdown}
          previewingMarkdown={showMarkdownPreview}
          onToggleMarkdownPreview={() => setMarkdownPreview((value) => !value)}
          onBack={onBack}
          onReload={onReload}
          onSave={onSave}
          onFinishEditing={onFinishEditing}
          onStartEditing={() => {
            setMarkdownPreview(false);
            onStartEditing();
          }}
        />
      )}
      {editor && !pendingRecovery ? (
        showMarkdownPreview ? (
          <MarkdownFilePreview content={editor.text} />
        ) : (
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
        )
      ) : reading ? (
        <p role="status">Loading file…</p>
      ) : readFailed ? (
        <p>
          Could not open <code>{file}</code>.
        </p>
      ) : pendingRecovery || blockedRecovery ? null : (
        <p>Select a file to preview it.</p>
      )}
    </section>
  );
}
