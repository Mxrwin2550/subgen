mod audio;
mod export;
mod media;
mod models;
mod transcribe;
mod video;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_drag::init())
        .manage(transcribe::TranscribeState::default())
        .setup(|app| {
            // Route whisper.cpp/ggml logging through whisper-rs instead of raw stderr.
            whisper_rs::install_logging_hooks();
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            video::open_video,
            audio::decode_audio,
            media::make_preview,
            models::list_models,
            transcribe::transcribe,
            transcribe::cancel_transcription,
            export::write_export,
            export::save_srt,
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
