type Entry =
  | { readonly kind: "dir"; readonly children: Set<string>; readonly mtimeMs: number }
  | { readonly kind: "file"; readonly data: Uint8Array; readonly mtimeMs: number };

function fsError(code: string, detail: string): Error & { code: string } {
  const error = new Error(`${code}: ${detail}`) as Error & { code: string };
  error.code = code;
  return error;
}

class MemoryStats {
  constructor(readonly entry: Entry) {}

  get size() {
    return this.entry.kind === "file" ? this.entry.data.byteLength : 0;
  }

  get mtimeMs() {
    return this.entry.mtimeMs;
  }

  get ctimeMs() {
    return this.entry.mtimeMs;
  }

  get mode() {
    return this.entry.kind === "file" ? 0o100644 : 0o040000;
  }

  isFile() {
    return this.entry.kind === "file";
  }

  isDirectory() {
    return this.entry.kind === "dir";
  }

  isSymbolicLink() {
    return false;
  }
}

/** Request-scoped filesystem used to build Git commits inside a Worker. */
export class MemoryFS {
  readonly encoder = new TextEncoder();
  readonly decoder = new TextDecoder();
  readonly entries = new Map<string, Entry>([
    ["/", { kind: "dir", children: new Set(), mtimeMs: Date.now() }],
  ]);

  readonly promises = {
    readFile: this.readFile.bind(this),
    writeFile: this.writeFile.bind(this),
    unlink: this.unlink.bind(this),
    readdir: this.readdir.bind(this),
    mkdir: this.mkdir.bind(this),
    rmdir: this.rmdir.bind(this),
    stat: this.stat.bind(this),
    lstat: this.lstat.bind(this),
    readlink: this.readlink.bind(this),
    symlink: this.symlink.bind(this),
  };

  normalize(input: string) {
    const segments: Array<string> = [];
    for (const part of input.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") segments.pop();
      else segments.push(part);
    }
    return `/${segments.join("/")}`;
  }

  parent(path: string) {
    const parts = this.normalize(path).split("/").filter(Boolean);
    parts.pop();
    return parts.length === 0 ? "/" : `/${parts.join("/")}`;
  }

  basename(path: string) {
    return this.normalize(path).split("/").filter(Boolean).at(-1) ?? "";
  }

  requireEntry(path: string) {
    const entry = this.entries.get(this.normalize(path));
    if (entry === undefined) throw fsError("ENOENT", path);
    return entry;
  }

  requireDir(path: string) {
    const entry = this.requireEntry(path);
    if (entry.kind !== "dir") throw fsError("ENOTDIR", path);
    return entry;
  }

  async mkdir(path: string, options?: { recursive?: boolean } | number) {
    const target = this.normalize(path);
    if (target === "/") return;
    const parent = this.parent(target);
    if (!this.entries.has(parent)) {
      if (typeof options !== "object" || options?.recursive !== true)
        throw fsError("ENOENT", parent);
      await this.mkdir(parent, { recursive: true });
    }
    if (this.entries.has(target)) return;
    this.entries.set(target, { kind: "dir", children: new Set(), mtimeMs: Date.now() });
    this.requireDir(parent).children.add(this.basename(target));
  }

  async writeFile(path: string, data: string | Uint8Array | ArrayBuffer) {
    const target = this.normalize(path);
    await this.mkdir(this.parent(target), { recursive: true });
    const bytes =
      typeof data === "string"
        ? this.encoder.encode(data)
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data);
    this.entries.set(target, { kind: "file", data: bytes, mtimeMs: Date.now() });
    this.requireDir(this.parent(target)).children.add(this.basename(target));
  }

  async readFile(path: string, options?: string | { encoding?: string }) {
    const entry = this.requireEntry(path);
    if (entry.kind !== "file") throw fsError("EISDIR", path);
    const encoding = typeof options === "string" ? options : options?.encoding;
    return encoding === undefined ? entry.data : this.decoder.decode(entry.data);
  }

  async readdir(path: string) {
    return [...this.requireDir(path).children].toSorted();
  }

  async unlink(path: string) {
    const target = this.normalize(path);
    if (this.requireEntry(target).kind !== "file") throw fsError("EISDIR", path);
    this.entries.delete(target);
    this.requireDir(this.parent(target)).children.delete(this.basename(target));
  }

  async rmdir(path: string) {
    const target = this.normalize(path);
    if (this.requireDir(target).children.size > 0) throw fsError("ENOTEMPTY", path);
    this.entries.delete(target);
    this.requireDir(this.parent(target)).children.delete(this.basename(target));
  }

  async stat(path: string) {
    return new MemoryStats(this.requireEntry(path));
  }

  async lstat(path: string) {
    return this.stat(path);
  }

  async readlink(path: string): Promise<string> {
    throw fsError("EINVAL", `not a symlink: ${path}`);
  }

  async symlink(_target: string, path: string): Promise<void> {
    throw fsError("ENOSYS", `symlinks are not supported: ${path}`);
  }
}
