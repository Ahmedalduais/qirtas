//! Workspace file access and the small git queries the sidebar needs.
//!
//! Everything is scoped to an absolute path the user picked. Listings are
//! depth- and count-capped and skip dependency/build folders, because a
//! repository with `node_modules` would otherwise hand the webview a tree of
//! tens of thousands of nodes.

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use serde::Serialize;

const MAX_DEPTH: usize = 6;
const MAX_ENTRIES: usize = 2000;
const MAX_READ_BYTES: u64 = 1024 * 1024;
const MAX_DIFF_BYTES: usize = 256 * 1024;

/// Folders that make a tree useless and slow to build.
const SKIPPED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".output",
    ".svelte-kit",
    ".turbo",
    ".venv",
    "venv",
    "env",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".idea",
    ".vs",
    ".cache",
    "coverage",
    "vendor",
];

fn is_skipped_dir(name: &str) -> bool {
    if SKIPPED_DIRS.contains(&name) {
        return true;
    }
    // Hidden folders are noise (`.git` above is the important exception).
    // `.github` and `.cargo` are small and worth showing.
    name.starts_with('.') && name != ".github" && name != ".cargo"
}

/// `canonicalize` returns `\\?\C:\…` on Windows. Strip the verbatim prefix so
/// the path the UI shows and joins matches what the user typed.
fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    #[cfg(windows)]
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    text
}

fn absolute_dir(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("missing-path".into());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("relative-path".into());
    }
    let canonical = candidate.canonicalize().map_err(|_| "not-found")?;
    if !canonical.is_dir() {
        return Err("not-a-directory".into());
    }
    Ok(canonical)
}

fn absolute_file(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("missing-path".into());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("relative-path".into());
    }
    let canonical = candidate.canonicalize().map_err(|_| "not-found")?;
    if !canonical.is_file() {
        return Err("not-a-file".into());
    }
    Ok(canonical)
}

/* ------------------------------------------------------------------ */
/* Listing                                                             */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    /// Path relative to the listing root, always with `/` separators.
    pub path: String,
    /// `file` or `folder`.
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<FsEntry>>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsListing {
    pub root: String,
    pub name: String,
    pub entries: Vec<FsEntry>,
    pub truncated: bool,
}

struct Walk {
    budget: usize,
    truncated: bool,
}

impl Walk {
    fn dir(&mut self, dir: &Path, prefix: &str, depth: usize) -> Vec<FsEntry> {
        if depth > MAX_DEPTH || self.budget == 0 {
            self.truncated = true;
            return Vec::new();
        }

        let Ok(read) = fs::read_dir(dir) else {
            return Vec::new();
        };

        let mut folders = Vec::new();
        let mut files = Vec::new();

        for entry in read.flatten() {
            if self.budget == 0 {
                self.truncated = true;
                break;
            }

            let name = entry.file_name().to_string_lossy().to_string();
            if name.is_empty() {
                continue;
            }
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let relative = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };

            if file_type.is_dir() {
                if is_skipped_dir(&name) {
                    continue;
                }
                self.budget -= 1;
                let children = self.dir(&entry.path(), &relative, depth + 1);
                folders.push(FsEntry {
                    name,
                    path: relative,
                    kind: "folder".into(),
                    children: Some(children),
                });
            } else if file_type.is_file() || file_type.is_symlink() {
                // Symlinks are listed but never followed: a link back to a
                // parent would make the walk run until the depth cap.
                self.budget -= 1;
                files.push(FsEntry {
                    name,
                    path: relative,
                    kind: "file".into(),
                    children: None,
                });
            }
        }

        folders.sort_by(|left, right| left.name.to_lowercase().cmp(&right.name.to_lowercase()));
        files.sort_by(|left, right| left.name.to_lowercase().cmp(&right.name.to_lowercase()));
        folders.extend(files);
        folders
    }
}

#[tauri::command]
pub fn fs_list(path: String) -> Result<FsListing, String> {
    let root = absolute_dir(&path)?;
    let name = root
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| display_path(&root));

    let mut walk = Walk {
        budget: MAX_ENTRIES,
        truncated: false,
    };
    let entries = walk.dir(&root, "", 0);

    Ok(FsListing {
        root: display_path(&root),
        name,
        entries,
        truncated: walk.truncated,
    })
}

