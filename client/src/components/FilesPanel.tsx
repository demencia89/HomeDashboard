import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Edit3, FileText, Folder, FolderPlus, RefreshCw, Save, Trash2, Upload, X } from 'lucide-react';
import type { FileItem, FileListResponse, ServerProfile } from '../types';
import { formatBytes, formatTime } from '../lib/format';
import { fileToBase64, joinPath, parentPath } from '../lib/paths';
import { ActionMenu, Dialog, useCompactLayout, useUnsavedChanges } from './Dialog';

type Editor = { path: string; original: string; content: string };

export function FilesPanel({ server, visible, onDirtyChange }: {
  server: ServerProfile;
  visible: boolean;
  onDirtyChange: (serverId: string, dirty: boolean) => void;
}) {
  const [listing, setListing] = useState<FileListResponse>();
  const [pathInput, setPathInput] = useState('.');
  const [selected, setSelected] = useState<FileItem>();
  const [editor, setEditor] = useState<Editor>();
  // null means close, undefined means no pending decision.
  const [nextFile, setNextFile] = useState<string | null>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const uploadInput = useRef<HTMLInputElement>(null);
  const editorPanel = useRef<HTMLDivElement>(null);
  const fileTable = useRef<HTMLDivElement>(null);
  const initialLoad = useRef(false);
  const compact = useCompactLayout();
  const dirty = Boolean(editor && editor.original !== editor.content);
  useUnsavedChanges(dirty);
  useEffect(() => {
    if (!dirty) return;
    onDirtyChange(server.id, true);
    return () => onDirtyChange(server.id, false);
  }, [dirty, server.id, onDirtyChange]);

  const base = `/api/servers/${server.id}/files`;
  // All file operations use the directory returned with the displayed rows.
  const directory = listing?.path ?? '.';
  const loadFiles = useCallback(async (path: string, success = '') => {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(base + '?path=' + encodeURIComponent(path));
      const data = await response.json();
      if (!response.ok) throw new Error(data?.message ?? 'Unable to list files.');
      setListing(data);
      setPathInput(data.path);
      setSelected(undefined);
      setMessage(success);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to list files.');
    } finally {
      setBusy(false);
    }
  }, [base]);

  useEffect(() => {
    if (visible && !initialLoad.current) {
      initialLoad.current = true;
      void loadFiles('.');
    }
  }, [visible, loadFiles]);

  useEffect(() => {
    if (visible && editor?.path) editorPanel.current?.querySelector('strong')?.scrollIntoView({ block: 'nearest' });
  }, [compact, visible, editor?.path]);

  const closeEditor = useCallback(() => {
    setEditor(undefined);
    requestAnimationFrame(() => {
      const table = fileTable.current;
      const target = table?.querySelector<HTMLButtonElement>('.file-row.active') ?? table;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    });
  }, []);

  const requestClose = useCallback(() => {
    if (dirty) setNextFile(null);
    else closeEditor();
  }, [dirty, closeEditor]);

  useEffect(() => {
    if (!visible || !editor || busy || nextFile !== undefined) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      requestClose();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [visible, editor?.path, busy, nextFile, requestClose]);

  async function readFile(path: string) {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(base + '/read?path=' + encodeURIComponent(path));
      const data = await response.json();
      if (!response.ok) throw new Error(data?.message ?? 'Unable to read file.');
      setEditor({ path: data.path, content: data.content, original: data.content });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to read file.');
    } finally {
      setBusy(false);
    }
  }

  function changeFile(path: string) {
    if (busy) return;
    if (editor?.path === path) {
      editorPanel.current?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (dirty) setNextFile(path);
    else void readFile(path);
  }

  function openItem(item: FileItem) {
    if (busy) return;
    const path = joinPath(directory, item.name);
    if (item.type === 'directory') void loadFiles(path);
    else changeFile(path);
  }

  async function saveEditor() {
    if (!editor || busy) return false;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(base + '/write', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: editor.path, content: editor.content }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.message ?? 'Unable to save file.');
      setEditor({ ...editor, original: editor.content });
      await loadFiles(directory, 'File saved.');
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to save file.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function replaceEditor(save: boolean) {
    if (busy || nextFile === undefined) return;
    setNextFile(undefined);
    if (save && !await saveEditor()) return;
    if (nextFile) await readFile(nextFile);
    else closeEditor();
  }

  async function mutate(path: string, success: string, payload?: Record<string, string>, affected?: string) {
    if (busy || !listing) return;
    const affectsEditor = editor && affected && (editor.path === affected || editor.path.startsWith(affected + '/'));
    if (affectsEditor && dirty) {
      setMessage('Save or close the modified file before changing it or its directory.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(base + path, payload ? {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      } : { method: 'DELETE' });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.message ?? 'File operation failed.');
      if (affectsEditor) setEditor(undefined);
      setSelected(undefined);
      await loadFiles(directory, success);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'File operation failed.');
    } finally {
      setBusy(false);
    }
  }

  function nameItem(item?: FileItem) {
    const from = item && joinPath(directory, item.name);
    const name = window.prompt(from ? `Rename ${from}` : `New folder in ${directory}`, item?.name ?? '')?.trim();
    if (name === undefined || name === item?.name) return;
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) {
      setMessage('Choose a valid name.');
      return;
    }
    const path = joinPath(directory, name);
    if (from) void mutate('/rename', 'Item renamed.', { from, to: path }, from);
    else void mutate('/mkdir', 'Directory created.', { path });
  }

  function deleteItem(item: FileItem) {
    const path = joinPath(directory, item.name);
    const recursive = item.type === 'directory';
    if (!window.confirm(`Delete ${path}${recursive ? ' and its contents' : ''} on ${server.alias}?`)) return;
    void mutate(`?path=${encodeURIComponent(path)}&recursive=${recursive}`, 'Item deleted.', undefined, path);
  }

  async function uploadFile(file: File) {
    const path = joinPath(directory, file.name);
    setBusy(true);
    try {
      const contentBase64 = await fileToBase64(file);
      await mutate('/upload', 'File uploaded.', { path, contentBase64 }, path);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to read upload.');
    } finally {
      setBusy(false);
    }
  }

  function actions(item?: FileItem) {
    return (
      <>
        <button className="command" disabled={busy || !item || item.type === 'directory'} onClick={() => {
          if (!item) return;
          window.location.href = base + '/download?path=' + encodeURIComponent(joinPath(directory, item.name));
        }}><Download size={16} /> Download</button>
        <button className="command" onClick={() => nameItem(item)} disabled={busy || !item}><Edit3 size={16} /> Rename</button>
        <button className="danger" onClick={() => item && deleteItem(item)} disabled={busy || !item}><Trash2 size={16} /> Delete</button>
      </>
    );
  }

  if (!visible) return null;
  return (
    <div className="files-panel" data-editing={Boolean(editor)}>
      <div className="file-toolbar">
        <button className="command" title="Refresh directory" aria-label="Refresh directory" onClick={() => void loadFiles(directory)} disabled={busy}>
          <RefreshCw size={16} /> {!compact && 'Refresh'}
        </button>
        <button className="command" onClick={() => void loadFiles(parentPath(directory))} disabled={busy || !listing}>Up</button>
        <button className="command" onClick={() => nameItem()} disabled={busy || !listing}><FolderPlus size={16} /> New Folder</button>
        <button className="command" onClick={() => uploadInput.current?.click()} disabled={busy || !listing}><Upload size={16} /> Upload</button>
        <input ref={uploadInput} hidden type="file" onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void uploadFile(file);
        }} />
        {/* Reserve the action space so selection cannot move the row mid-double-click. */}
        {!compact && actions(selected)}
      </div>
      <form className="path-row" onSubmit={event => {
        event.preventDefault();
        if (!busy) void loadFiles(pathInput);
      }}>
        <input aria-label="Directory path" value={pathInput} disabled={busy} onChange={event => setPathInput(event.target.value)} />
        <button className="command" disabled={busy}>Open</button>
      </form>
      {listing && pathInput !== directory && <small className="loaded-path">Showing {directory}</small>}
      {message && <p className="message" role="status">{message}</p>}
      <div className="files-layout">
        <div className="file-table" tabIndex={-1} ref={fileTable}>
          <div className="file-row header"><span>Name</span><span>Size</span><span>Mode</span><span>Modified</span></div>
          {listing?.items.length ? listing.items.map(item => (
            <div key={item.name} className="file-entry">
              <button className={selected?.name === item.name ? 'file-row active' : 'file-row'} disabled={busy}
                title={item.name + ' · ' + item.permissions + ' · ' + formatTime(item.modifyTime)}
                onClick={event => {
                  setSelected(item);
                  if (compact || event.detail === 0) openItem(item);
                }}
                onDoubleClick={() => { if (!compact) openItem(item); }}>
                <span className="file-name">{item.type === 'directory' ? <Folder size={16} /> : <FileText size={16} />}{item.name}</span>
                <span>{formatBytes(item.size)}</span>
                <span>{item.permissions}</span>
                <span>{formatTime(item.modifyTime)}</span>
              </button>
              {compact && <ActionMenu title={item.name}>
                <small>{item.permissions} · {formatTime(item.modifyTime)}</small>
                {actions(item)}
              </ActionMenu>}
            </div>
          )) : <div className="empty-state table-empty">{busy ? 'Loading directory…' : listing ? 'Directory is empty.' : 'No directory loaded.'}</div>}
        </div>
        {editor && <div className="file-editor" ref={editorPanel}>
          <div className="editor-header">
            <strong title={editor.path}>{dirty && 'Unsaved · '}{editor.path}</strong>
            <button className="command" onClick={() => void saveEditor()} disabled={!dirty || busy}><Save size={16} /> Save</button>
            <button className="command" title="Close file (Esc)" disabled={busy} onClick={requestClose}><X size={16} /> Close</button>
          </div>
          <textarea aria-label="File contents" disabled={busy} value={editor.content}
            onChange={event => setEditor({ ...editor, content: event.target.value })} />
        </div>}
      </div>
      {nextFile !== undefined && <Dialog title="Unsaved changes" onClose={() => setNextFile(undefined)}>
        <p>Save changes to {editor?.path} on {server.alias}?</p>
        <div className="dialog-actions">
          <button className="command" onClick={() => setNextFile(undefined)}>Cancel</button>
          <button className="danger" onClick={() => void replaceEditor(false)}>Discard</button>
          <button className="primary" onClick={() => void replaceEditor(true)}>Save</button>
        </div>
      </Dialog>}
    </div>
  );
}
