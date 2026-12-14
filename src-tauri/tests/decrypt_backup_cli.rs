//! Ensayo de recuperación manual: un backup cifrado por la app se descifra
//! con `--decrypt-backup` sin base de datos ni interfaz.

use pos_lib::modules::backup::crypto::encrypt_file;
use pos_lib::{run_decrypt_backup, BACKUP_PASSWORD_ENV, DECRYPT_BACKUP_FLAG};

#[test]
fn encrypted_backup_can_be_recovered_from_the_command_line() {
    let dir = std::env::temp_dir().join(format!("cashflow-decrypt-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let plain = dir.join("cashflow_2026-12-13_080000.dump");
    let encrypted = dir.join("cashflow_2026-12-13_080000.dump.enc");
    let recovered = dir.join("recuperado.dump");
    let data: Vec<u8> = (0..300_000u32).map(|i| (i * 31 % 251) as u8).collect();
    std::fs::write(&plain, &data).unwrap();

    tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(encrypt_file(
            plain.clone(),
            encrypted.clone(),
            "clave-de-ensayo".into(),
        ))
        .unwrap();

    let args = |out: &std::path::Path| {
        vec![
            "pos.exe".to_string(),
            DECRYPT_BACKUP_FLAG.to_string(),
            encrypted.display().to_string(),
            out.display().to_string(),
        ]
    };

    // Sin contraseña: no hace nada.
    std::env::remove_var(BACKUP_PASSWORD_ENV);
    assert_eq!(run_decrypt_backup(&args(&recovered)), 2);
    assert!(!recovered.exists());

    // Contraseña incorrecta: falla y no deja un archivo a medias.
    std::env::set_var(BACKUP_PASSWORD_ENV, "otra-clave");
    assert_eq!(run_decrypt_backup(&args(&recovered)), 1);
    assert!(!recovered.exists());

    // Contraseña correcta: el archivo recuperado es idéntico al original.
    std::env::set_var(BACKUP_PASSWORD_ENV, "clave-de-ensayo");
    assert_eq!(run_decrypt_backup(&args(&recovered)), 0);
    assert_eq!(std::fs::read(&recovered).unwrap(), data);

    // No sobrescribe un archivo existente.
    assert_eq!(run_decrypt_backup(&args(&recovered)), 2);

    std::env::remove_var(BACKUP_PASSWORD_ENV);
    let _ = std::fs::remove_dir_all(&dir);
}
