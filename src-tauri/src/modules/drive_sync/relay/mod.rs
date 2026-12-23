//! Segundo transporte de sincronización: el relé (buzón en internet, `rele-render`). Drive sigue
//! siendo el predeterminado. Contrato: `rele-render/docs/CONTRATO.md`.
//!
//! * `wire`      firma de peticiones (cadena canónica) y base64url.
//! * `aead`      ChaCha20-Poly1305 (RustCrypto); `envelope` sobre cifrado X25519 + HKDF.
//! * `runtime`   tope diario, retroceso, reloj calibrado, cursor.
//! * `client`    HTTP firmado. `secrets` claves en el Administrador de credenciales.
//! * `config`    ajustes, alta del PC, códigos de celular, revocación, rotación, alertas.
//! * `transport` el relé como `SyncTransport` (jornadas), `publish` envío a los celulares.
//! * `sync`      pegamento con el escáner. `handlers` comandos de Tauri.

pub mod aead;
pub mod auto;
pub mod client;
pub mod config;
pub mod envelope;
pub mod handlers;
pub mod invitations;
pub mod publish;
pub mod runtime;
pub mod secrets;
pub mod sync;
pub mod transport;
pub mod wire;

#[cfg(test)]
mod fake_relay;
#[cfg(test)]
mod relay_tests;