/* ------------------------------------------------------------------ */
/* Reading & writing                                                   */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsFile {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub truncated: bool,
    pub binary: bool,
}

#[tauri::command]
pub fn fs_read(path: String) -> Result<FsFile, String> {
    let target = absolute_file(&path)?;
    let size = fs::metadata(&target)
        .map_err(|error| error.to_string())?
        .len();

    let file = fs::File::open(&target).map_err(|error| error.to_string())?;
    let mut buffer = Vec::new();
    file.take(MAX_READ_BYTES)
        .read_to_end(&mut buffer)
        .map_err(|error| error.to_string())?;

    // A NUL byte is the cheapest reliable signal for "not text". The UI shows
    // a notice instead of a screen of replacement characters.
    let binary = buffer.contains(&0);
    let content = if binary {
        String::new()
    } else {
        String::from_utf8_lossy(&buffer).to_string()
    };

    Ok(FsFile {
        path: display_path(&target),
        content,
        size,
        truncated: size > MAX_READ_BYTES,
        binary,
    })
}

#[tauri::command]
pub fn fs_write(path: String, content: String) -> Result<usize, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("missing-path".into());
    }
    let target = PathBuf::from(trimmed);
    if !target.is_absolute() {
        return Err("relative-path".into());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::write(&target, content.as_bytes()).map_err(|error| error.to_string())?;
    Ok(content.len())
}

/* ------------------------------------------------------------------ */
/* Git                                                                 */
/* ------------------------------------------------------------------ */

fn git(root: &str, args: &[&str]) -> Result<std::process::Output, String> {
    let dir = absolute_dir(root)?;
    let mut command = Command::new("git");
    command.arg("-C").arg(dir).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: without it every refresh flashes a console.
        command.creation_flags(0x0800_0000);
    }
    command.output().map_err(|_| "git-missing".to_string())
}

#[tauri::command]
pub fn git_branch(root: String) -> Result<String, String> {
    let output = git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])?;
    if !output.status.success() {
        return Ok(String::new());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitEntry {
    pub path: String,
    /// `added` or `modified`, matching the sidebar's status dots.
    pub status: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub branch: String,
    pub entries: Vec<GitEntry>,
}

/// Parses `git status --porcelain=v1 -z`. Records are NUL separated and a
/// rename/copy is followed by a second record holding the original path.
fn parse_porcelain(text: &str) -> Vec<GitEntry> {
    let mut entries = Vec::new();
    let mut records = text.split('\0').filter(|record| !record.is_empty());

    while let Some(record) = records.next() {
        // `XY path`: two status bytes, a space, then at least one path byte.
        if record.len() < 4 {
            continue;
        }
        let code = &record[..2];
        let path = record[3..].replace('\\', "/");

        if code.contains('R') || code.contains('C') {
            records.next();
        }

        let status = if code.contains('?') || code.contains('A') {
            "added"
        } else {
            "modified"
        };
        entries.push(GitEntry {
            path,
            status: status.into(),
        });
    }

    entries
}

#[tauri::command]
pub fn git_status(root: String) -> Result<GitStatus, String> {
    let branch = git_branch(root.clone()).unwrap_or_default();
    let output = git(
        &root,
        &["--no-optional-locks", "status", "--porcelain=v1", "-z"],
    )?;

    if !output.status.success() {
        return Ok(GitStatus {
            branch,
            entries: Vec::new(),
        });
    }

    Ok(GitStatus {
        branch,
        entries: parse_porcelain(&String::from_utf8_lossy(&output.stdout)),
    })
}

/// Rejects absolute paths and `..` so a diff request cannot escape the repo.
fn safe_relative(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("missing-path".into());
    }
    let candidate = Path::new(trimmed);
    if candidate.is_absolute() {
        return Err("absolute-path".into());
    }

    let mut parts = Vec::new();
    for component in candidate.components() {
        match component {
            Component::Normal(part) => parts.push(part.to_string_lossy().to_string()),
            // `./src/main.rs` is the same file; git accepts it too.
            Component::CurDir => {}
            _ => return Err("invalid-path".into()),
        }
    }

    Ok(parts.join("/"))
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    pub text: String,
    pub truncated: bool,
}

