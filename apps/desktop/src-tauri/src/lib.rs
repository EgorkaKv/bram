/// Оболочка намеренно тонкая: окно с интерфейсом, вся логика живёт в демоне.
/// TODO: в релизной сборке запускать демон как sidecar (bun build --compile).
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        // Внешние ссылки из ленты — в системный браузер, а не в окно Bram (ui/src/links.ts).
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("не удалось запустить Bram");
}
