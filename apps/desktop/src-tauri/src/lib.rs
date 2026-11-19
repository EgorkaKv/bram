/// Оболочка намеренно тонкая: окно с интерфейсом, вся логика живёт в демоне.
/// TODO: в релизной сборке запускать демон как sidecar (bun build --compile).
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("не удалось запустить Bram");
}
