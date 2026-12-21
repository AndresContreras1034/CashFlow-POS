//! Servicios nativos de Android (ubicación y avisos). Solo reenvía órdenes al plugin de
//! Kotlin (`SyncFolderPlugin`); la sincronización con Drive va directo por HTTPS desde la app.

/// Órdenes que acepta el plugin. Cualquier otra se rechaza antes de llegar a Android.
const COMMANDS: [&str; 3] = ["startLocation", "stopLocation", "showNotification"];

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
        assert!(allowed("startLocation"));
        assert!(allowed("showNotification"));
        // Las órdenes de carpeta del selector de Android ya no existen.
        for gone in ["pickFolder", "releaseFolder", "list", "read", "write", "delete", ""] {
            assert!(!allowed(gone), "{gone}");
        }
    }
}
