//! Carpeta de sincronización (Drive) elegida con el selector de documentos de Android.
//! Solo reenvía órdenes al plugin de Kotlin (`SyncFolderPlugin`); no hay red ni servidor aquí.

/// Órdenes que acepta el plugin. Cualquier otra se rechaza antes de llegar a Android.
const COMMANDS: [&str; 8] = [
    "pickFolder", "releaseFolder", "list", "read", "write", "startLocation", "stopLocation",
    "showNotification",
];

fn allowed(command: &str) -> bool {
    COMMANDS.contains(&command)
}

#[cfg(target_os = "android")]
mod android {
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Runtime, Wry};

    struct SyncFolder(PluginHandle<Wry>);

    pub fn plugin() -> TauriPlugin<Wry> {
        Builder::new("sync-folder")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.toonk.pos", "SyncFolderPlugin")?;
                app.manage(SyncFolder(handle));
                Ok(())
            })
            .build()
    }

    #[tauri::command]
    pub async fn sync_folder<R: Runtime>(
        app: AppHandle<R>,
        command: String,
        args: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        if !super::allowed(&command) {
            return Err(format!("Orden de carpeta no válida: {command}"));
        }
        app.state::<SyncFolder>()
            .0
            .run_mobile_plugin::<serde_json::Value>(&command, args)
            .map_err(|e| e.to_string())
    }
}

#[cfg(target_os = "android")]
pub use android::*;

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn only_known_commands_reach_the_plugin() {
        assert!(allowed("write"));
        assert!(!allowed("delete"));
        assert!(!allowed(""));
    }
}
