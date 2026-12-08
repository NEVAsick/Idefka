export interface FileHandle {
  name: string;
  kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: unknown): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>;
  queryPermission?(options: { mode: FileAccessMode }): Promise<string>;
  requestPermission?(options: { mode: FileAccessMode }): Promise<string>;
  isSameEntry?(other: FileHandle): Promise<boolean>;
}

type FileAccessMode = 'read' | 'readwrite';

interface RecentFile {
  name: string;
  handle: FileHandle;
  t: number;
}

interface SelectedFile {
  name: string;
  handle: FileHandle | null;
}

export interface OpenedFile extends SelectedFile {
  content: string;
}

const browser = window as unknown as {
  showOpenFilePicker?: (options: unknown) => Promise<FileHandle[]>;
  showSaveFilePicker?: (options: unknown) => Promise<FileHandle>;
  launchQueue?: { setConsumer(consumer: (params: { files: FileHandle[] }) => void): void };
};

const hasFileAccess = typeof browser.showOpenFilePicker === 'function' && typeof browser.showSaveFilePicker === 'function';

const MODEL_TYPES = [{ description: 'Модель Idefka', accept: { 'application/json': ['.idef', '.json'] } }];
const RECENT_LIMIT = 8;

const cancelledByUser = (error: unknown) => (error as { name?: string })?.name === 'AbortError';

const safeFileName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, ' ').trim();

function download(name: string, data: string | Uint8Array, mime: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function ensureAccess(handle: FileHandle, mode: FileAccessMode) {
  if (!handle.queryPermission) return true;
  if ((await handle.queryPermission({ mode })) === 'granted') return true;
  return (await handle.requestPermission?.({ mode })) === 'granted';
}

async function writeTo(handle: FileHandle, data: unknown) {
  const writable = await handle.createWritable();
  try {
    await writable.write(data);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

async function readHandle(handle: FileHandle): Promise<OpenedFile> {
  const file = await handle.getFile();
  return { name: file.name, content: await file.text(), handle };
}

function pickWithInput(): Promise<OpenedFile | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.idef,.json';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      file.text().then(content => resolve({ name: file.name, content, handle: null }), reject);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

async function unlessCancelled<T>(action: () => Promise<T>): Promise<T | null> {
  try {
    return await action();
  } catch (error) {
    if (cancelledByUser(error)) return null;
    throw error;
  }
}

export async function openFileDialog(): Promise<OpenedFile | null> {
  if (!hasFileAccess) return pickWithInput();
  return unlessCancelled(async () => {
    const [handle] = await browser.showOpenFilePicker!({ types: MODEL_TYPES, multiple: false });
    return handle ? readHandle(handle) : null;
  });
}

export async function modelSaveTarget(handle: FileHandle | null, suggestedName: string): Promise<SelectedFile | null> {
  const name = `${safeFileName(suggestedName) || 'Модель'}.idef`;
  if (!hasFileAccess) return { name, handle: null };
  const target = handle ?? await unlessCancelled(() => browser.showSaveFilePicker!({ suggestedName: name, types: MODEL_TYPES }));
  return target ? { name: target.name, handle: target } : null;
}

export async function saveModelFile(content: string, { name, handle }: SelectedFile) {
  if (!handle) {
    download(name, content, 'application/json');
    return;
  }
  if (!(await ensureAccess(handle, 'readwrite'))) throw new Error('браузер не разрешил запись в файл. Сохраните через «Сохранить как…»');
  await writeTo(handle, content);
}

export async function exportFile(suggestedName: string, data: string | Uint8Array, extension: string, label: string, mime: string) {
  const name = `${suggestedName}.${extension}`;
  if (!hasFileAccess) {
    download(name, data, mime);
    return name;
  }
  return unlessCancelled(async () => {
    const types = [{ description: label, accept: { [mime]: [`.${extension}`] } }];
    const handle = await browser.showSaveFilePicker!({ suggestedName: name, types });
    await writeTo(handle, data);
    return handle.name;
  });
}

export function printHtml(html: string) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  }, 250);
}

export function onLaunchFile(open: (file: OpenedFile) => Promise<void>, onError: (error: unknown) => void) {
  browser.launchQueue?.setConsumer(async ({ files }) => {
    for (const handle of files) {
      try {
        await open(await readHandle(handle));
      } catch (error) {
        onError(error);
      }
    }
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cloneapp', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('recent');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function rememberRecent(handle: FileHandle) {
  if (!hasFileAccess) return;
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('recent', 'readwrite');
      const store = transaction.objectStore('recent');
      const request = store.get('list');
      request.onsuccess = () => {
        const recent: RecentFile[] = request.result ?? [];
        const others = recent.filter(item => item.name !== handle.name).slice(0, RECENT_LIMIT - 1);
        store.put([{ name: handle.name, handle, t: Date.now() }, ...others], 'list');
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export async function recentList(): Promise<RecentFile[]> {
  if (!hasFileAccess) return [];
  try {
    const database = await openDatabase();
    try {
      const request = database.transaction('recent', 'readonly').objectStore('recent').get('list');
      return await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result ?? []);
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  } catch {
    return [];
  }
}

export async function openRecent(name: string): Promise<OpenedFile | null> {
  const recent = (await recentList()).find((item) => item.name === name);
  if (!recent) return null;
  if (!(await ensureAccess(recent.handle, 'read'))) return null;
  return readHandle(recent.handle);
}
