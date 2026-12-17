import {
  Database,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileCsv,
  FileCss,
  FileDoc,
  FileHtml,
  FileImage,
  FileJs,
  FileJsx,
  FileLock,
  FileMd,
  FilePdf,
  FileRs,
  FileText,
  FileTs,
  FileTsx,
  FileVideo,
  FileXls,
} from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

const BASE = "size-3.5 shrink-0";

/**
 * File-type icon by extension (and a few special basenames), in muted
 * duotone tones that match the theme in both light and dark mode.
 */
export function FileIcon({ name }: { name: string }) {
  const lower = name.toLowerCase();
  const extension = lower.includes(".") ? (lower.split(".").pop() ?? "") : "";

  // Special basenames first.
  if (lower === "dockerfile" || lower.startsWith("dockerfile.")) {
    return <FileCode weight="duotone" className={cn(BASE, "text-sky-600 dark:text-sky-400")} />;
  }
  if (lower.startsWith(".git") || lower === "gitignore") {
    return <FileCode weight="duotone" className={cn(BASE, "text-rose-600 dark:text-rose-400")} />;
  }
  if (lower === ".env" || lower.startsWith(".env.")) {
    return <FileCode weight="duotone" className={cn(BASE, "text-amber-600 dark:text-amber-400")} />;
  }
  if (lower.startsWith("readme")) {
    return <FileText weight="duotone" className={cn(BASE, "text-sky-600 dark:text-sky-400")} />;
  }
  if (lower.startsWith("license") || lower.startsWith("licence") || lower.startsWith("notice")) {
    return <FileText weight="duotone" className={cn(BASE, "text-amber-600 dark:text-amber-400")} />;
  }
  if (
    lower.includes("lock") &&
    (extension === "lock" || extension === "json" || extension === "yaml" || extension === "yml")
  ) {
    return <FileLock weight="duotone" className={cn(BASE, "text-slate-500 dark:text-slate-400")} />;
  }

  switch (extension) {
    /* Web & scripting languages */
    case "tsx":
      return <FileTsx weight="duotone" className={cn(BASE, "text-sky-600 dark:text-sky-400")} />;
    case "ts":
    case "mts":
    case "cts":
      return <FileTs weight="duotone" className={cn(BASE, "text-sky-700 dark:text-sky-400")} />;
    case "jsx":
      return <FileJsx weight="duotone" className={cn(BASE, "text-amber-600 dark:text-amber-400")} />;
    case "js":
    case "mjs":
    case "cjs":
      return <FileJs weight="duotone" className={cn(BASE, "text-amber-600 dark:text-amber-400")} />;
    case "css":
    case "scss":
    case "less":
      return <FileCss weight="duotone" className={cn(BASE, "text-fuchsia-600 dark:text-fuchsia-400")} />;
    case "html":
    case "htm":
      return <FileHtml weight="duotone" className={cn(BASE, "text-rose-600 dark:text-rose-400")} />;
    case "vue":
      return <FileCode weight="duotone" className={cn(BASE, "text-emerald-600 dark:text-emerald-400")} />;
    case "svelte":
      return <FileCode weight="duotone" className={cn(BASE, "text-orange-600 dark:text-orange-400")} />;

    /* Systems & backend languages */
    case "rs":
      return <FileRs weight="duotone" className={cn(BASE, "text-orange-600 dark:text-orange-400")} />;
    case "py":
    case "pyw":
      return <FileCode weight="duotone" className={cn(BASE, "text-amber-500 dark:text-amber-400")} />;
    case "go":
      return <FileCode weight="duotone" className={cn(BASE, "text-cyan-600 dark:text-cyan-400")} />;
    case "java":
      return <FileCode weight="duotone" className={cn(BASE, "text-red-600 dark:text-red-400")} />;
    case "c":
    case "h":
      return <FileCode weight="duotone" className={cn(BASE, "text-blue-600 dark:text-blue-400")} />;
    case "cpp":
    case "cc":
    case "cxx":
    case "hpp":
    case "hh":
      return <FileCode weight="duotone" className={cn(BASE, "text-sky-600 dark:text-sky-400")} />;
    case "cs":
      return <FileCode weight="duotone" className={cn(BASE, "text-violet-600 dark:text-violet-400")} />;
    case "rb":
      return <FileCode weight="duotone" className={cn(BASE, "text-rose-600 dark:text-rose-400")} />;
    case "php":
      return <FileCode weight="duotone" className={cn(BASE, "text-indigo-500 dark:text-indigo-400")} />;
    case "swift":
      return <FileCode weight="duotone" className={cn(BASE, "text-orange-500 dark:text-orange-400")} />;
    case "kt":
    case "kts":
      return <FileCode weight="duotone" className={cn(BASE, "text-violet-500 dark:text-violet-400")} />;
    case "scala":
    case "sc":
      return <FileCode weight="duotone" className={cn(BASE, "text-red-500 dark:text-red-400")} />;
    case "lua":
      return <FileCode weight="duotone" className={cn(BASE, "text-indigo-600 dark:text-indigo-400")} />;
    case "r":
      return <FileCode weight="duotone" className={cn(BASE, "text-sky-500 dark:text-sky-400")} />;

    /* Shell & scripts */
    case "sh":
    case "bash":
    case "zsh":
      return <FileCode weight="duotone" className={cn(BASE, "text-emerald-600 dark:text-emerald-400")} />;
    case "ps1":
    case "psm1":
      return <FileCode weight="duotone" className={cn(BASE, "text-blue-500 dark:text-blue-400")} />;
    case "bat":
    case "cmd":
      return <FileCode weight="duotone" className={cn(BASE, "text-slate-500 dark:text-slate-400")} />;

    /* Data & config */
    case "json":
    case "jsonc":
    case "json5":
      return <FileCode weight="duotone" className={cn(BASE, "text-emerald-600 dark:text-emerald-400")} />;
    case "yaml":
    case "yml":
      return <FileCode weight="duotone" className={cn(BASE, "text-teal-600 dark:text-teal-400")} />;
    case "toml":
      return <FileCode weight="duotone" className={cn(BASE, "text-emerald-700 dark:text-emerald-300")} />;
    case "ini":
    case "cfg":
    case "conf":
    case "properties":
      return <FileCode weight="duotone" className={cn(BASE, "text-amber-700 dark:text-amber-300")} />;
    case "xml":
    case "xsl":
      return <FileCode weight="duotone" className={cn(BASE, "text-sky-500 dark:text-sky-400")} />;
    case "sql":
    case "db":
    case "sqlite":
    case "sqlite3":
      return <Database weight="duotone" className={cn(BASE, "text-amber-600 dark:text-amber-400")} />;
    case "lock":
      return <FileLock weight="duotone" className={cn(BASE, "text-slate-500 dark:text-slate-400")} />;

    /* Documents & text */
    case "pdf":
      return <FilePdf weight="duotone" className={cn(BASE, "text-rose-600 dark:text-rose-400")} />;
    case "doc":
    case "docx":
    case "rtf":
    case "odt":
      return <FileDoc weight="duotone" className={cn(BASE, "text-blue-600 dark:text-blue-400")} />;
    case "xls":
    case "xlsx":
    case "ods":
      return <FileXls weight="duotone" className={cn(BASE, "text-emerald-600 dark:text-emerald-400")} />;
    case "csv":
    case "tsv":
      return <FileCsv weight="duotone" className={cn(BASE, "text-emerald-700 dark:text-emerald-300")} />;
    case "ppt":
    case "pptx":
    case "odp":
      return <FileDoc weight="duotone" className={cn(BASE, "text-orange-600 dark:text-orange-400")} />;
    case "md":
    case "markdown":
      return <FileMd weight="duotone" className={cn(BASE, "text-slate-600 dark:text-slate-400")} />;
    case "mdx":
      return <FileMd weight="duotone" className={cn(BASE, "text-violet-600 dark:text-violet-400")} />;
    case "txt":
    case "text":
    case "log":
      return <FileText weight="duotone" className={cn(BASE, "text-slate-500 dark:text-slate-400")} />;

    /* Media */
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "avif":
    case "bmp":
    case "ico":
    case "tiff":
    case "tif":
    case "svg":
      return <FileImage weight="duotone" className={cn(BASE, "text-teal-600 dark:text-teal-400")} />;
    case "mp3":
    case "wav":
    case "flac":
    case "ogg":
    case "m4a":
    case "aac":
      return <FileAudio weight="duotone" className={cn(BASE, "text-fuchsia-600 dark:text-fuchsia-400")} />;
    case "mp4":
    case "mov":
    case "webm":
    case "mkv":
    case "avi":
      return <FileVideo weight="duotone" className={cn(BASE, "text-violet-600 dark:text-violet-400")} />;
    case "zip":
    case "tar":
    case "gz":
    case "bz2":
    case "xz":
    case "7z":
    case "rar":
    case "zst":
      return <FileArchive weight="duotone" className={cn(BASE, "text-amber-600 dark:text-amber-400")} />;

    /* Fonts & binaries */
    case "woff":
    case "woff2":
    case "ttf":
    case "otf":
    case "eot":
      return <FileText weight="duotone" className={cn(BASE, "text-violet-500 dark:text-violet-400")} />;
    case "exe":
    case "dll":
    case "so":
    case "dylib":
    case "bin":
    case "msi":
    case "dmg":
      return <File weight="duotone" className={cn(BASE, "text-slate-500 dark:text-slate-400")} />;

    default:
      return <File weight="duotone" className={cn(BASE, "text-muted-foreground")} />;
  }
}
