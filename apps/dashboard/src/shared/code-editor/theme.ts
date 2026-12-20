import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

const syntax = HighlightStyle.define([
  {
    tag: [t.keyword, t.modifier, t.tagName],
    color: '#184b85',
    fontWeight: 'bold',
  },
  { tag: [t.definition(t.variableName), t.labelName], color: '#155572' },
  { tag: [t.propertyName, t.attributeName], color: '#38516b' },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName],
    color: '#673d78',
  },
  { tag: [t.typeName, t.className, t.namespace], color: '#006366' },
  { tag: [t.literal, t.atom, t.regexp, t.escape], color: '#93401c' },
  { tag: [t.string, t.character, t.inserted], color: '#22633c' },
  { tag: [t.comment, t.meta], color: '#505d63' },
  { tag: [t.deleted, t.invalid], color: '#992e24' },
  { tag: [t.heading, t.strong], fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: [t.link, t.url], color: '#184b85', textDecoration: 'underline' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
]);

const selectionBackground = '#c4d8eb';

export const editorTheme = [
  syntaxHighlighting(syntax),
  EditorView.theme({
    '&': {
      height: '100%',
      color: '#20262c',
      backgroundColor: 'var(--ns-white)',
      fontSize: '13px',
    },
    '&.cm-focused': {
      outline: '2px solid var(--ns-focus-ring)',
      outlineOffset: '-2px',
    },
    '.cm-scroller': {
      fontFamily: 'var(--ns-mono)',
      lineHeight: '1.5',
      overflow: 'auto',
    },
    '.cm-content': { padding: '8px 0', caretColor: 'var(--ns-text)' },
    '.cm-line': { padding: '0 10px' },
    '.cm-gutters': {
      backgroundColor: '#f0f1f1',
      color: '#5f666a',
      borderRight: '1px solid #c8ccce',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 8px',
      minWidth: '4ch',
      fontVariantNumeric: 'tabular-nums',
    },
    '.cm-activeLine': { backgroundColor: 'transparent' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent' },
    '&.cm-focused .cm-activeLine': {
      backgroundColor: 'rgba(42, 96, 142, .07)',
    },
    '&.cm-focused .cm-activeLineGutter': {
      backgroundColor: '#d6e2ec',
      color: '#153d60',
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
      {
        backgroundColor: selectionBackground,
      },
    // The desktop's white selection text would disappear against the editor's
    // pale selection layer. Preserve each token's ink, including native selection.
    '.cm-content ::selection, .cm-content::selection': {
      color: 'currentColor',
      backgroundColor: selectionBackground,
    },
    '.cm-searchMatch': { backgroundColor: '#f9e7a7' },
    '.cm-searchMatch-selected': {
      backgroundColor: '#ffcf78',
      outline: '1px solid #956627',
    },
  }),
];
