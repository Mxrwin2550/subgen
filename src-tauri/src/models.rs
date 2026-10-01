use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

pub struct ModelSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub file: &'static str,
    /// Fine-tuned without timestamp tokens: must be decoded in short pieces,
    /// or whisper drops speech once a 30 s window hits its token limit.
    pub needs_pieces: bool,
}

/// Quantized GGML models, smallest first. Small is fast and fine for clear
/// English. Large is Thonburian Whisper (biodatlab/whisper-th-large-v3-combined,
/// Apache-2.0), a Thai fine-tune of Whisper Large-v3 that replaced Large-v3-turbo:
/// on the user's Thai clip it fixed all 8 tracked misspellings at the same speed.
pub const MODELS: &[ModelSpec] = &[
    ModelSpec { id: "small", label: "Small", file: "ggml-small-q5_1.bin", needs_pieces: false },
    ModelSpec { id: "large", label: "Large", file: "ggml-thonburian-large-v3-q5_0.bin", needs_pieces: true },
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    id: &'static str,
    label: &'static str,
    installed: bool,
}

/// Folders searched for model files, in priority order.
fn search_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    // Bundled resources: both models ship with every build and installation.
    if let Ok(dir) = app.path().resource_dir() {
        dirs.push(dir.join("models"));
    }
    // `tauri dev`: models fetched by scripts/fetch-models.ps1.
    if cfg!(debug_assertions) {
        dirs.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("models"));
    }
    dirs
}

/// Returns the first existing `file` inside `dirs`.
pub fn find_in(dirs: &[PathBuf], file: &str) -> Option<PathBuf> {
    dirs.iter().map(|d| d.join(file)).find(|p| p.is_file())
}

pub fn spec(id: &str) -> Option<&'static ModelSpec> {
    MODELS.iter().find(|m| m.id == id)
}

pub fn model_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let spec = spec(id).ok_or_else(|| format!("Unknown model “{id}”."))?;
    find_in(&search_dirs(app), spec.file)
        .ok_or_else(|| format!("The {} model isn't installed.", spec.label))
}

#[tauri::command]
pub fn list_models(app: AppHandle) -> Vec<ModelInfo> {
    let dirs = search_dirs(&app);
    MODELS
        .iter()
        .map(|m| ModelInfo {
            id: m.id,
            label: m.label,
            installed: find_in(&dirs, m.file).is_some(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_first_existing_file_in_priority_order() {
        let root = std::env::temp_dir().join(format!("subgen-models-test-{}", std::process::id()));
        let (a, b) = (root.join("a"), root.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(b.join("ggml-small-q5_1.bin"), b"x").unwrap();

        let dirs = vec![a.clone(), b.clone()];
        assert_eq!(find_in(&dirs, "ggml-small-q5_1.bin"), Some(b.join("ggml-small-q5_1.bin")));
        assert_eq!(find_in(&dirs, "ggml-thonburian-large-v3-q5_0.bin"), None);

        std::fs::write(a.join("ggml-small-q5_1.bin"), b"x").unwrap();
        assert_eq!(find_in(&dirs, "ggml-small-q5_1.bin"), Some(a.join("ggml-small-q5_1.bin")));

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn model_ids_are_known() {
        assert_eq!(spec("small").unwrap().file, "ggml-small-q5_1.bin");
        assert_eq!(spec("large").unwrap().file, "ggml-thonburian-large-v3-q5_0.bin");
        assert!(spec("large").unwrap().needs_pieces);
        assert!(!spec("small").unwrap().needs_pieces);
        assert!(spec("medium").is_none(), "Medium was dropped");
        assert!(spec("huge").is_none());
    }
}