#[tauri::command]
pub fn git_diff(
    root: String,
    path: Option<String>,
    staged: Option<bool>,
) -> Result<GitDiff, String> {
    let mut args: Vec<String> = vec!["--no-pager".into(), "diff".into(), "--no-color".into()];
    if staged.unwrap_or(false) {
        args.push("--cached".into());
    }
    if let Some(relative) = path.filter(|value| !value.trim().is_empty()) {
        args.push("--".into());
        args.push(safe_relative(&relative)?);
    }

    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = git(&root, &refs)?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }

    let bytes = &output.stdout;
    let truncated = bytes.len() > MAX_DIFF_BYTES;
    let slice = &bytes[..bytes.len().min(MAX_DIFF_BYTES)];

    Ok(GitDiff {
        text: String::from_utf8_lossy(slice).to_string(),
        truncated,
    })
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let mut dir = std::env::temp_dir();
        dir.push(format!("cersei-fs-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn lists_tree_and_skips_ignored_directories() {
        let dir = temp_dir("list");
        fs::create_dir_all(dir.join("src/features")).unwrap();
        fs::write(dir.join("src/main.rs"), "fn main() {}\n").unwrap();
        fs::write(dir.join("src/features/a.ts"), "export {};\n").unwrap();
        fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        fs::write(
            dir.join("node_modules/pkg/index.js"),
            "module.exports = {};\n",
        )
        .unwrap();
        fs::write(dir.join("README.md"), "# demo\n").unwrap();

        let listing = fs_list(dir.to_string_lossy().to_string()).unwrap();
        assert!(!listing.truncated);

        let names: Vec<&str> = listing.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["src", "README.md"]);

        let src = &listing.entries[0];
        assert_eq!(src.kind, "folder");
        assert_eq!(src.path, "src");
        let children = src.children.as_ref().unwrap();
        assert_eq!(
            children.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
            vec!["src/features", "src/main.rs"]
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_relative_and_missing_paths() {
        assert_eq!(absolute_dir("src").unwrap_err(), "relative-path");
        assert_eq!(absolute_dir("  ").unwrap_err(), "missing-path");
        assert_eq!(
            absolute_dir("Z:/cersei-does-not-exist").unwrap_err(),
            "not-found"
        );
    }

    #[test]
    fn read_flags_binary_and_reports_size() {
        let dir = temp_dir("read");
        let binary = dir.join("blob.bin");
        fs::write(&binary, [0u8, 1, 2, 3]).unwrap();

        let file = fs_read(binary.to_string_lossy().to_string()).unwrap();
        assert!(file.binary);
        assert!(file.content.is_empty());
        assert_eq!(file.size, 4);
        assert!(!file.truncated);

        let missing = dir.join("missing.txt");
        assert_eq!(
            fs_read(missing.to_string_lossy().to_string()).unwrap_err(),
            "not-found"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_creates_nested_directories() {
        let dir = temp_dir("write");
        let target = dir.join("a/b/c.txt");

        let written = fs_write(target.to_string_lossy().to_string(), "hello".into()).unwrap();
        assert_eq!(written, 5);
        assert_eq!(fs::read_to_string(&target).unwrap(), "hello");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_porcelain_and_skips_rename_source() {
        let text =
            " M src/main.rs\0?? src/new.rs\0R  src/renamed.ts\0src/old.ts\0A  src/added.ts\0";
        let entries = parse_porcelain(text);

        assert_eq!(
            entries,
            vec![
                GitEntry {
                    path: "src/main.rs".into(),
                    status: "modified".into()
                },
                GitEntry {
                    path: "src/new.rs".into(),
                    status: "added".into()
                },
                GitEntry {
                    path: "src/renamed.ts".into(),
                    status: "modified".into()
                },
                GitEntry {
                    path: "src/added.ts".into(),
                    status: "added".into()
                },
            ]
        );
    }

    #[test]
    fn diff_paths_cannot_escape_the_repository() {
        assert_eq!(safe_relative("../secrets.txt").unwrap_err(), "invalid-path");
        assert_eq!(
            safe_relative("C:/Windows/win.ini").unwrap_err(),
            "absolute-path"
        );
        assert_eq!(safe_relative("src/main.rs").unwrap(), "src/main.rs");
        assert_eq!(safe_relative("./src/main.rs").unwrap(), "src/main.rs");
    }
}
